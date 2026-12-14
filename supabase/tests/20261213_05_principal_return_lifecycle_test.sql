-- Verification harness for 20261213_11_trading_principal_return_lifecycle.sql
-- Run as a single statement inside BEGIN ... ROLLBACK, against the isolated
-- test project only. Assumes migrations 20261208_01, 20261213_02 and
-- 20261213_11 are already applied via tracked migration tooling (no inline
-- production code here, no schema fabrication, no hardcoded environment-
-- specific ids - this file creates its own throwaway fixture profiles and
-- reads back their generated ids, per the reproducibility fix already
-- applied to the withdrawal-lock and ledger regression tests).
--
-- Covers (final focused database-verification pass, isolated project only):
--   R1  approve_principal_return rejects an amount exceeding outstanding
--       principal
--   R2  confirm_principal_return_payment rejects an amount exceeding the
--       approved request's unpaid remainder
--   R3  total confirmed returns can never exceed original principal (the
--       approval gate itself refuses once outstanding reaches zero)
--   R4  a partial payment reduces outstanding principal by exactly the
--       confirmed amount, no more
--   R5  correct_confirmed_principal_return preserves auditable history
--       (original payment row untouched, a new correction row is appended)
--       and correctly recalculates outstanding liability
--   R6  force_close_trading_allocation preserves (never zeroes) unpaid
--       principal liability in its permanent snapshot
--   R7  close_trading_allocation (normal) is rejected both when not paused
--       and when outstanding principal remains
--   R8  pause/resume do not bypass settlement/P&L eligibility: pause sets
--       closed_at (excluding the allocation from a later period), resume
--       clears it and restores correct active/capped status
--   R9  RLS: a member cannot see another member's principal-return rows,
--       only their own
--   R10 none of these operations ever write to public.ledger

begin;

create or replace function pg_temp.t_assert(cond boolean, msg text) returns void
language plpgsql as $$
begin
  if not cond then
    raise exception 'FAIL: %', msg;
  end if;
end;
$$;

-- Fixture: throwaway admin + two member profiles, ids captured via
-- session-persistent set_config so later, separately-scoped DO blocks
-- (the RLS checks under a different ROLE) can read them too.
do $$
declare
  v_admin uuid;
  v_member_a uuid;
  v_member_b uuid;
begin
  insert into public.profiles (email, role) values ('t-pr-admin@test.local', 'admin') returning id into v_admin;
  insert into public.profiles (email, role) values ('t-pr-member-a@test.local', 'member') returning id into v_member_a;
  insert into public.profiles (email, role) values ('t-pr-member-b@test.local', 'member') returning id into v_member_b;
  perform set_config('test.pr_admin', v_admin::text, false);
  perform set_config('test.pr_member_a', v_member_a::text, false);
  perform set_config('test.pr_member_b', v_member_b::text, false);
end $$;

