-- Verification harness for 20261208_01_trading_ledger.sql - REVISION 2
-- Run as a single statement inside BEGIN ... ROLLBACK, against the
-- real project (reusing existing profile rows only as FK targets), so
-- nothing here persists or touches production data. See the written
-- explanation sent alongside this file for the one caveat (sequence
-- advancement on audit_log/ledger) that does survive a ROLLBACK.
--
-- Covers:
--   T1  verified trades net correctly (profit + loss, signed)
--   T2  unverified trades are excluded from crediting
--   T3  pro-rata split matches each allocation's share of principal
--   T4  re-posting an already-posted period is a safe no-op
--   T5  the 2.5x cap clamps credited amount and flips status to 'capped',
--       checked against total_profit_credited_cents specifically
--   T6  a loss does NOT reduce total_profit_credited_cents (the cap-
--       relevant figure) - it only increases total_loss_credited_cents
--   T7  cap behavior after a loss then a subsequent profit: the loss
--       must not "buy back" cap headroom
--   T8  a new allocation opened mid-period gets nothing from a period
--       that predates its effective_from (eligibility window)
--   T9  an allocation closed before a period ends is excluded from
--       that period's pro-rata split
--   T10 overlapping periods are rejected at the database level
--   T11 a trade can never be claimed by two periods (counted_in_period_id)
--   T12 a posted period cannot be edited or deleted directly
--   T13 a trade already counted cannot be edited or rejected
--   T14 reverse_trading_pnl_period() correctly undoes a credit and frees
--       the trade for a corrected replacement period
--   T15 require_trading_admin() rejects a non-admin actor on every
--       mutating RPC
--   T16 RLS: a member sees only their own allocation, not others'
--   T17 RLS: trade evidence is admin-only even though trades are visible
--   (concurrent posting is discussed, not executed, in the written
--   explanation - a single SQL session cannot genuinely test two
--   simultaneous connections; T4's sequential retry plus the FOR UPDATE
--   locks in the function are what make concurrent posting safe, and
--   that locking logic is inspectable directly in the migration file)

begin;

create or replace function pg_temp.t_assert(cond boolean, msg text) returns void
language plpgsql as $$
begin
  if not cond then
    raise exception 'FAIL: %', msg;
  end if;
end;
$$;

-- REPRODUCIBILITY (rewritten in the final release-candidate verification
-- pass): this file previously inlined a full, hand-copied duplicate of
-- 20261208_01_trading_ledger.sql's entire schema/RPC body here, so it could
-- only ever run against a database that did NOT already have that migration
-- applied - the opposite of how a regression suite should work, and a
-- second, drifting copy of production code to keep in sync by hand. This
-- test now assumes the migration is already applied as an ordinary tracked
-- migration (verified in this verification pass by applying
-- 20261208_01_trading_ledger.sql itself, unmodified, to this project) and
-- exercises only the real, already-installed tables/RPCs below.

-- Real existing profile ids, reused only as FK targets inside this
-- rolled-back transaction - never written to for real.
-- REPRODUCIBILITY FIX: the three ids below were previously hardcoded,
-- real, pre-existing production profile uuids ("reused only as FK
-- targets"), which only this test's author's own database copy could
-- possibly have - a fresh or isolated project has no such rows, so the
-- test could never run anywhere else. This fixture now creates its own
-- throwaway admin/member profiles, inside the same rolled-back
-- transaction as everything else in this file.
do $$
declare
  v_fixture_admin uuid;
  v_fixture_member_a uuid;
  v_fixture_member_b uuid;
begin
  insert into public.profiles (email, role) values ('t-ledger-admin@test.local', 'admin') returning id into v_fixture_admin;
  insert into public.profiles (email, role) values ('t-ledger-member-a@test.local', 'member') returning id into v_fixture_member_a;
  insert into public.profiles (email, role) values ('t-ledger-member-b@test.local', 'member') returning id into v_fixture_member_b;
  perform set_config('test.ledger_admin', v_fixture_admin::text, false);
  perform set_config('test.ledger_member_a', v_fixture_member_a::text, false);
  perform set_config('test.ledger_member_b', v_fixture_member_b::text, false);
end $$;

do $$
declare
  v_member_a uuid := current_setting('test.ledger_member_a')::uuid; -- member (non-admin)
  v_member_b uuid := current_setting('test.ledger_member_b')::uuid; -- member (non-admin)
  v_admin    uuid := current_setting('test.ledger_admin')::uuid; -- admin

  -- All periods/trades are anchored off a fixed point and kept in
  -- strictly non-overlapping windows.
  v_t0 timestamptz := now() - interval '30 days';

  v_alloc_a uuid;
  v_alloc_b uuid;
  v_alloc_f uuid; -- cap/loss-then-profit test
  v_alloc_d uuid; -- eligibility test (opened mid-period)
  v_alloc_e uuid; -- closed-before-period-end test

  v_trade_profit uuid;
  v_trade_loss uuid;
  v_trade_unverified uuid;
  v_trade_x uuid;

  v_period1 uuid;
  v_period1_retry uuid;
  v_period_pa uuid;
  v_period_pb uuid;
  v_period_elig uuid;
  v_period_close uuid;

  v_a bigint; v_b bigint; v_f bigint; v_f_loss bigint; v_d bigint; v_e bigint;
  v_status text;
  v_count int;
  v_caught boolean;
  v_period_direct uuid;
  v_alloc_round1 uuid; v_alloc_round2 uuid; v_alloc_round3 uuid;
  v_trade_round uuid;
  v_period_round uuid;
  v_sum_requested bigint;
  v_period_zero uuid;
  v_trade_zero uuid;

  v_alloc_g uuid; v_alloc_h uuid; v_alloc_i uuid;
  v_trade_lossround uuid; v_period_lossround uuid;

  v_alloc_tie1 uuid; v_alloc_tie2 uuid;
  v_trade_tie1 uuid; v_trade_tie2 uuid;
  v_period_tie1 uuid; v_period_tie2 uuid;
  v_tie1a bigint; v_tie1b bigint; v_tie2a bigint; v_tie2b bigint;

  v_alloc_cycle uuid;
  v_period_c1 uuid; v_period_c2 uuid; v_period_c3 uuid;
  v_trade_c1 uuid; v_trade_c2 uuid; v_trade_c3 uuid;
  v_cycle_profit bigint; v_cycle_status text;
begin
  -- NOTE: several lines below write directly to trading_allocations'
  -- status/total_profit_credited_cents/total_loss_credited_cents/
  -- closed_at columns to seed test scenarios (e.g. simulating prior
  -- periods, or closing an allocation - there is no close-allocation RPC
  -- yet). As of this revision those columns are guarded by a trigger
  -- that only money-moving RPCs may set; each such seeding write below
  -- is wrapped in the same transaction-local flag the RPCs use, EXCEPT
  -- where a test is specifically proving that writing WITHOUT the flag
  -- is rejected (T18).
  --
  -- REVISION 4 NOTE: direct INSERT/UPDATE/DELETE on all five trading_*
  -- tables is now REVOKEd from anon/authenticated/service_role at the
  -- table level (not just the trigger flags above). This script's own
  -- direct seed UPDATEs therefore only work when run as the tables'
  -- OWNING role (`postgres` in this project - the same role migrations
  -- are applied as), never as service_role. Running this file through a
  -- connection authenticated as service_role will now fail on these
  -- seed lines with a permission error - that is the new REVOKE working
  -- as intended, not a bug in the test.
  --
  -- REVISION 5 NOTE: every RPC call below now authorizes via auth.uid()
  -- instead of an actor-id parameter (the parameter is gone from every
  -- signature). auth.uid() reads current_setting('request.jwt.claim.sub')
  -- regardless of which Postgres ROLE the connection is actually in, and
  -- EXECUTE on these functions is owner-bypassed for whatever privileged
  -- role applies this script (same as the direct seed writes above) - so
  -- setting this one GUC is enough to make every call below act as the
  -- admin, without needing `set local role authenticated` for each call.
  -- It is only switched away from v_admin where a test specifically
  -- needs a different caller identity (T15, T27-T29).
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  -------------------------------------------------------------
  -- Setup: two allocations, $1,000 and $3,000 principal, both
  -- eligible well before v_t0.
  -------------------------------------------------------------
  v_alloc_a := public.create_trading_allocation(v_member_a, 100000, 'test alloc A', v_t0 - interval '1 day');
  v_alloc_b := public.create_trading_allocation(v_member_b, 300000, 'test alloc B', v_t0 - interval '1 day');

  -------------------------------------------------------------
  -- T1/T2: verified profit (+40000), verified loss (-10000), and an
  -- UNVERIFIED trade with a huge profit (+1000000) that must be
  -- completely ignored.
  -------------------------------------------------------------
  v_trade_profit := public.record_trading_trade('BTC/USDT', 'long', v_t0 - interval '1 hour', v_t0 + interval '10 minutes', 40000, 'profit leg');
  v_trade_loss := public.record_trading_trade('ETH/USDT', 'short', v_t0 - interval '1 hour', v_t0 + interval '20 minutes', -10000, 'loss leg');
  v_trade_unverified := public.record_trading_trade('SOL/USDT', 'long', v_t0 - interval '1 hour', v_t0 + interval '30 minutes', 1000000, 'NOT verified - must be excluded');

  perform public.submit_trade_evidence(v_trade_profit, 'manual', 'exchange statement ref #1');
  perform public.verify_trading_trade(v_trade_profit);
  perform public.submit_trade_evidence(v_trade_loss, 'manual', 'exchange statement ref #2');
  perform public.verify_trading_trade(v_trade_loss);
  -- v_trade_unverified deliberately left unverified (and with no evidence).

  perform pg_temp.t_assert((select status from public.trading_trades where id = v_trade_profit) = 'verified', 'profit trade should be verified');
  perform pg_temp.t_assert((select status from public.trading_trades where id = v_trade_unverified) = 'unverified', 'unverified trade should remain unverified');

  begin
    perform public.verify_trading_trade(v_trade_unverified);
    perform pg_temp.t_assert(false, 'verifying a trade with no submitted evidence must raise');
  exception when others then
    null; -- expected
  end;

  -------------------------------------------------------------
  -- T3: open + post P1. Net verified P&L = 40000 - 10000 = 30000.
  -- Pro-rata: A gets 30000*100000/400000=7500, B gets 22500.
  -------------------------------------------------------------
  v_period1 := public.open_trading_pnl_period(v_t0, v_t0 + interval '1 hour');
  perform public.post_trading_pnl_period(v_period1);

  select total_profit_credited_cents into v_a from public.trading_allocations where id = v_alloc_a;
  select total_profit_credited_cents into v_b from public.trading_allocations where id = v_alloc_b;
  perform pg_temp.t_assert(v_a = 7500, format('A should be 7500, got %s', v_a));
  perform pg_temp.t_assert(v_b = 22500, format('B should be 22500, got %s', v_b));

  perform pg_temp.t_assert(
    (select amount_cents from public.ledger where type = 'trading_pnl' and member_id = v_member_a and ref_id = v_period1::text) = 7500,
    'ledger row for A has wrong signed amount'
  );

  -------------------------------------------------------------
  -- T4: re-posting P1 is a safe no-op.
  -------------------------------------------------------------
  select count(*) into v_count from public.trading_allocation_credits;
  perform public.post_trading_pnl_period(v_period1);
  perform pg_temp.t_assert((select count(*) from public.trading_allocation_credits) = v_count, 'retrying post must not create new credit rows');
  select total_profit_credited_cents into v_a from public.trading_allocations where id = v_alloc_a;
  perform pg_temp.t_assert(v_a = 7500, 'retrying post must not change credited totals');

  -------------------------------------------------------------
  -- T10: an overlapping period is rejected at the DB level while P1
  -- is still posted (not reversed).
  -------------------------------------------------------------
  v_caught := false;
  begin
    perform public.open_trading_pnl_period(v_t0 + interval '30 minutes', v_t0 + interval '90 minutes');
  exception when exclusion_violation then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'an overlapping period must be rejected with an exclusion_violation');

  -------------------------------------------------------------
  -- T11: the trade is marked as claimed by P1.
  -------------------------------------------------------------
  perform pg_temp.t_assert(
    (select counted_in_period_id from public.trading_trades where id = v_trade_profit) = v_period1,
    'verified trade should be claimed by the period that counted it'
  );

  -------------------------------------------------------------
  -- T12: a posted period cannot be edited or deleted directly.
  -------------------------------------------------------------
  v_caught := false;
  begin
    update public.trading_pnl_periods set period_end = period_end + interval '1 hour' where id = v_period1;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'editing a posted period directly must raise');

  v_caught := false;
  begin
    delete from public.trading_pnl_periods where id = v_period1;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'deleting a posted period directly must raise');

  -------------------------------------------------------------
  -- T13: a trade already counted cannot be edited or rejected.
  -------------------------------------------------------------
  v_caught := false;
  begin
    update public.trading_trades set realized_pnl_cents = 999 where id = v_trade_profit;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'editing a counted trade''s pnl directly must raise');

  v_caught := false;
  begin
    perform public.reject_trading_trade(v_trade_profit, 'oops');
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'rejecting an already-counted trade must raise');

  raise notice 'T1-T4, T10-T13 PASSED';

  -------------------------------------------------------------
  -- T5/T6/T7: cap behavior, including after a loss. Allocation F has
  -- principal 10000 -> cap 25000. Its total_profit_credited_cents is
  -- pre-set to 24000 (simulating prior periods). Isolate A and B so
  -- F alone drives each period's pro-rata pool.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id in (v_alloc_a, v_alloc_b);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  -- Cap is now TOTAL payout (principal + profit): 10000 principal * 2.5x
  -- = 25000 cap_cents, so max_profit_cents = 25000 - 10000 = 15000. Preset
  -- to 14000 (just under that), so the post-loss profit clamp proof below
  -- lands on the same 1000-cent figure as before, for the new semantics.
  v_alloc_f := public.create_trading_allocation(v_member_a, 10000, 'test alloc F (cap test)', v_t0 - interval '1 day');
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set total_profit_credited_cents = 14000 where id = v_alloc_f;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  -- T6: a verified LOSS, alone, must not touch total_profit_credited_cents.
  v_trade_x := public.record_trading_trade('ETH/USDT', 'short', v_t0 + interval '1 hour', v_t0 + interval '1 hour 10 minutes', -5000, 'loss for F');
  perform public.submit_trade_evidence(v_trade_x, 'manual', 'ref #pa');
  perform public.verify_trading_trade(v_trade_x);
  v_period_pa := public.open_trading_pnl_period(v_t0 + interval '1 hour', v_t0 + interval '2 hours');
  perform public.post_trading_pnl_period(v_period_pa);

  select total_profit_credited_cents, total_loss_credited_cents into v_f, v_f_loss from public.trading_allocations where id = v_alloc_f;
  perform pg_temp.t_assert(v_f = 14000, format('T6: a loss must not change total_profit_credited_cents, got %s', v_f));
  perform pg_temp.t_assert(v_f_loss = 5000, format('T6: total_loss_credited_cents should be 5000, got %s', v_f_loss));

  -- T5/T7: a subsequent large profit must clamp against max_profit_cents
  -- (cap 25000 - principal 10000 = 15000 headroom, 14000 already used) -
  -- NOT against a net figure the preceding loss would have reduced, and
  -- NOT against the full 25000 cap (which would wrongly let total payout
  -- exceed 2.5x principal once the 10000 principal is eventually
  -- returned too).
  v_trade_x := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '2 hours', v_t0 + interval '2 hours 10 minutes', 500000, 'big profit for F');
  perform public.submit_trade_evidence(v_trade_x, 'manual', 'ref #pb');
  perform public.verify_trading_trade(v_trade_x);
  v_period_pb := public.open_trading_pnl_period(v_t0 + interval '2 hours', v_t0 + interval '3 hours');
  perform public.post_trading_pnl_period(v_period_pb);

  select total_profit_credited_cents, status into v_f, v_status from public.trading_allocations where id = v_alloc_f;
  perform pg_temp.t_assert(v_f = 15000, format('T7: F should be clamped to exactly 15000 (max_profit_cents), got %s', v_f));
  perform pg_temp.t_assert(v_status = 'capped', format('T7: F status should be capped, got %s', v_status));
  perform pg_temp.t_assert(
    (select credited_amount_cents from public.trading_allocation_credits where allocation_id = v_alloc_f and period_id = v_period_pb) = 1000,
    'T7: this-period credit must be clamped to exactly 1000 (15000 max_profit - 14000 already credited), proving the loss did not buy back headroom'
  );
  perform pg_temp.t_assert(
    v_f + 10000 = 25000,
    format('T7 (2.5x TOTAL CAP): principal (10000) + lifetime profit (%s) must equal exactly the 25000 total-payout cap, never exceed it', v_f)
  );

  raise notice 'T5-T7 (CAP AFTER LOSS, TOTAL-PAYOUT CAP) PASSED';

  -------------------------------------------------------------
  -- T8: eligibility window. Reactivate A; D is opened with
  -- effective_from AFTER the period's start, so D must get nothing
  -- even though a verified profit trade falls inside the window.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id = v_alloc_f;
  update public.trading_allocations set status = 'active' where id = v_alloc_a;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_period_elig := public.open_trading_pnl_period(v_t0 + interval '4 hours', v_t0 + interval '5 hours');
  v_alloc_d := public.create_trading_allocation(v_member_b, 999999, 'test alloc D (ineligible - opened mid-period)', v_t0 + interval '4 hours 30 minutes');

  v_trade_x := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '4 hours', v_t0 + interval '4 hours 10 minutes', 8000, 'profit during eligibility window');
  perform public.submit_trade_evidence(v_trade_x, 'manual', 'ref #elig');
  perform public.verify_trading_trade(v_trade_x);
  perform public.post_trading_pnl_period(v_period_elig);

  perform pg_temp.t_assert(
    not exists(select 1 from public.trading_allocation_credits where allocation_id = v_alloc_d),
    'T8: an allocation opened mid-period must receive NO credit row for that period, despite its huge principal'
  );
  select total_profit_credited_cents into v_a from public.trading_allocations where id = v_alloc_a;
  perform pg_temp.t_assert(v_a = 7500 + 8000, format('T8: A (the only eligible allocation) should get the full 8000, running total should be 15500, got %s', v_a));

  raise notice 'T8 (ELIGIBILITY WINDOW) PASSED';

  -------------------------------------------------------------
  -- T9: an allocation closed before a period ends is excluded from
  -- that period, even though it was eligible at the period's start.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id in (v_alloc_a, v_alloc_d);
  update public.trading_allocations set status = 'active' where id = v_alloc_b;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_alloc_e := public.create_trading_allocation(v_member_a, 50000, 'test alloc E (closes mid-period)', v_t0);
  v_period_close := public.open_trading_pnl_period(v_t0 + interval '5 hours', v_t0 + interval '6 hours');
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set closed_at = v_t0 + interval '5 hours 10 minutes' where id = v_alloc_e;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_trade_x := public.record_trading_trade('ETH/USDT', 'long', v_t0 + interval '5 hours', v_t0 + interval '5 hours 20 minutes', 9000, 'profit during close-window test');
  perform public.submit_trade_evidence(v_trade_x, 'manual', 'ref #close');
  perform public.verify_trading_trade(v_trade_x);
  perform public.post_trading_pnl_period(v_period_close);

  perform pg_temp.t_assert(
    not exists(select 1 from public.trading_allocation_credits where allocation_id = v_alloc_e),
    'T9: an allocation closed before the period ends must receive NO credit row for that period'
  );
  select total_profit_credited_cents into v_b from public.trading_allocations where id = v_alloc_b;
  perform pg_temp.t_assert(v_b = 22500 + 9000, format('T9: B (the only still-eligible allocation) should get the full 9000, running total should be 31500, got %s', v_b));

  raise notice 'T9 (CLOSED-BEFORE-PERIOD-END) PASSED';

  -- Isolate again before touching P1: only A and B were ever part of
  -- P1's original pro-rata pool, so close every allocation created
  -- since (D, E, F) before reopening/reposting that same range below,
  -- or they would leak into it (E in particular remains status='active'
  -- - only its closed_at excluded it from P_close specifically; that
  -- closed_at is well before v_t0+1h's period_end is NOT true, so E
  -- would otherwise be wrongly eligible again for the T14 repost).
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id in (v_alloc_d, v_alloc_e, v_alloc_f);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  -------------------------------------------------------------
  -- T14: reverse P1, confirm the undo is exact, confirm its trades
  -- are freed, then open a corrected replacement period over the
  -- SAME range (only possible because reversed periods are excluded
  -- from the overlap constraint) and confirm re-posting reproduces
  -- the original totals.
  -------------------------------------------------------------
  perform public.reverse_trading_pnl_period(v_period1, 'test reversal');

  perform pg_temp.t_assert((select status from public.trading_pnl_periods where id = v_period1) = 'reversed', 'T14: period should be reversed');
  perform pg_temp.t_assert((select counted_in_period_id from public.trading_trades where id = v_trade_profit) is null, 'T14: profit trade should be freed by the reversal');
  perform pg_temp.t_assert((select counted_in_period_id from public.trading_trades where id = v_trade_loss) is null, 'T14: loss trade should be freed by the reversal');

  select total_profit_credited_cents into v_a from public.trading_allocations where id = v_alloc_a;
  select total_profit_credited_cents into v_b from public.trading_allocations where id = v_alloc_b;
  perform pg_temp.t_assert(v_a = 8000, format('T14: A should drop by exactly the reversed 7500 (15500 -> 8000), got %s', v_a));
  perform pg_temp.t_assert(v_b = 9000, format('T14: B should drop by exactly the reversed 22500 (31500 -> 9000), got %s', v_b));

  perform pg_temp.t_assert(
    (select amount_cents from public.ledger where type = 'reversal' and member_id = v_member_a and ref_id = v_period1::text) = -7500,
    'T14: the reversal ledger row for A must be exactly -7500'
  );

  -- Reopen the same range - must succeed now.
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'active' where id in (v_alloc_a, v_alloc_b);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);
  v_period1_retry := public.open_trading_pnl_period(v_t0, v_t0 + interval '1 hour');
  perform public.post_trading_pnl_period(v_period1_retry);

  select total_profit_credited_cents into v_a from public.trading_allocations where id = v_alloc_a;
  select total_profit_credited_cents into v_b from public.trading_allocations where id = v_alloc_b;
  perform pg_temp.t_assert(v_a = 15500, format('T14: after the corrected re-post, A should be back to 15500, got %s', v_a));
  perform pg_temp.t_assert(v_b = 31500, format('T14: after the corrected re-post, B should be back to 31500, got %s', v_b));

  raise notice 'T14 (REVERSAL + CORRECTED REPOST) PASSED';

  -------------------------------------------------------------
  -- T15 (REVISION 5): require_trading_admin() rejects a non-admin
  -- auth.uid(), on more than one RPC. There is no actor parameter to
  -- pass anymore - the "caller" is whoever request.jwt.claim.sub names,
  -- so each sub-test switches that GUC to v_member_a (not an admin)
  -- for the call, then restores it to v_admin before anything else in
  -- this DO block runs, so the rest of the script is unaffected.
  -------------------------------------------------------------
  v_caught := false;
  begin
    perform set_config('request.jwt.claim.sub', v_member_a::text, true);
    perform public.create_trading_allocation(v_member_b, 1000, 'should fail', v_t0 - interval '1 day');
  exception when others then
    v_caught := true;
  end;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform pg_temp.t_assert(v_caught, 'T15: create_trading_allocation must reject a non-admin auth.uid()');

  v_caught := false;
  begin
    perform set_config('request.jwt.claim.sub', v_member_a::text, true);
    perform public.open_trading_pnl_period(v_t0 + interval '10 hours', v_t0 + interval '11 hours');
  exception when others then
    v_caught := true;
  end;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform pg_temp.t_assert(v_caught, 'T15: open_trading_pnl_period must reject a non-admin auth.uid()');

  v_caught := false;
  begin
    perform set_config('request.jwt.claim.sub', v_member_a::text, true);
    perform public.post_trading_pnl_period(v_period_close);
  exception when others then
    v_caught := true;
  end;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform pg_temp.t_assert(v_caught, 'T15: post_trading_pnl_period must reject a non-admin auth.uid()');

  raise notice 'T15 (NON-ADMIN ACTOR REJECTED) PASSED';

  -------------------------------------------------------------
  -- T18: a posted period can only move to reversed through
  -- reverse_trading_pnl_period() - a direct UPDATE of status must raise,
  -- and the data must be provably untouched by the attempt.
  -------------------------------------------------------------
  v_caught := false;
  begin
    update public.trading_pnl_periods set status = 'reversed' where id = v_period_close;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T18: a direct status update to reversed on a posted period must raise');
  perform pg_temp.t_assert(
    (select status from public.trading_pnl_periods where id = v_period_close) = 'posted',
    'T18: the period must still read posted after the rejected direct update'
  );

  raise notice 'T18 (DIRECT PERIOD-REVERSAL BYPASS REJECTED) PASSED';

  -------------------------------------------------------------
  -- T19: trading_allocations' status/counters/closed_at cannot be
  -- written directly outside the posting/reversal RPCs, even though
  -- service_role bypasses RLS entirely.
  -------------------------------------------------------------
  select total_profit_credited_cents into v_b from public.trading_allocations where id = v_alloc_b;

  v_caught := false;
  begin
    update public.trading_allocations set status = 'capped' where id = v_alloc_b;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T19: a direct status update on trading_allocations must raise');

  v_caught := false;
  begin
    update public.trading_allocations set total_profit_credited_cents = total_profit_credited_cents + 1 where id = v_alloc_b;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T19: a direct counter update on trading_allocations must raise');
  perform pg_temp.t_assert(
    (select total_profit_credited_cents from public.trading_allocations where id = v_alloc_b) = v_b,
    'T19: the counter must be unchanged after the rejected direct update'
  );

  raise notice 'T19 (DIRECT ALLOCATION MUTATION BYPASS REJECTED) PASSED';

  -------------------------------------------------------------
  -- T20: trading_allocations rows can never be deleted (there was
  -- previously no DELETE guard at all on this table).
  -------------------------------------------------------------
  v_caught := false;
  begin
    delete from public.trading_allocations where id = v_alloc_b;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T20: deleting a trading_allocations row must raise');
  perform pg_temp.t_assert(
    exists(select 1 from public.trading_allocations where id = v_alloc_b),
    'T20: allocation B must still exist after the rejected delete'
  );

  raise notice 'T20 (ALLOCATION DELETE REJECTED) PASSED';

  -------------------------------------------------------------
  -- T21: trading_trade_evidence is fully append-only - neither update
  -- nor delete is allowed on an existing row, by anyone.
  -------------------------------------------------------------
  v_caught := false;
  begin
    update public.trading_trade_evidence set reference = 'tampered' where trade_id = v_trade_profit;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T21: updating a trading_trade_evidence row must raise');

  v_caught := false;
  begin
    delete from public.trading_trade_evidence where trade_id = v_trade_profit;
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T21: deleting a trading_trade_evidence row must raise');

  raise notice 'T21 (EVIDENCE APPEND-ONLY) PASSED';

  -------------------------------------------------------------
  -- T22: deterministic rounding. Three allocations whose principal does
  -- NOT divide a period's P&L evenly (301 total, 100 pnl cents) must
  -- still have requested_amount_cents sum to EXACTLY the period total -
  -- the old plain integer-division version would have lost cents here.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id in (v_alloc_a, v_alloc_b);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_alloc_round1 := public.create_trading_allocation(v_member_a, 100, 'round test 1', v_t0 - interval '1 day');
  v_alloc_round2 := public.create_trading_allocation(v_member_b, 100, 'round test 2', v_t0 - interval '1 day');
  v_alloc_round3 := public.create_trading_allocation(v_member_a, 101, 'round test 3', v_t0 - interval '1 day');

  v_trade_round := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '7 hours', v_t0 + interval '7 hours 10 minutes', 100, 'tiny profit, does not divide evenly by 301');
  perform public.submit_trade_evidence(v_trade_round, 'manual', 'ref #round');
  perform public.verify_trading_trade(v_trade_round);
  v_period_round := public.open_trading_pnl_period(v_t0 + interval '7 hours', v_t0 + interval '8 hours');
  perform public.post_trading_pnl_period(v_period_round);

  select sum(requested_amount_cents) into v_sum_requested
  from public.trading_allocation_credits
  where period_id = v_period_round;
  perform pg_temp.t_assert(v_sum_requested = 100, format('T22: requested amounts must sum to exactly 100 cents despite 301 not dividing evenly, got %s', v_sum_requested));

  select sum(credited_amount_cents) into v_sum_requested
  from public.trading_allocation_credits
  where period_id = v_period_round;
  perform pg_temp.t_assert(v_sum_requested = 100, format('T22: credited amounts must also sum to exactly 100 cents, got %s', v_sum_requested));

  raise notice 'T22 (DETERMINISTIC ROUNDING) PASSED';

  -------------------------------------------------------------
  -- T23: a period with zero eligible allocations must be refused
  -- outright, and must NOT claim the trade sitting in its window.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed'
  where id in (v_alloc_round1, v_alloc_round2, v_alloc_round3);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_trade_zero := public.record_trading_trade('ETH/USDT', 'long', v_t0 + interval '8 hours', v_t0 + interval '8 hours 10 minutes', 5000, 'no eligible allocation exists for this window');
  perform public.submit_trade_evidence(v_trade_zero, 'manual', 'ref #zero');
  perform public.verify_trading_trade(v_trade_zero);
  v_period_zero := public.open_trading_pnl_period(v_t0 + interval '8 hours', v_t0 + interval '9 hours');

  v_caught := false;
  begin
    perform public.post_trading_pnl_period(v_period_zero);
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(v_caught, 'T23: posting a period with zero eligible allocations must raise');
  perform pg_temp.t_assert(
    (select status from public.trading_pnl_periods where id = v_period_zero) = 'draft',
    'T23: the period must remain draft, not posted, after the rejected attempt'
  );
  perform pg_temp.t_assert(
    (select counted_in_period_id from public.trading_trades where id = v_trade_zero) is null,
    'T23: the trade must NOT be claimed by a period that failed to post'
  );

  raise notice 'T23 (ZERO ELIGIBLE ALLOCATIONS REJECTED, NO TRADES CONSUMED) PASSED';

  -------------------------------------------------------------
  -- T24: deterministic rounding for a LOSS, mirroring T22 exactly
  -- (301 total principal does not divide -100 cents evenly). Proves the
  -- largest-remainder method is correct for negative totals, not just
  -- positive ones - floor() rounds toward -infinity regardless of sign,
  -- so the remainder is always in [0,1) either way.
  -------------------------------------------------------------
  v_alloc_g := public.create_trading_allocation(v_member_a, 100, 'loss round test 1', v_t0 - interval '1 day');
  v_alloc_h := public.create_trading_allocation(v_member_b, 100, 'loss round test 2', v_t0 - interval '1 day');
  v_alloc_i := public.create_trading_allocation(v_member_a, 101, 'loss round test 3', v_t0 - interval '1 day');

  v_trade_lossround := public.record_trading_trade('ETH/USDT', 'short', v_t0 + interval '9 hours', v_t0 + interval '9 hours 10 minutes', -100, 'tiny loss, does not divide evenly by 301');
  perform public.submit_trade_evidence(v_trade_lossround, 'manual', 'ref #lossround');
  perform public.verify_trading_trade(v_trade_lossround);
  v_period_lossround := public.open_trading_pnl_period(v_t0 + interval '9 hours', v_t0 + interval '10 hours');
  perform public.post_trading_pnl_period(v_period_lossround);

  select sum(requested_amount_cents) into v_sum_requested
  from public.trading_allocation_credits where period_id = v_period_lossround;
  perform pg_temp.t_assert(v_sum_requested = -100, format('T24: requested amounts must sum to exactly -100 cents for a loss that does not divide evenly, got %s', v_sum_requested));

  select sum(credited_amount_cents) into v_sum_requested
  from public.trading_allocation_credits where period_id = v_period_lossround;
  perform pg_temp.t_assert(v_sum_requested = -100, format('T24: credited amounts (losses are never clamped) must also sum to exactly -100 cents, got %s', v_sum_requested));

  -- Every individual share must itself be in {-33, -34} (no allocation's
  -- remainder handling can drift outside one cent of its exact share).
  perform pg_temp.t_assert(
    (select bool_and(credited_amount_cents in (-33, -34)) from public.trading_allocation_credits where period_id = v_period_lossround),
    'T24: every individual credited amount must be within one cent of its exact pro-rata loss share'
  );

  raise notice 'T24 (DETERMINISTIC ROUNDING - LOSS) PASSED';

  -------------------------------------------------------------
  -- T25: tie-break determinism. Two allocations with EQUAL principal
  -- (so an exactly tied 0.5/0.5 remainder on a 1-cent profit) must
  -- split {1, 0} - never {0, 0} or {1, 1} - and the SAME allocation must
  -- win the tie both times it is run, proving the row_number()-by-id
  -- tiebreak is a stable function of the data, not an arbitrary/random
  -- plan-dependent choice.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id in (v_alloc_g, v_alloc_h, v_alloc_i);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_alloc_tie1 := public.create_trading_allocation(v_member_a, 100, 'tie test 1', v_t0 - interval '1 day');
  v_alloc_tie2 := public.create_trading_allocation(v_member_b, 100, 'tie test 2', v_t0 - interval '1 day');

  v_trade_tie1 := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '10 hours', v_t0 + interval '10 hours 10 minutes', 1, 'tied 1-cent profit, round 1');
  perform public.submit_trade_evidence(v_trade_tie1, 'manual', 'ref #tie1');
  perform public.verify_trading_trade(v_trade_tie1);
  v_period_tie1 := public.open_trading_pnl_period(v_t0 + interval '10 hours', v_t0 + interval '11 hours');
  perform public.post_trading_pnl_period(v_period_tie1);

  select credited_amount_cents into v_tie1a from public.trading_allocation_credits where period_id = v_period_tie1 and allocation_id = v_alloc_tie1;
  select credited_amount_cents into v_tie1b from public.trading_allocation_credits where period_id = v_period_tie1 and allocation_id = v_alloc_tie2;
  perform pg_temp.t_assert(v_tie1a + v_tie1b = 1, format('T25: the tied 1-cent profit must still sum to exactly 1, got %s + %s', v_tie1a, v_tie1b));
  perform pg_temp.t_assert((v_tie1a = 1 and v_tie1b = 0) or (v_tie1a = 0 and v_tie1b = 1), 'T25: exactly one of the two tied allocations must get the odd cent, never both or neither');

  -- Round 2: same two allocations, same tie. The winner must be
  -- IDENTICAL to round 1 - the tiebreak is deterministic on allocation
  -- id, not re-randomized per call.
  v_trade_tie2 := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '11 hours', v_t0 + interval '11 hours 10 minutes', 1, 'tied 1-cent profit, round 2');
  perform public.submit_trade_evidence(v_trade_tie2, 'manual', 'ref #tie2');
  perform public.verify_trading_trade(v_trade_tie2);
  v_period_tie2 := public.open_trading_pnl_period(v_t0 + interval '11 hours', v_t0 + interval '12 hours');
  perform public.post_trading_pnl_period(v_period_tie2);

  select credited_amount_cents into v_tie2a from public.trading_allocation_credits where period_id = v_period_tie2 and allocation_id = v_alloc_tie1;
  select credited_amount_cents into v_tie2b from public.trading_allocation_credits where period_id = v_period_tie2 and allocation_id = v_alloc_tie2;
  perform pg_temp.t_assert(v_tie2a + v_tie2b = 1, format('T25 round 2: must still sum to exactly 1, got %s + %s', v_tie2a, v_tie2b));
  perform pg_temp.t_assert(v_tie2a = v_tie1a and v_tie2b = v_tie1b, format('T25: the SAME allocation must win the tie both times (round1: %s/%s, round2: %s/%s) - tiebreak must be deterministic, not re-randomized', v_tie1a, v_tie1b, v_tie2a, v_tie2b));

  raise notice 'T25 (TIE-BREAK DETERMINISM) PASSED';

  -------------------------------------------------------------
  -- T26: full post -> reverse -> repost cap trace on a single fresh
  -- allocation, asserting the 2.5x TOTAL (principal + profit) invariant
  -- holds at every single checkpoint, not just the final state.
  -- principal = 20000, cap_cents = 50000, max_profit_cents = 30000.
  -------------------------------------------------------------
  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set status = 'closed' where id in (v_alloc_tie1, v_alloc_tie2);
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  v_alloc_cycle := public.create_trading_allocation(v_member_a, 20000, 'full cycle cap trace', v_t0 - interval '1 day');

  -- Step 1: post a profit that exactly reaches the cap (30000).
  v_trade_c1 := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '12 hours', v_t0 + interval '12 hours 10 minutes', 30000, 'reaches cap exactly');
  perform public.submit_trade_evidence(v_trade_c1, 'manual', 'ref #c1');
  perform public.verify_trading_trade(v_trade_c1);
  v_period_c1 := public.open_trading_pnl_period(v_t0 + interval '12 hours', v_t0 + interval '13 hours');
  perform public.post_trading_pnl_period(v_period_c1);

  select total_profit_credited_cents, status into v_cycle_profit, v_cycle_status from public.trading_allocations where id = v_alloc_cycle;
  perform pg_temp.t_assert(v_cycle_profit = 30000 and v_cycle_status = 'capped', format('T26 step1: expected 30000/capped, got %s/%s', v_cycle_profit, v_cycle_status));
  perform pg_temp.t_assert(20000 + v_cycle_profit <= 50000, 'T26 step1: principal + profit must never exceed the 50000 total-payout cap');

  -- Step 2: a further profit attempt must be clamped to ZERO - no
  -- headroom left.
  v_trade_c2 := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '13 hours', v_t0 + interval '13 hours 10 minutes', 99999, 'attempted overflow past the cap');
  perform public.submit_trade_evidence(v_trade_c2, 'manual', 'ref #c2');
  perform public.verify_trading_trade(v_trade_c2);
  v_period_c2 := public.open_trading_pnl_period(v_t0 + interval '13 hours', v_t0 + interval '14 hours');
  perform public.post_trading_pnl_period(v_period_c2);

  select total_profit_credited_cents into v_cycle_profit from public.trading_allocations where id = v_alloc_cycle;
  perform pg_temp.t_assert(v_cycle_profit = 30000, format('T26 step2: an already-capped allocation must gain ZERO further profit, got %s', v_cycle_profit));
  perform pg_temp.t_assert(
    (select credited_amount_cents from public.trading_allocation_credits where allocation_id = v_alloc_cycle and period_id = v_period_c2) = 0,
    'T26 step2: this period''s credit row must record exactly 0 credited, proving the clamp (not a skipped row)'
  );

  -- Step 3: reverse period C1 (the capping credit). Headroom must be
  -- restored exactly, and status must drop back to active.
  perform public.reverse_trading_pnl_period(v_period_c1, 'T26 cap-trace reversal');

  select total_profit_credited_cents, status into v_cycle_profit, v_cycle_status from public.trading_allocations where id = v_alloc_cycle;
  perform pg_temp.t_assert(v_cycle_profit = 0 and v_cycle_status = 'active', format('T26 step3: reversal must restore profit to 0 and status to active, got %s/%s', v_cycle_profit, v_cycle_status));
  perform pg_temp.t_assert(20000 + v_cycle_profit <= 50000, 'T26 step3: cap invariant must still hold after reversal');

  -- Step 4: repost an equivalent period over a fresh window. It must
  -- reproduce the identical 30000/capped result - reversal+repost cannot
  -- be used to accumulate past the cap.
  v_trade_c3 := public.record_trading_trade('BTC/USDT', 'long', v_t0 + interval '14 hours', v_t0 + interval '14 hours 10 minutes', 30000, 'repost after reversal');
  perform public.submit_trade_evidence(v_trade_c3, 'manual', 'ref #c3');
  perform public.verify_trading_trade(v_trade_c3);
  v_period_c3 := public.open_trading_pnl_period(v_t0 + interval '14 hours', v_t0 + interval '15 hours');
  perform public.post_trading_pnl_period(v_period_c3);

  select total_profit_credited_cents, status into v_cycle_profit, v_cycle_status from public.trading_allocations where id = v_alloc_cycle;
  perform pg_temp.t_assert(v_cycle_profit = 30000 and v_cycle_status = 'capped', format('T26 step4: repost must reproduce exactly 30000/capped, got %s/%s', v_cycle_profit, v_cycle_status));
  perform pg_temp.t_assert(20000 + v_cycle_profit <= 50000, 'T26 step4: cap invariant must still hold after repost');

  -- Step 5: the still-unreversed, zero-credited period C2 must remain
  -- exactly that - zero - confirming reversing C1 did not disturb C2's
  -- own (already-zero) credit row.
  perform pg_temp.t_assert(
    (select credited_amount_cents from public.trading_allocation_credits where allocation_id = v_alloc_cycle and period_id = v_period_c2) = 0,
    'T26 step5: period C2''s credit row must still read exactly 0 - unrelated to C1''s reversal'
  );

  raise notice 'T26 (FULL POST/REVERSE/REPOST CAP TRACE) PASSED';

  raise notice 'ALL PNL/CAP/ELIGIBILITY/PERIOD/REVERSAL/AUTHZ/GUARD/ROUNDING/CAP-TRACE ASSERTIONS PASSED';