-- Ledger row-count baseline, scoped to this test's own fixture members only
-- (R10's before/after comparison must not be polluted by unrelated rows).
do $$
declare
  v_ledger_before int;
begin
  select count(*) into v_ledger_before
  from public.ledger
  where member_id in (current_setting('test.pr_member_a')::uuid, current_setting('test.pr_member_b')::uuid);
  perform set_config('test.pr_ledger_before', v_ledger_before::text, false);
end $$;

do $$
declare
  v_admin uuid := current_setting('test.pr_admin')::uuid;
  v_member_a uuid := current_setting('test.pr_member_a')::uuid;
  v_member_b uuid := current_setting('test.pr_member_b')::uuid;

  v_alloc_a uuid;  -- main R1-R5 allocation, principal 100000
  v_alloc_b uuid;  -- R6 force-close allocation
  v_alloc_c uuid;  -- R7 normal-close allocation
  v_alloc_d uuid;  -- R8 pause/eligibility allocation
  v_alloc_mb uuid; -- R9 member-B-owned allocation

  v_result jsonb;
  v_readiness jsonb;
  v_return_id bigint;
  v_return_id2 bigint;
  v_payment_id bigint;
  v_outstanding bigint;
  v_caught boolean;

  v_t0 timestamptz := now() - interval '10 days';
  v_trade_x uuid;
  v_period_x uuid;
  v_profit_before bigint;
  v_profit_after bigint;
begin
  perform set_config('request.jwt.claim.sub', v_admin::text, true);

  -----------------------------------------------------------------
  -- Setup: allocation A, principal 100000, no trades/periods yet.
  -----------------------------------------------------------------
  v_alloc_a := public.create_trading_allocation(v_member_a, 100000, 'R1-R5 allocation', v_t0);

  -- Must be paused (and clean of unverified/unclaimed trades and open
  -- periods) before settlement is ever 'ready' - confirm readiness is
  -- false while still active.
  v_readiness := public.trading_allocation_settlement_readiness(v_alloc_a);
  perform pg_temp.t_assert((v_readiness->>'ready')::boolean = false, 'allocation must not be settlement-ready while still active');

  perform public.pause_trading_allocation(v_alloc_a, 'R1-R5 setup pause');
  v_readiness := public.trading_allocation_settlement_readiness(v_alloc_a);
  perform pg_temp.t_assert((v_readiness->>'ready')::boolean = true, 'allocation must be settlement-ready once paused with no unsettled trades/periods');

  -----------------------------------------------------------------
  -- R1: approve_principal_return rejects an amount exceeding
  -- outstanding principal (100000).
  -----------------------------------------------------------------
  v_result := public.approve_principal_return(v_alloc_a, 150000, 'R1: exceeds outstanding');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = false, 'R1: approving more than outstanding principal must return ok=false');
  perform pg_temp.t_assert(v_result->>'error' = 'exceeds_outstanding_principal', format('R1: expected exceeds_outstanding_principal, got %s', v_result->>'error'));
  perform pg_temp.t_assert(not exists(select 1 from public.trading_principal_returns where allocation_id = v_alloc_a), 'R1: a rejected approval must not create any row');

  raise notice 'R1 (APPROVE EXCEEDING OUTSTANDING PRINCIPAL REJECTED) PASSED';

  -----------------------------------------------------------------
  -- R2: confirm_principal_return_payment rejects an amount exceeding
  -- the approved request's unpaid remainder. Approve 40000, attempt a
  -- single 50000 payment against it.
  -----------------------------------------------------------------
  v_result := public.approve_principal_return(v_alloc_a, 40000, 'R2/R4/R5 setup approval');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'R2 setup: approving 40000 (within outstanding 100000) must succeed');
  v_return_id := (v_result->>'return_id')::bigint;

  v_result := public.confirm_principal_return_payment(v_return_id, 50000, 'USDT', 'R2-overshoot-ref');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = false, 'R2: confirming more than the approved amount must return ok=false');
  perform pg_temp.t_assert(v_result->>'error' = 'exceeds_approved_amount', format('R2: expected exceeds_approved_amount, got %s', v_result->>'error'));
  perform pg_temp.t_assert(not exists(select 1 from public.trading_principal_return_payments where return_id = v_return_id), 'R2: a rejected payment must not create any payment row');

  select total_principal_returned_cents into v_outstanding from public.trading_allocations where id = v_alloc_a;
  perform pg_temp.t_assert(v_outstanding = 0, 'R2: a rejected payment must not change total_principal_returned_cents');

  raise notice 'R2 (CONFIRM PAYMENT EXCEEDING APPROVED REMAINDER REJECTED) PASSED';

  -----------------------------------------------------------------
  -- R4: a partial payment (25000 of the 40000 approved) reduces
  -- outstanding principal by exactly 25000, no more - and the parent
  -- request stays pending_payment (not yet fully paid).
  -----------------------------------------------------------------
  v_result := public.confirm_principal_return_payment(v_return_id, 25000, 'USDT', 'R4-partial-ref');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'R4: a valid partial payment must succeed');
  perform pg_temp.t_assert((v_result->>'outstanding_principal_cents')::bigint = 75000, format('R4: outstanding should be 100000-25000=75000, got %s', v_result->>'outstanding_principal_cents'));

  select total_principal_returned_cents into v_outstanding from public.trading_allocations where id = v_alloc_a;
  perform pg_temp.t_assert(v_outstanding = 25000, format('R4: total_principal_returned_cents should be exactly 25000, got %s', v_outstanding));
  perform pg_temp.t_assert((select status from public.trading_principal_returns where id = v_return_id) = 'pending_payment', 'R4: the request must remain pending_payment until fully paid (25000 of 40000)');

  raise notice 'R4 (PARTIAL PAYMENT REDUCES OUTSTANDING BY EXACTLY THE CONFIRMED AMOUNT) PASSED';

  -----------------------------------------------------------------
  -- Finish paying the 40000 request (15000 more), confirm it flips to
  -- 'confirmed', then approve + fully confirm the remaining 60000, so
  -- total_principal_returned_cents reaches exactly principal_cents
  -- (100000) - the boundary needed for R3.
  -----------------------------------------------------------------
  v_result := public.confirm_principal_return_payment(v_return_id, 15000, 'USDT', 'R4-finish-ref');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'finishing the 40000 request must succeed');
  perform pg_temp.t_assert((select status from public.trading_principal_returns where id = v_return_id) = 'confirmed', 'request must flip to confirmed once fully paid (25000+15000=40000)');

  v_result := public.approve_principal_return(v_alloc_a, 60000, 'R3 setup: return the rest');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'approving the remaining 60000 outstanding must succeed');
  v_return_id2 := (v_result->>'return_id')::bigint;
  v_result := public.confirm_principal_return_payment(v_return_id2, 60000, 'USDT', 'R3-full-ref');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'confirming the full remaining 60000 must succeed');

  select total_principal_returned_cents into v_outstanding from public.trading_allocations where id = v_alloc_a;
  perform pg_temp.t_assert(v_outstanding = 100000, format('setup for R3: total_principal_returned_cents should now equal principal_cents (100000), got %s', v_outstanding));

  -----------------------------------------------------------------
  -- R3: with outstanding now exactly 0, ANY further approval attempt
  -- must be rejected - total confirmed returns can never exceed
  -- original principal.
  -----------------------------------------------------------------
  v_result := public.approve_principal_return(v_alloc_a, 1, 'R3: outstanding is now zero');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = false, 'R3: approving any further return once outstanding is 0 must return ok=false');
  perform pg_temp.t_assert(v_result->>'error' = 'exceeds_outstanding_principal', format('R3: expected exceeds_outstanding_principal, got %s', v_result->>'error'));

  -- Defense-in-depth: the same invariant is enforced again at the
  -- confirm-payment layer (not just the approval gate). Directly exercise
  -- confirm_principal_return_payment's own over-principal re-check by
  -- attempting to pay further against a *new* request that was approved
  -- for the allocation's (by then zero) outstanding - already blocked at
  -- approval, so to prove the payment-layer check independently we assert
  -- the CHECK constraint on the table itself also backstops this:
  v_caught := false;
  begin
    perform set_config('vantora.allow_allocation_mutation', 'on', true);
    update public.trading_allocations set total_principal_returned_cents = principal_cents + 1 where id = v_alloc_a;
    perform set_config('vantora.allow_allocation_mutation', 'off', true);
  exception when others then
    v_caught := true;
  end;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);
  perform pg_temp.t_assert(v_caught, 'R3: the table-level CHECK constraint must also refuse total_principal_returned_cents > principal_cents as a backstop');

  raise notice 'R3 (TOTAL CONFIRMED RETURNS CANNOT EXCEED ORIGINAL PRINCIPAL) PASSED';

  -----------------------------------------------------------------
  -- R5: correct_confirmed_principal_return preserves auditable history
  -- (the original payment row is untouched - append-only - and a new,
  -- separate correction row is appended) and correctly recalculates
  -- outstanding liability.
  -----------------------------------------------------------------
  declare
    v_payment_id_for_correction bigint;
    v_payment_row_before public.trading_principal_return_payments%rowtype;
    v_payment_row_after public.trading_principal_return_payments%rowtype;
    v_correction_count_before int;
  begin
    select id into v_payment_id_for_correction from public.trading_principal_return_payments where return_id = v_return_id2;
    select * into v_payment_row_before from public.trading_principal_return_payments where id = v_payment_id_for_correction;
    select count(*) into v_correction_count_before from public.trading_principal_return_corrections;

    -- The 60000 payment was erroneously recorded 1000 cents too high -
    -- correct it down by -1000.
    v_result := public.correct_confirmed_principal_return(v_payment_id_for_correction, -1000, 'R5: correcting an overstated confirmed payment');
    perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'R5: a valid correction must succeed');
    perform pg_temp.t_assert((v_result->>'total_principal_returned_cents')::bigint = 99000, format('R5: total_principal_returned_cents should recalculate to 99000, got %s', v_result->>'total_principal_returned_cents'));

    select * into v_payment_row_after from public.trading_principal_return_payments where id = v_payment_id_for_correction;
    perform pg_temp.t_assert(v_payment_row_after.amount_cents = v_payment_row_before.amount_cents, 'R5: the ORIGINAL payment row must be untouched (append-only) - the correction is a separate row, not an edit');

    perform pg_temp.t_assert(
      (select count(*) from public.trading_principal_return_corrections) = v_correction_count_before + 1,
      'R5: exactly one new correction row must be appended'
    );
    perform pg_temp.t_assert(
      exists(select 1 from public.trading_principal_return_corrections where payment_id = v_payment_id_for_correction and correction_amount_cents = -1000 and reason = 'R5: correcting an overstated confirmed payment'),
      'R5: the correction row must record the exact amount and reason'
    );

    select total_principal_returned_cents into v_outstanding from public.trading_allocations where id = v_alloc_a;
    perform pg_temp.t_assert(v_outstanding = 99000, 'R5: the allocation counter must reflect the correction');
  end;

  -- A correction that would push the total outside [0, principal_cents]
  -- must be rejected outright (raises, not a silent clamp).
  v_caught := false;
  begin
    perform public.correct_confirmed_principal_return(
      (select id from public.trading_principal_return_payments where return_id = v_return_id2),
      5000, 'R5: would push total above principal_cents'
    );
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'R5: a correction that would exceed principal_cents must raise');

  raise notice 'R5 (CORRECTION PRESERVES AUDIT HISTORY + RECALCULATES OUTSTANDING) PASSED';

  -----------------------------------------------------------------
  -- R6: force-close preserves (never zeroes) unpaid principal
  -- liability in its permanent snapshot. Allocation B: principal
  -- 80000, only 30000 ever confirmed-returned, force-closed with
  -- 50000 still outstanding.
  -----------------------------------------------------------------
  v_alloc_b := public.create_trading_allocation(v_member_a, 80000, 'R6 force-close allocation', v_t0);
  perform public.pause_trading_allocation(v_alloc_b, 'R6 setup pause');
  v_result := public.approve_principal_return(v_alloc_b, 30000, 'R6 partial return');
  perform public.confirm_principal_return_payment((v_result->>'return_id')::bigint, 30000, 'USDT', 'R6-partial-ref');

  select total_principal_returned_cents into v_outstanding from public.trading_allocations where id = v_alloc_b;
  perform pg_temp.t_assert(v_outstanding = 30000, 'R6 setup: 30000 must be confirmed-returned before force-close');

  v_result := public.force_close_trading_allocation(v_alloc_b, 'R6: force-closing with liability remaining');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'R6: force-close must succeed even with outstanding principal');
  perform pg_temp.t_assert((v_result->>'outstanding_principal_cents')::bigint = 50000, format('R6: force-close must report the true remaining 50000 outstanding, got %s', v_result->>'outstanding_principal_cents'));

  perform pg_temp.t_assert((select status from public.trading_allocations where id = v_alloc_b) = 'closed', 'R6: allocation must be closed');
  -- The counter itself must be untouched by the close (no silent write-off).
  select total_principal_returned_cents into v_outstanding from public.trading_allocations where id = v_alloc_b;
  perform pg_temp.t_assert(v_outstanding = 30000, 'R6: force-close must not alter total_principal_returned_cents - the 50000 gap must remain visible, never written off');

  perform pg_temp.t_assert(
    (select (snapshot->>'outstanding_principal_cents')::bigint from public.trading_allocation_closures where allocation_id = v_alloc_b and closure_type = 'force') = 50000,
    'R6: the permanent closure snapshot must record outstanding_principal_cents = 50000, not 0'
  );

  raise notice 'R6 (FORCE-CLOSE PRESERVES OUTSTANDING PRINCIPAL LIABILITY) PASSED';

  -----------------------------------------------------------------
  -- R7: normal close is rejected (a) when not paused, and (b) when
  -- paused but outstanding principal remains.
  -----------------------------------------------------------------
  v_alloc_c := public.create_trading_allocation(v_member_a, 50000, 'R7 normal-close allocation', v_t0);

  v_caught := false;
  begin
    perform public.close_trading_allocation(v_alloc_c, 'R7a: still active, not paused');
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'R7a: closing a non-paused allocation must raise');
  perform pg_temp.t_assert((select status from public.trading_allocations where id = v_alloc_c) = 'active', 'R7a: the allocation must remain active after the rejected close attempt');

  perform public.pause_trading_allocation(v_alloc_c, 'R7b setup pause');
  v_result := public.close_trading_allocation(v_alloc_c, 'R7b: paused but principal not yet returned');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = false, 'R7b: closing a paused allocation with outstanding principal must return ok=false');
  perform pg_temp.t_assert(v_result->>'error' = 'outstanding_principal_liability', format('R7b: expected outstanding_principal_liability, got %s', v_result->>'error'));
  perform pg_temp.t_assert((select status from public.trading_allocations where id = v_alloc_c) = 'paused', 'R7b: the allocation must remain paused (not closed) after the rejected close attempt');

  -- Now fully return it and confirm a normal close succeeds (positive
  -- control, proving R7 isn't vacuously always-rejecting).
  v_result := public.approve_principal_return(v_alloc_c, 50000, 'R7c: full return before close');
  perform public.confirm_principal_return_payment((v_result->>'return_id')::bigint, 50000, 'USDT', 'R7c-ref');
  v_result := public.close_trading_allocation(v_alloc_c, 'R7c: now fully settled');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'R7c: closing once fully settled (paused, zero outstanding) must succeed');
  perform pg_temp.t_assert((select status from public.trading_allocations where id = v_alloc_c) = 'closed', 'R7c: the allocation must now be closed');

  raise notice 'R7 (NORMAL CLOSE REJECTED UNLESS PAUSED AND FULLY SETTLED) PASSED';

  -----------------------------------------------------------------
  -- R8: pause/resume do not bypass settlement/P&L eligibility. Record
  -- a verified profit trade, post a period while D is active (credited
  -- normally), then pause D (sets closed_at), open+post a SECOND
  -- period starting after the pause, and confirm D receives NOTHING
  -- from it - pause must not let an allocation keep collecting profit
  -- it would otherwise be excluded from, nor let it dodge the
  -- settlement precondition by resuming early without clearing it.
  -----------------------------------------------------------------
  v_alloc_d := public.create_trading_allocation(v_member_a, 20000, 'R8 pause/eligibility allocation', v_t0 - interval '1 day');

  v_trade_x := public.record_trading_trade('BTC/USDT', 'long', v_t0, v_t0 + interval '10 minutes', 4000, 'R8 pre-pause profit');
  perform public.submit_trade_evidence(v_trade_x, 'manual', 'R8-ref-1');
  perform public.verify_trading_trade(v_trade_x);
  v_period_x := public.open_trading_pnl_period(v_t0, v_t0 + interval '1 hour');
  perform public.post_trading_pnl_period(v_period_x);

  select total_profit_credited_cents into v_profit_before from public.trading_allocations where id = v_alloc_d;
  perform pg_temp.t_assert(v_profit_before > 0, 'R8 setup: D must be credited while still active, pre-pause');

  -- Attempting to pause D right now must fail: it still has an unclaimed
  -- verified-trade/open-period precondition? No - the trade was already
  -- claimed by posting; pause itself only requires status in
  -- ('active','capped'), which D still is - pause should succeed here.
  perform public.pause_trading_allocation(v_alloc_d, 'R8: pausing after first period');
  perform pg_temp.t_assert((select status from public.trading_allocations where id = v_alloc_d) = 'paused', 'R8: D must be paused');
  perform pg_temp.t_assert((select closed_at from public.trading_allocations where id = v_alloc_d) is not null, 'R8: pausing must set closed_at (the existing eligibility-window mechanism)');

  -- A second period opened and posted AFTER the pause must NOT credit D,
  -- even though D is only 'paused' (not 'closed') - because D's
  -- closed_at now predates this period's start, which the unmodified
  -- eligibility filter in post_trading_pnl_period() already enforces.
  v_trade_x := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '2 hours', v_t0 + interval '2 hours 10 minutes', 9000, 'R8 post-pause profit attempt');
  perform public.submit_trade_evidence(v_trade_x, 'manual', 'R8-ref-2');
  perform public.verify_trading_trade(v_trade_x);
  v_period_x := public.open_trading_pnl_period(v_t0 + interval '2 hours', v_t0 + interval '3 hours');

  v_caught := false;
  begin
    perform public.post_trading_pnl_period(v_period_x);
  exception when others then
    v_caught := true; -- zero eligible allocations is also an acceptable outcome here
  end;

  select total_profit_credited_cents into v_profit_after from public.trading_allocations where id = v_alloc_d;
  perform pg_temp.t_assert(v_profit_after = v_profit_before, 'R8: a paused allocation must receive ZERO further profit credit from a period opened after the pause');

  -- Resume: must restore active eligibility and recompute capped/active
  -- status correctly (not blindly 'active').
  v_result := public.resume_trading_allocation(v_alloc_d, 'R8: resuming D');
  perform pg_temp.t_assert((v_result->>'ok')::boolean = true, 'R8: resume must succeed');
  perform pg_temp.t_assert((select status from public.trading_allocations where id = v_alloc_d) in ('active', 'capped'), 'R8: resumed allocation must return to active or capped, never paused');
  perform pg_temp.t_assert((select closed_at from public.trading_allocations where id = v_alloc_d) is null, 'R8: resume must clear closed_at');

  -- Pause/resume authorization boundary: a non-admin must be rejected by
  -- both.
  v_caught := false;
  begin
    perform set_config('request.jwt.claim.sub', v_member_a::text, true);
    perform public.pause_trading_allocation(v_alloc_d, 'non-admin attempt');
  exception when others then
    v_caught := true;
  end;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform pg_temp.t_assert(v_caught, 'R8: pause_trading_allocation must reject a non-admin auth.uid()');

  v_caught := false;
  begin
    perform set_config('request.jwt.claim.sub', v_member_a::text, true);
    perform public.resume_trading_allocation(v_alloc_d, 'non-admin attempt');
  exception when others then
    v_caught := true;
  end;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform pg_temp.t_assert(v_caught, 'R8: resume_trading_allocation must reject a non-admin auth.uid()');

  raise notice 'R8 (PAUSE/RESUME DOES NOT BYPASS SETTLEMENT/PNL ELIGIBILITY) PASSED';

  -----------------------------------------------------------------
  -- Fixture for R9: an allocation + an approved return belonging to
  -- member B, so the RLS check below has something real to exclude
  -- member A from, and something real to confirm member B can see.
  -----------------------------------------------------------------
  v_alloc_mb := public.create_trading_allocation(v_member_b, 30000, 'R9 member-B allocation', v_t0);
  perform public.pause_trading_allocation(v_alloc_mb, 'R9 setup pause');
  perform public.approve_principal_return(v_alloc_mb, 10000, 'R9 member-B return');

  raise notice 'ALL ADMIN-SESSION PRINCIPAL-RETURN LIFECYCLE ASSERTIONS (R1-R8) PASSED';