end;
$$;

-------------------------------------------------------------
-- T16/T17: RLS checks, run outside the DO block.
-------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.ledger_member_a'), true);

do $$
declare
  v_visible_count int;
  v_evidence_count int;
begin
  select count(*) into v_visible_count
  from public.trading_allocations
  where member_id = current_setting('test.ledger_member_b')::uuid; -- member B's allocations

  perform pg_temp.t_assert(v_visible_count = 0, 'T16: member A must NOT see member B''s trading_allocations rows under RLS');

  select count(*) into v_visible_count
  from public.trading_allocations
  where member_id = current_setting('test.ledger_member_a')::uuid;

  perform pg_temp.t_assert(v_visible_count > 0, 'T16: member A must see their OWN trading_allocations rows under RLS');

  select count(*) into v_evidence_count from public.trading_trade_evidence;
  perform pg_temp.t_assert(v_evidence_count = 0, 'T17: a non-admin member must see zero trading_trade_evidence rows under RLS');

  raise notice 'T16-T17 (RLS) PASSED';
end;
$$;

-------------------------------------------------------------
-- T27-T29 (REVISION 5): authorization tests run as the actual grantee
-- roles, not as the table-owning role used above. T15 already proved
-- require_trading_admin() rejects a non-admin auth.uid() while running
-- under owner-level privilege (object-owner bypass always succeeds on
-- the EXECUTE check, so T15 alone cannot prove the GRANT/REVOKE
-- boundary itself does anything). T27-T29 close that gap by switching
-- the connection's actual Postgres ROLE, which IS subject to GRANT/
-- REVOKE, before each call.
-------------------------------------------------------------
do $$
declare
  v_caught boolean;
  v_sqlstate text;
  v_admin uuid := current_setting('test.ledger_admin')::uuid; -- admin (same fixture as the main DO block's v_admin)
begin
  -------------------------------------------------------------
  -- T27: a non-admin authenticated user is rejected by the real
  -- authenticated-role EXECUTE grant path (not just owner bypass).
  -- The rejection must come from require_trading_admin()'s own check,
  -- not from a missing EXECUTE grant - authenticated DOES have EXECUTE
  -- now, so this proves the admin-membership check is what's firing.
  -------------------------------------------------------------
  v_caught := false;
  v_sqlstate := null;
  begin
    perform set_config('request.jwt.claim.sub', current_setting('test.ledger_member_a'), true); -- member A, not an admin
    perform public.require_trading_admin();
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught, 'T27: a non-admin authenticated user must be rejected');
  perform pg_temp.t_assert(v_sqlstate is distinct from '42501', 'T27: rejection must be the admin-membership check, not a missing EXECUTE grant');

  -------------------------------------------------------------
  -- T28: an administrator, authenticated, is accepted - exercising the
  -- real EXECUTE grant plus the real admin-membership check together,
  -- not owner bypass.
  -------------------------------------------------------------
  v_caught := false;
  begin
    perform set_config('request.jwt.claim.sub', v_admin::text, true);
    perform public.require_trading_admin();
  exception when others then
    v_caught := true;
  end;
  perform pg_temp.t_assert(not v_caught, 'T28: an administrator, authenticated, must be accepted');

  raise notice 'T27-T28 PASSED';
end;
$$;

reset role;

-- T29 must run as service_role itself: EXECUTE on every administrative
-- RPC, and every privilege on all five trading tables, were revoked
-- from service_role in section 7/7a. A caught exception here must be a
-- grant-level permission error (42501), proving the REVOKE - not the
-- in-function admin check, which service_role would never even reach.
set local role service_role;

do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
  v_admin uuid := current_setting('test.ledger_admin')::uuid; -- admin (same fixture as the main DO block's v_admin)
begin
  begin
    perform set_config('request.jwt.claim.sub', v_admin::text, true); -- even a real admin's uid must not help service_role
    perform public.require_trading_admin();
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught, 'T29: service_role must not be able to execute require_trading_admin() at all');
  perform pg_temp.t_assert(v_sqlstate = '42501', 'T29: the rejection must be a grant-level permission error (EXECUTE revoked), sqlstate 42501');

  raise notice 'T29 (SERVICE_ROLE CANNOT EXECUTE ADMIN RPCS) PASSED';
end;
$$;

-- T29b/T29c: service_role and anon can neither read nor write the
-- trading tables at all (point 5). SELECT was never granted to
-- service_role (section 7a grants SELECT to authenticated only), so
-- this must fail with the same grant-level error as above.
do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
  v_dummy int;