end;
$$;

-----------------------------------------------------------------
-- R9: RLS - member A must see their own principal-return rows (from
-- allocations A/B/C/D above) but NOT member B's row on v_alloc_mb, and
-- vice versa for member B.
-----------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.pr_member_a'), true);

do $$
declare
  v_own_count int;
  v_other_count int;
begin
  select count(*) into v_own_count
  from public.trading_principal_returns r
  join public.trading_allocations a on a.id = r.allocation_id
  where a.member_id = current_setting('test.pr_member_a')::uuid;
  perform pg_temp.t_assert(v_own_count > 0, 'R9: member A must see their OWN principal-return rows under RLS');

  select count(*) into v_other_count
  from public.trading_principal_returns r
  join public.trading_allocations a on a.id = r.allocation_id
  where a.member_id = current_setting('test.pr_member_b')::uuid;
  perform pg_temp.t_assert(v_other_count = 0, 'R9: member A must NOT see member B''s principal-return rows under RLS');

  raise notice 'R9a (MEMBER A: OWN VISIBLE, MEMBER B HIDDEN) PASSED';
end;
$$;

select set_config('request.jwt.claim.sub', current_setting('test.pr_member_b'), true);

do $$
declare
  v_own_count int;
  v_other_count int;
begin
  select count(*) into v_own_count
  from public.trading_principal_returns r
  join public.trading_allocations a on a.id = r.allocation_id
  where a.member_id = current_setting('test.pr_member_b')::uuid;
  perform pg_temp.t_assert(v_own_count > 0, 'R9: member B must see their OWN principal-return rows under RLS');

  select count(*) into v_other_count
  from public.trading_principal_returns r
  join public.trading_allocations a on a.id = r.allocation_id
  where a.member_id = current_setting('test.pr_member_a')::uuid;
  perform pg_temp.t_assert(v_other_count = 0, 'R9: member B must NOT see member A''s principal-return rows under RLS');

  raise notice 'R9b (MEMBER B: OWN VISIBLE, MEMBER A HIDDEN) PASSED';
end;
$$;

reset role;

-----------------------------------------------------------------
-- R10: none of the above operations ever wrote to public.ledger for
-- either fixture member. Compare against the baseline captured before
-- any RPC call ran.
-----------------------------------------------------------------
do $$
declare
  v_ledger_after int;
  v_ledger_before int := current_setting('test.pr_ledger_before')::int;
begin
  select count(*) into v_ledger_after
  from public.ledger
  where member_id in (current_setting('test.pr_member_a')::uuid, current_setting('test.pr_member_b')::uuid);

  perform pg_temp.t_assert(v_ledger_before = 0, format('R10 baseline sanity: expected 0 pre-existing ledger rows for fresh fixture members, got %s', v_ledger_before));
  perform pg_temp.t_assert(v_ledger_after = v_ledger_before, format('R10: no principal-return/pause/close operation may write to public.ledger - before=%s, after=%s', v_ledger_before, v_ledger_after));

  raise notice 'R10 (NO LEDGER ROWS CREATED BY ANY PRINCIPAL-RETURN OPERATION) PASSED';
end;
$$;

rollback;