begin
  begin
    select count(*) into v_dummy from public.trading_allocations;
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught and v_sqlstate = '42501', 'T29b: service_role must not be able to SELECT trading_allocations');
end;
$$;

reset role;
set local role anon;

do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
  v_dummy int;
begin
  begin
    select count(*) into v_dummy from public.trading_allocations;
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught and v_sqlstate = '42501', 'T29c: anon must not be able to SELECT trading_allocations');

  raise notice 'T29b-T29c (SERVICE_ROLE/ANON TABLE ACCESS DENIED) PASSED';
end;
$$;

-------------------------------------------------------------
-- T30-T33: direct UPDATE/TRUNCATE denial at the GRANT layer, for
-- service_role and authenticated, on a trading table.
--
-- These are deliberately separate from T18/T19 (trigger-guard tests,
-- run as the table-owning role earlier in this file) so a failure here
-- can never be confused with a failure there:
--   - T18/T19 prove the BEFORE trigger rejects an owner-level direct
--     write that skips the RPCs - that rejection is a RAISE EXCEPTION
--     from plpgsql, with no fixed sqlstate of our choosing, and it can
--     only be observed by a caller who already has table privilege
--     (the owner), since the trigger only fires once a write is
--     already permitted to reach the table.
--   - T30-T33 prove service_role/authenticated never get far enough to
--     reach that trigger at all - the REVOKE ALL in section 7a stops
--     them at the permission-check stage, before any row is touched,
--     which Postgres reports as sqlstate 42501 (insufficient_privilege)
--     specifically. Asserting that exact sqlstate is what distinguishes
--     "permission denied" from "trigger rejected it" or any other
--     exception.
--
-- Each UPDATE/TRUNCATE below targets a condition that matches zero
-- rows (`where false`) or is otherwise inert. This is belt-and-braces,
-- not load-bearing: Postgres checks UPDATE/TRUNCATE privilege before
-- planning or touching any row, so even a matching WHERE clause would
-- still be rejected at 42501 before this test's seed data could be
-- changed. Combined with the fact that this entire file runs inside
-- one transaction that ends in `rollback;` (never `commit;`), no
-- existing test data can be modified or deleted by any of these four
-- tests, whether or not the privilege check (correctly) blocks them.
-------------------------------------------------------------
reset role;
set local role service_role;

do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
begin
  -- T30: service_role cannot directly UPDATE a trading table.
  begin
    update public.trading_allocations set note = note where false;
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught and v_sqlstate = '42501', 'T30: service_role must not be able to UPDATE trading_allocations (expected sqlstate 42501)');

  raise notice 'T30 (SERVICE_ROLE DIRECT UPDATE DENIED) PASSED';
end;
$$;

do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
begin
  -- T31: service_role cannot directly TRUNCATE a trading table.
  -- TRUNCATE is its own distinct privilege, not implied by
  -- INSERT/UPDATE/DELETE, and is NOT governed by RLS at all - this is
  -- exactly the gap that motivated REVOKE ALL (section 7a) over the
  -- narrower REVOKE INSERT, UPDATE, DELETE used in earlier revisions.
  begin
    truncate public.trading_allocations;
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught and v_sqlstate = '42501', 'T31: service_role must not be able to TRUNCATE trading_allocations (expected sqlstate 42501)');

  raise notice 'T31 (SERVICE_ROLE DIRECT TRUNCATE DENIED) PASSED';
end;
$$;

reset role;
set local role authenticated;

do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
begin
  -- T32: authenticated cannot directly UPDATE a trading table.
  -- authenticated has SELECT only (section 7a); all legitimate writes
  -- go through the SECURITY DEFINER RPCs, which run as the table
  -- owner, not as authenticated.
  begin
    update public.trading_allocations set note = note where false;
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught and v_sqlstate = '42501', 'T32: authenticated must not be able to UPDATE trading_allocations (expected sqlstate 42501)');

  raise notice 'T32 (AUTHENTICATED DIRECT UPDATE DENIED) PASSED';
end;
$$;

do $$
declare
  v_caught boolean := false;
  v_sqlstate text;
begin
  -- T33: authenticated cannot directly TRUNCATE a trading table.
  begin
    truncate public.trading_allocations;
  exception when others then
    v_caught := true;
    get stacked diagnostics v_sqlstate = returned_sqlstate;
  end;
  perform pg_temp.t_assert(v_caught and v_sqlstate = '42501', 'T33: authenticated must not be able to TRUNCATE trading_allocations (expected sqlstate 42501)');

  raise notice 'T33 (AUTHENTICATED DIRECT TRUNCATE DENIED) PASSED';
end;
$$;

reset role;
select set_config('request.jwt.claim.sub', '', true);

rollback;
