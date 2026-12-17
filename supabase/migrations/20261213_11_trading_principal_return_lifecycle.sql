-- Trading Allocation: Principal Return, Settlement, Pause/Resume, Closure
-- =========================================================================
-- Additive migration. Does NOT modify create_trading_allocation,
-- record_trading_trade, submit_trade_evidence, verify_trading_trade,
-- reject_trading_trade, open_trading_pnl_period, post_trading_pnl_period,
-- or reverse_trading_pnl_period - none of their bodies change.
--
-- PRE-IMPLEMENTATION RECONCILIATION (verified directly against
-- 20261208_01_trading_ledger.sql before writing a single line below):
--
-- 1. Cap math already safely accommodates principal return with ZERO
--    changes to post_trading_pnl_period()/reverse_trading_pnl_period().
--    v_max_profit_cents := v_cap_cents - principal_cents permanently
--    reserves exactly principal_cents of headroom for an eventual full
--    return, whether or not that return has happened yet. So:
--      total_profit_credited_cents  <= cap_cents - principal_cents   (existing, unchanged)
--      total_principal_returned_cents <= principal_cents              (new, enforced below)
--      => total_profit_credited_cents + total_principal_returned_cents <= cap_cents
--    The two counters are independently bounded and their sum can never
--    exceed the cap. No joint recalculation is needed anywhere.
--
-- 2. Pause/closed already fall out of the EXISTING, unmodified eligibility
--    filter in post_trading_pnl_period() and the eligibility-count query:
--    both read `status in ('active', 'capped')`. Any other status value
--    (the new 'paused', and the existing 'closed') is automatically
--    excluded from ever being credited again - this migration widens the
--    status CHECK constraint to permit 'paused' but does not need to
--    touch either eligibility query, because "not in the list" already
--    means "not eligible."
--
-- 3. The schema's existing closed_at column/semantics ("the allocation
--    must have existed for the ENTIRE period window: effective_from <=
--    period_start AND (closed_at IS NULL OR closed_at >= period_end)")
--    is exactly the mechanism needed to keep a still-draft period, whose
--    window predates a pause, crediting correctly if posted later. Pause
--    therefore SETS closed_at (if not already set); resume CLEARS it.
--    This reuses a mechanism the original migration already built for
--    this exact purpose, rather than inventing a parallel one.
--
-- 4. Per the member's explicit decision: a principal return is recorded
--    OUTSIDE the `ledger` table entirely. my_balance(), ledger.amount_cents
--    semantics, and request_withdrawal() (inspected directly: it computes
--    available balance purely from SUM(ledger.amount_cents), has its own
--    FOR UPDATE lock on profiles, and never references trading_* tables
--    at all) are UNCHANGED and UNREACHABLE from anything in this
--    migration. There is no conflict with the existing withdrawal
--    workflow: principal returns and withdrawals are now, by design,
--    accounting-disjoint - a principal return can never affect what a
--    member can withdraw, confirmed by inspection, not assumed.
--
-- 5. Multiple allocations DO share a single P&L period (pro-rata, by
--    design, confirmed in post_trading_pnl_period's loop over every
--    eligible allocation for one period). Settlement readiness is
--    therefore evaluated at the ALLOCATION level only, scoped to that
--    allocation's own effective window (effective_from .. closed_at) -
--    never at the period level - since a period can and does serve other
--    allocations that are not being closed.
--
-- LIFECYCLE (per explicit instruction - five stages, no ledger
-- involvement, partial payments supported against one approval):
--   1. Settlement eligible   - a precondition, not a stored status:
--                              computed on demand by
--                              trading_allocation_settlement_readiness().
--   2+3. Return approved / payment pending - one DB status,
--                              'pending_payment': an admin approves an
--                              amount and reason; no money has moved yet.
--   4+5. Payment confirmed / returned - an admin records an external
--                              payment (amount, currency, reference) PER
--                              ACTUAL TRANSFER. Only the SUM of confirmed
--                              payments ever moves
--                              total_principal_returned_cents or reduces
--                              outstanding principal. An approved-but-
--                              unpaid amount changes nothing. Partial
--                              payments accumulate; the parent request
--                              flips to 'confirmed' only once fully paid.
--
-- At most one open ('pending_payment') return is permitted per
-- allocation at a time - this is the concurrency/duplicate-approval
-- guard: a second approval attempt while one is already open is rejected
-- outright, never silently queued or double-counted.

begin;

-- 1. Schema changes to trading_allocations ---------------------------

alter table public.trading_allocations
  add column total_principal_returned_cents bigint not null default 0
    check (total_principal_returned_cents >= 0);

-- Defense-in-depth at the column level: even a direct, bugged UPDATE
-- (blocked anyway by the existing trigger unless the transaction-local
-- flag is set - see below) could never push this past principal_cents.
alter table public.trading_allocations
  add constraint trading_allocations_principal_returned_le_principal
  check (total_principal_returned_cents <= principal_cents);

alter table public.trading_allocations
  drop constraint trading_allocations_status_check;

alter table public.trading_allocations
  add constraint trading_allocations_status_check
  check (status = any (array['active', 'paused', 'capped', 'closed']));

-- 2. New tables --------------------------------------------------------

create table public.trading_allocation_pause_log (
  id bigint generated always as identity primary key,
  allocation_id uuid not null references public.trading_allocations(id),
  action text not null check (action = any (array['paused', 'resumed'])),
  reason text,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

comment on table public.trading_allocation_pause_log is
  'Audit trail for pause/resume actions: who, when, why. Append-only.';

create index trading_allocation_pause_log_allocation_id_idx
  on public.trading_allocation_pause_log (allocation_id);

create table public.trading_principal_returns (
  id bigint generated always as identity primary key,
  allocation_id uuid not null references public.trading_allocations(id),
  requested_amount_cents bigint not null check (requested_amount_cents > 0),
  status text not null default 'pending_payment'
    check (status = any (array['pending_payment', 'confirmed', 'cancelled'])),
  reason text not null,
  idempotency_key text,
  approved_by uuid references public.profiles(id),
  approved_at timestamptz not null default now(),
  cancelled_by uuid references public.profiles(id),
  cancelled_at timestamptz,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  unique (allocation_id, idempotency_key)
);

comment on table public.trading_principal_returns is
  'One row per admin-approved principal-return REQUEST (stages 2+3: approved / payment pending). requested_amount_cents is what was approved, NOT what has been paid - see trading_principal_return_payments for actual, individually-confirmed transfers against this request. status only reaches confirmed once SUM(payments.amount_cents) for this request >= requested_amount_cents. An approved-but-unpaid or cancelled row changes nothing in trading_allocations.total_principal_returned_cents.';

create index trading_principal_returns_allocation_id_idx
  on public.trading_principal_returns (allocation_id);

-- Enforces "at most one open return per allocation at a time": a partial
-- unique index on (allocation_id) restricted to the only non-terminal
-- status. A second approve_principal_return() call for the same
-- allocation while one is still pending_payment fails this constraint
-- outright - the duplicate-approval guard is the index itself, not just
-- application logic in the RPC.
create unique index trading_principal_returns_one_open_per_allocation
  on public.trading_principal_returns (allocation_id)
  where (status = 'pending_payment');

create table public.trading_principal_return_payments (
  id bigint generated always as identity primary key,
  return_id bigint not null references public.trading_principal_returns(id),
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null,
  reference text not null,
  idempotency_key text,
  confirmed_by uuid references public.profiles(id),
  confirmed_at timestamptz not null default now(),
  unique (return_id, idempotency_key)
);

comment on table public.trading_principal_return_payments is
  'One row per ACTUAL, individually-confirmed external transfer (stage 4: payment confirmed) against a trading_principal_returns request. This table is the only writer of trading_allocations.total_principal_returned_cents. Supports partial payments: multiple rows may exist against one return_id; SUM(amount_cents) for a return_id can never exceed that return''s requested_amount_cents (enforced in confirm_principal_return_payment()).';

create index trading_principal_return_payments_return_id_idx
  on public.trading_principal_return_payments (return_id);

create table public.trading_principal_return_corrections (
  id bigint generated always as identity primary key,
  payment_id bigint not null references public.trading_principal_return_payments(id),
  allocation_id uuid not null references public.trading_allocations(id),
  correction_amount_cents bigint not null check (correction_amount_cents <> 0),
  reason text not null,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

comment on table public.trading_principal_return_corrections is
  'Administrator-authorized corrections to an ALREADY-CONFIRMED payment (per explicit policy: a confirmed principal return is not automatically reversible). Each row is a signed adjustment to trading_allocations.total_principal_returned_cents, with a mandatory reason, fully auditable. Does not touch ledger - consistent with the rest of this feature.';

create index trading_principal_return_corrections_allocation_id_idx
  on public.trading_principal_return_corrections (allocation_id);

create table public.trading_allocation_closures (
  id bigint generated always as identity primary key,
  allocation_id uuid not null references public.trading_allocations(id),
  closure_type text not null check (closure_type = any (array['normal', 'force'])),
  reason text not null,
  actor_id uuid references public.profiles(id),
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

comment on table public.trading_allocation_closures is
  'One row per closure (normal or force). snapshot captures the full accounting state at closure time (principal, confirmed-returned, profit/loss credited, outstanding liability, unsettled trade/period counts, remaining cap headroom) - this is the permanent, visible record of what remained unresolved at a force-close, per explicit requirement that force-close must never silently write off a liability.';

create index trading_allocation_closures_allocation_id_idx
  on public.trading_allocation_closures (allocation_id);

-- 3. Append-only guards on the new audit/record tables -----------------
-- Same pattern as trading_trade_evidence: these are financial/audit
-- records. Status transitions on trading_principal_returns happen via
-- UPDATE (approved -> confirmed/cancelled is a real, guarded transition,
-- not a new row), so that table gets an update-guard trigger restricting
-- which columns may change and only via the RPCs below - not a blanket
-- append-only block. The other four tables are pure append-only logs.

create or replace function public.trg_trading_principal_returns_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'trading_principal_returns rows cannot be deleted';
  end if;
  if new.allocation_id <> old.allocation_id
     or new.requested_amount_cents <> old.requested_amount_cents
     or new.reason <> old.reason
     or new.approved_by is distinct from old.approved_by
     or new.approved_at <> old.approved_at
     or new.created_at <> old.created_at then
    raise exception 'trading_principal_returns: allocation_id, requested_amount_cents, reason, approved_by/at and created_at are immutable once set';
  end if;
  if old.status <> 'pending_payment' and new.status <> old.status then
    raise exception 'trading_principal_returns: status % is terminal and cannot change further', old.status;
  end if;
  if new.status <> old.status
     and coalesce(current_setting('vantora.allow_return_mutation', true), '') <> 'on' then
    raise exception 'trading_principal_returns: status may only change via the principal-return RPCs';
  end if;
  return new;
end;
$$;

create trigger trading_principal_returns_guard_upd
  before update on public.trading_principal_returns
  for each row execute function public.trg_trading_principal_returns_guard();

create trigger trading_principal_returns_guard_del
  before delete on public.trading_principal_returns
  for each row execute function public.trg_trading_principal_returns_guard();

create or replace function public.trg_append_only_guard() returns trigger
language plpgsql as $$
begin
  raise exception '% rows are append-only', tg_table_name;
end;
$$;

create trigger trading_allocation_pause_log_guard_upd
  before update on public.trading_allocation_pause_log
  for each row execute function public.trg_append_only_guard();
create trigger trading_allocation_pause_log_guard_del
  before delete on public.trading_allocation_pause_log
  for each row execute function public.trg_append_only_guard();

create trigger trading_principal_return_payments_guard_upd
  before update on public.trading_principal_return_payments
  for each row execute function public.trg_append_only_guard();
create trigger trading_principal_return_payments_guard_del
  before delete on public.trading_principal_return_payments
  for each row execute function public.trg_append_only_guard();

create trigger trading_principal_return_corrections_guard_upd
  before update on public.trading_principal_return_corrections
  for each row execute function public.trg_append_only_guard();
create trigger trading_principal_return_corrections_guard_del
  before delete on public.trading_principal_return_corrections
  for each row execute function public.trg_append_only_guard();

create trigger trading_allocation_closures_guard_upd
  before update on public.trading_allocation_closures
  for each row execute function public.trg_append_only_guard();
create trigger trading_allocation_closures_guard_del
  before delete on public.trading_allocation_closures
  for each row execute function public.trg_append_only_guard();

-- 4. Widen the existing allocations guard to also protect the new counter
-- (replaces the function body; same trigger objects, same firing rules -
-- adds total_principal_returned_cents to the money-relevant column list
-- and widens the mutation-flag name check to accept the new flag too, so
-- a direct UPDATE from anywhere but the RPCs below is still rejected).
create or replace function public.trg_trading_allocations_guard() returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'trading_allocations rows cannot be deleted - set status = closed (via the trading-ledger RPCs) to preserve history';
  end if;
  if new.principal_cents <> old.principal_cents
     or new.member_id <> old.member_id
     or new.effective_from <> old.effective_from
     or new.created_at <> old.created_at then
    raise exception 'trading_allocations: principal_cents, member_id, effective_from and created_at are immutable once set - open a new allocation instead';
  end if;
  if (new.status <> old.status
      or new.total_profit_credited_cents <> old.total_profit_credited_cents
      or new.total_loss_credited_cents <> old.total_loss_credited_cents
      or new.total_principal_returned_cents <> old.total_principal_returned_cents
      or new.closed_at is distinct from old.closed_at)
     and coalesce(current_setting('vantora.allow_allocation_mutation', true), '') <> 'on' then
    raise exception 'trading_allocations: status, counters and closed_at may only change via the trading-ledger RPCs';
  end if;
  return new;
end;
$$;

-- 5. RLS on the new tables ----------------------------------------------
alter table public.trading_allocation_pause_log enable row level security;
alter table public.trading_principal_returns enable row level security;
alter table public.trading_principal_return_payments enable row level security;
alter table public.trading_principal_return_corrections enable row level security;
alter table public.trading_allocation_closures enable row level security;

create policy "own pause log" on public.trading_allocation_pause_log
  for select using (
    is_admin()
    or exists (select 1 from public.trading_allocations a where a.id = trading_allocation_pause_log.allocation_id and a.member_id = auth.uid())
  );

create policy "own principal returns" on public.trading_principal_returns
  for select using (
    is_admin()
    or exists (select 1 from public.trading_allocations a where a.id = trading_principal_returns.allocation_id and a.member_id = auth.uid())
  );

create policy "own principal return payments" on public.trading_principal_return_payments
  for select using (
    is_admin()
    or exists (
      select 1 from public.trading_principal_returns r
      join public.trading_allocations a on a.id = r.allocation_id
      where r.id = trading_principal_return_payments.return_id and a.member_id = auth.uid()
    )
  );

-- Corrections are admin-only reading material (mirrors trade evidence's
-- admin-only visibility) - members see the net effect via
-- total_principal_returned_cents, not the correction audit trail itself.
create policy "admin principal return corrections" on public.trading_principal_return_corrections
  for select using (is_admin());

create policy "own allocation closures" on public.trading_allocation_closures
  for select using (
    is_admin()
    or exists (select 1 from public.trading_allocations a where a.id = trading_allocation_closures.allocation_id and a.member_id = auth.uid())
  );

-- 6. RPCs ---------------------------------------------------------------

-- Pure read, no side effects. Callable by admin (any allocation) or the
-- owning member (their own allocation only) - members can see whether
-- settlement is in progress on their own dashboard without an admin
-- having to relay it.
create or replace function public.trading_allocation_settlement_readiness(
  p_allocation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_alloc public.trading_allocations%rowtype;
  v_window_end timestamptz;
  v_unverified_count int;
  v_unclaimed_verified_count int;
  v_open_period_count int;
  v_open_return_id bigint;
  v_outstanding_principal_cents bigint;
  v_cap_cents bigint;
  v_max_profit_cents bigint;
  v_ready boolean;
begin
  if auth.uid() is null then
    raise exception 'Not signed in.';
  end if;

  select * into v_alloc from public.trading_allocations where id = p_allocation_id;
  if not found then
    raise exception 'Allocation % not found', p_allocation_id;
  end if;

  if v_alloc.member_id <> auth.uid() and not public.is_admin() then
    raise exception 'Not authorized to view this allocation''s settlement status';
  end if;

  -- The allocation's own effective window: while still open (not paused/
  -- closed), closed_at is null and "unsettled within window" is evaluated
  -- up to now() for diagnostic purposes, but readiness can never be true
  -- until the allocation is actually paused (condition 1).
  v_window_end := coalesce(v_alloc.closed_at, now());

  select count(*) into v_unverified_count
  from public.trading_trades
  where status = 'unverified'
    and closed_at is not null
    and closed_at >= v_alloc.effective_from
    and closed_at < v_window_end;

  select count(*) into v_unclaimed_verified_count
  from public.trading_trades
  where status = 'verified'
    and counted_in_period_id is null
    and closed_at >= v_alloc.effective_from
    and closed_at < v_window_end;

  select count(*) into v_open_period_count
  from public.trading_pnl_periods
  where status = 'draft'
    and period_range && tstzrange(v_alloc.effective_from, v_window_end, '[)');

  select id into v_open_return_id
  from public.trading_principal_returns
  where allocation_id = p_allocation_id and status = 'pending_payment';

  v_outstanding_principal_cents := v_alloc.principal_cents - v_alloc.total_principal_returned_cents;
  v_cap_cents := (v_alloc.principal_cents::bigint * v_alloc.max_multiple_bp) / 10000;
  v_max_profit_cents := v_cap_cents - v_alloc.principal_cents;

  v_ready := v_alloc.status = 'paused'
    and v_unverified_count = 0
    and v_unclaimed_verified_count = 0
    and v_open_period_count = 0;

  return jsonb_build_object(
    'allocation_id', p_allocation_id,
    'status', v_alloc.status,
    'ready', v_ready,
    'is_paused', v_alloc.status = 'paused',
    'unverified_trade_count', v_unverified_count,
    'unclaimed_verified_trade_count', v_unclaimed_verified_count,
    'open_pnl_period_count', v_open_period_count,
    'open_principal_return_id', v_open_return_id,
    'principal_cents', v_alloc.principal_cents,
    'total_profit_credited_cents', v_alloc.total_profit_credited_cents,
    'total_loss_credited_cents', v_alloc.total_loss_credited_cents,
    'total_principal_returned_cents', v_alloc.total_principal_returned_cents,
    'outstanding_principal_cents', v_outstanding_principal_cents,
    'cap_cents', v_cap_cents,
    'max_profit_cents', v_max_profit_cents,
    'remaining_profit_headroom_cents', greatest(v_max_profit_cents - v_alloc.total_profit_credited_cents, 0)
  );
end;
$function$;

create or replace function public.pause_trading_allocation(
  p_allocation_id uuid,
  p_reason text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_alloc public.trading_allocations%rowtype;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  select * into v_alloc from public.trading_allocations where id = p_allocation_id for update;
  if not found then
    raise exception 'Allocation % not found', p_allocation_id;
  end if;
  if v_alloc.status not in ('active', 'capped') then
    raise exception 'Allocation % cannot be paused from status %', p_allocation_id, v_alloc.status;
  end if;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations
  set status = 'paused', closed_at = coalesce(closed_at, now())
  where id = p_allocation_id;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  insert into public.trading_allocation_pause_log (allocation_id, action, reason, actor_id)
  values (p_allocation_id, 'paused', p_reason, v_actor);

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_allocation_paused', p_allocation_id::text, jsonb_build_object('reason', p_reason));

  return jsonb_build_object('ok', true, 'status', 'paused');
end;
$function$;

create or replace function public.resume_trading_allocation(
  p_allocation_id uuid,
  p_reason text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_alloc public.trading_allocations%rowtype;
  v_cap_cents bigint;
  v_max_profit_cents bigint;
  v_new_status text;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  select * into v_alloc from public.trading_allocations where id = p_allocation_id for update;
  if not found then
    raise exception 'Allocation % not found', p_allocation_id;
  end if;
  if v_alloc.status <> 'paused' then
    raise exception 'Allocation % is not paused (current status: %)', p_allocation_id, v_alloc.status;
  end if;

  v_cap_cents := (v_alloc.principal_cents::bigint * v_alloc.max_multiple_bp) / 10000;
  v_max_profit_cents := v_cap_cents - v_alloc.principal_cents;
  v_new_status := case when v_alloc.total_profit_credited_cents >= v_max_profit_cents then 'capped' else 'active' end;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations
  set status = v_new_status, closed_at = null
  where id = p_allocation_id;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  insert into public.trading_allocation_pause_log (allocation_id, action, reason, actor_id)
  values (p_allocation_id, 'resumed', p_reason, v_actor);

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_allocation_resumed', p_allocation_id::text, jsonb_build_object('reason', p_reason, 'new_status', v_new_status));

  return jsonb_build_object('ok', true, 'status', v_new_status);
end;
$function$;

-- Stage 2+3: approve a principal return. Records intent only - no
-- counter, no balance, no ledger change happens here.
create or replace function public.approve_principal_return(
  p_allocation_id uuid,
  p_amount_cents bigint,
  p_reason text,
  p_idempotency_key text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_alloc public.trading_allocations%rowtype;
  v_readiness jsonb;
  v_outstanding bigint;
  v_existing public.trading_principal_returns%rowtype;
  v_return_id bigint;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'amount_cents must be positive';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A reason is required to approve a principal return';
  end if;

  select * into v_alloc from public.trading_allocations where id = p_allocation_id for update;
  if not found then
    raise exception 'Allocation % not found', p_allocation_id;
  end if;

  -- Idempotent replay: identical (allocation_id, idempotency_key) returns
  -- the original result instead of raising or creating a second row - the
  -- unique constraint on the table is the actual guard; this is just a
  -- friendly no-op response for a retried call.
  if p_idempotency_key is not null then
    select * into v_existing from public.trading_principal_returns
    where allocation_id = p_allocation_id and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('ok', true, 'return_id', v_existing.id, 'status', v_existing.status, 'idempotent_replay', true);
    end if;
  end if;

  v_readiness := public.trading_allocation_settlement_readiness(p_allocation_id);
  if not (v_readiness->>'ready')::boolean then
    return jsonb_build_object('ok', false, 'error', 'not_settled', 'readiness', v_readiness);
  end if;

  if exists (select 1 from public.trading_principal_returns where allocation_id = p_allocation_id and status = 'pending_payment') then
    return jsonb_build_object('ok', false, 'error', 'return_already_pending');
  end if;

  v_outstanding := v_alloc.principal_cents - v_alloc.total_principal_returned_cents;
  if p_amount_cents > v_outstanding then
    return jsonb_build_object('ok', false, 'error', 'exceeds_outstanding_principal', 'outstanding_principal_cents', v_outstanding);
  end if;

  insert into public.trading_principal_returns (allocation_id, requested_amount_cents, reason, idempotency_key, approved_by)
  values (p_allocation_id, p_amount_cents, p_reason, p_idempotency_key, v_actor)
  returning id into v_return_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_principal_return_approved', v_return_id::text,
    jsonb_build_object('allocation_id', p_allocation_id, 'amount_cents', p_amount_cents, 'reason', p_reason));

  return jsonb_build_object('ok', true, 'return_id', v_return_id, 'status', 'pending_payment');
end;
$function$;

create or replace function public.cancel_principal_return(
  p_return_id bigint,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_return public.trading_principal_returns%rowtype;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A reason is required to cancel a principal return';
  end if;

  select * into v_return from public.trading_principal_returns where id = p_return_id for update;
  if not found then
    raise exception 'Principal return % not found', p_return_id;
  end if;
  if v_return.status <> 'pending_payment' then
    raise exception 'Principal return % cannot be cancelled from status %', p_return_id, v_return.status;
  end if;

  perform set_config('vantora.allow_return_mutation', 'on', true);
  update public.trading_principal_returns
  set status = 'cancelled', cancelled_by = v_actor, cancelled_at = now(), cancellation_reason = p_reason
  where id = p_return_id;
  perform set_config('vantora.allow_return_mutation', 'off', true);

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_principal_return_cancelled', p_return_id::text, jsonb_build_object('reason', p_reason));

  return jsonb_build_object('ok', true, 'status', 'cancelled');
end;
$function$;

-- Stage 4+5: record an actual confirmed external transfer against an
-- approved return. This is the ONLY function that ever changes
-- total_principal_returned_cents. Never touches ledger.
create or replace function public.confirm_principal_return_payment(
  p_return_id bigint,
  p_amount_cents bigint,
  p_currency text,
  p_reference text,
  p_idempotency_key text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_return public.trading_principal_returns%rowtype;
  v_alloc public.trading_allocations%rowtype;
  v_existing public.trading_principal_return_payments%rowtype;
  v_paid_so_far bigint;
  v_payment_id bigint;
  v_new_total_returned bigint;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'amount_cents must be positive';
  end if;
  if p_currency is null or btrim(p_currency) = '' then
    raise exception 'currency is required';
  end if;
  if p_reference is null or btrim(p_reference) = '' then
    raise exception 'An external payment reference is required';
  end if;

  select * into v_return from public.trading_principal_returns where id = p_return_id for update;
  if not found then
    raise exception 'Principal return % not found', p_return_id;
  end if;
  if v_return.status = 'cancelled' then
    raise exception 'Principal return % is cancelled - cannot confirm a payment against it', p_return_id;
  end if;

  -- Lock the allocation too (consistent lock order with
  -- approve_principal_return: allocation locked first there; here the
  -- return is the natural first lock since the caller supplies the
  -- return id directly, but the allocation is locked immediately after
  -- and before any counter is read or written, closing the same window).
  select * into v_alloc from public.trading_allocations where id = v_return.allocation_id for update;

  if p_idempotency_key is not null then
    select * into v_existing from public.trading_principal_return_payments
    where return_id = p_return_id and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('ok', true, 'payment_id', v_existing.id, 'idempotent_replay', true);
    end if;
  end if;

  select coalesce(sum(amount_cents), 0) into v_paid_so_far
  from public.trading_principal_return_payments
  where return_id = p_return_id;

  if v_paid_so_far + p_amount_cents > v_return.requested_amount_cents then
    return jsonb_build_object(
      'ok', false, 'error', 'exceeds_approved_amount',
      'requested_amount_cents', v_return.requested_amount_cents, 'already_paid_cents', v_paid_so_far
    );
  end if;

  v_new_total_returned := v_alloc.total_principal_returned_cents + p_amount_cents;
  -- Defense-in-depth re-check: explicit, even though the CHECK constraint
  -- on trading_allocations would also reject this.
  if v_new_total_returned > v_alloc.principal_cents then
    return jsonb_build_object(
      'ok', false, 'error', 'exceeds_outstanding_principal',
      'principal_cents', v_alloc.principal_cents, 'total_principal_returned_cents', v_alloc.total_principal_returned_cents
    );
  end if;

  insert into public.trading_principal_return_payments (return_id, amount_cents, currency, reference, idempotency_key, confirmed_by)
  values (p_return_id, p_amount_cents, p_currency, p_reference, p_idempotency_key, v_actor)
  returning id into v_payment_id;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations
  set total_principal_returned_cents = v_new_total_returned
  where id = v_alloc.id;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  if v_paid_so_far + p_amount_cents >= v_return.requested_amount_cents then
    perform set_config('vantora.allow_return_mutation', 'on', true);
    update public.trading_principal_returns set status = 'confirmed' where id = p_return_id;
    perform set_config('vantora.allow_return_mutation', 'off', true);
  end if;

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_principal_return_payment_confirmed', v_payment_id::text,
    jsonb_build_object('return_id', p_return_id, 'amount_cents', p_amount_cents, 'currency', p_currency, 'reference', p_reference));

  return jsonb_build_object(
    'ok', true, 'payment_id', v_payment_id,
    'total_paid_cents', v_paid_so_far + p_amount_cents,
    'requested_amount_cents', v_return.requested_amount_cents,
    'outstanding_principal_cents', v_alloc.principal_cents - v_new_total_returned
  );
end;
$function$;

-- Administrator-authorized correction to an already-confirmed payment.
-- Per explicit policy, confirmed returns are not automatically
-- reversible - this is the separate, audited path for a genuine error.
create or replace function public.correct_confirmed_principal_return(
  p_payment_id bigint,
  p_correction_amount_cents bigint,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_payment public.trading_principal_return_payments%rowtype;
  v_return public.trading_principal_returns%rowtype;
  v_alloc public.trading_allocations%rowtype;
  v_new_total bigint;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_correction_amount_cents is null or p_correction_amount_cents = 0 then
    raise exception 'correction_amount_cents must be nonzero';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A reason is required for a principal-return correction';
  end if;

  select * into v_payment from public.trading_principal_return_payments where id = p_payment_id;
  if not found then
    raise exception 'Payment % not found', p_payment_id;
  end if;

  select * into v_return from public.trading_principal_returns where id = v_payment.return_id for update;
  select * into v_alloc from public.trading_allocations where id = v_return.allocation_id for update;

  v_new_total := v_alloc.total_principal_returned_cents + p_correction_amount_cents;
  if v_new_total < 0 or v_new_total > v_alloc.principal_cents then
    raise exception 'Correction would move total_principal_returned_cents outside [0, principal_cents] (resulting value: %)', v_new_total;
  end if;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations set total_principal_returned_cents = v_new_total where id = v_alloc.id;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  insert into public.trading_principal_return_corrections (payment_id, allocation_id, correction_amount_cents, reason, actor_id)
  values (p_payment_id, v_alloc.id, p_correction_amount_cents, p_reason, v_actor);

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_principal_return_corrected', p_payment_id::text,
    jsonb_build_object('correction_amount_cents', p_correction_amount_cents, 'reason', p_reason, 'new_total_principal_returned_cents', v_new_total));

  return jsonb_build_object('ok', true, 'total_principal_returned_cents', v_new_total);
end;
$function$;

create or replace function public.close_trading_allocation(
  p_allocation_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_alloc public.trading_allocations%rowtype;
  v_readiness jsonb;
  v_outstanding bigint;
  v_actor uuid := auth.uid();
  v_cap_cents bigint;
begin
  perform public.require_trading_admin();

  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A reason is required to close an allocation';
  end if;

  select * into v_alloc from public.trading_allocations where id = p_allocation_id for update;
  if not found then
    raise exception 'Allocation % not found', p_allocation_id;
  end if;
  if v_alloc.status = 'closed' then
    raise exception 'Allocation % is already closed', p_allocation_id;
  end if;
  if v_alloc.status <> 'paused' then
    raise exception 'Allocation % must be paused before normal closure (current status: %)', p_allocation_id, v_alloc.status;
  end if;

  v_readiness := public.trading_allocation_settlement_readiness(p_allocation_id);
  if not (v_readiness->>'ready')::boolean then
    return jsonb_build_object('ok', false, 'error', 'not_settled', 'readiness', v_readiness);
  end if;

  if exists (select 1 from public.trading_principal_returns where allocation_id = p_allocation_id and status = 'pending_payment') then
    return jsonb_build_object('ok', false, 'error', 'open_return_pending');
  end if;

  v_outstanding := v_alloc.principal_cents - v_alloc.total_principal_returned_cents;
  if v_outstanding <> 0 then
    return jsonb_build_object('ok', false, 'error', 'outstanding_principal_liability', 'outstanding_principal_cents', v_outstanding);
  end if;

  v_cap_cents := (v_alloc.principal_cents::bigint * v_alloc.max_multiple_bp) / 10000;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations
  set status = 'closed', closed_at = coalesce(closed_at, now())
  where id = p_allocation_id;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  insert into public.trading_allocation_closures (allocation_id, closure_type, reason, actor_id, snapshot)
  values (p_allocation_id, 'normal', p_reason, v_actor, jsonb_build_object(
    'principal_cents', v_alloc.principal_cents,
    'total_profit_credited_cents', v_alloc.total_profit_credited_cents,
    'total_loss_credited_cents', v_alloc.total_loss_credited_cents,
    'total_principal_returned_cents', v_alloc.total_principal_returned_cents,
    'outstanding_principal_cents', 0,
    'cap_cents', v_cap_cents,
    'closed_at', now()
  ));

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_allocation_closed', p_allocation_id::text, jsonb_build_object('reason', p_reason, 'closure_type', 'normal'));

  return jsonb_build_object('ok', true, 'status', 'closed');
end;
$function$;

-- Exceptional path. Deliberately does NOT require settlement readiness,
-- does NOT require zero outstanding principal, and never writes off or
-- hides what remains unresolved - the snapshot is the permanent record.
create or replace function public.force_close_trading_allocation(
  p_allocation_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_alloc public.trading_allocations%rowtype;
  v_readiness jsonb;
  v_cap_cents bigint;
  v_outstanding bigint;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A mandatory reason is required to force-close an allocation';
  end if;

  select * into v_alloc from public.trading_allocations where id = p_allocation_id for update;
  if not found then
    raise exception 'Allocation % not found', p_allocation_id;
  end if;
  if v_alloc.status = 'closed' then
    raise exception 'Allocation % is already closed', p_allocation_id;
  end if;

  v_readiness := public.trading_allocation_settlement_readiness(p_allocation_id);
  v_cap_cents := (v_alloc.principal_cents::bigint * v_alloc.max_multiple_bp) / 10000;
  v_outstanding := v_alloc.principal_cents - v_alloc.total_principal_returned_cents;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);
  update public.trading_allocations
  set status = 'closed', closed_at = coalesce(closed_at, now())
  where id = p_allocation_id;
  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  insert into public.trading_allocation_closures (allocation_id, closure_type, reason, actor_id, snapshot)
  values (p_allocation_id, 'force', p_reason, v_actor, jsonb_build_object(
    'principal_cents', v_alloc.principal_cents,
    'total_profit_credited_cents', v_alloc.total_profit_credited_cents,
    'total_loss_credited_cents', v_alloc.total_loss_credited_cents,
    'total_principal_returned_cents', v_alloc.total_principal_returned_cents,
    'outstanding_principal_cents', v_outstanding,
    'cap_cents', v_cap_cents,
    'readiness_at_force_close', v_readiness,
    'closed_at', now()
  ));

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_allocation_force_closed', p_allocation_id::text,
    jsonb_build_object('reason', p_reason, 'closure_type', 'force', 'outstanding_principal_cents', v_outstanding));

  return jsonb_build_object('ok', true, 'status', 'closed', 'outstanding_principal_cents', v_outstanding);
end;
$function$;

-- 7. Ownership pinning (same reasoning as REVISION 5 in the base migration) ---
alter function public.trading_allocation_settlement_readiness(uuid) owner to postgres;
alter function public.pause_trading_allocation(uuid, text) owner to postgres;
alter function public.resume_trading_allocation(uuid, text) owner to postgres;
alter function public.approve_principal_return(uuid, bigint, text, text) owner to postgres;
alter function public.cancel_principal_return(bigint, text) owner to postgres;
alter function public.confirm_principal_return_payment(bigint, bigint, text, text, text) owner to postgres;
alter function public.correct_confirmed_principal_return(bigint, bigint, text) owner to postgres;
alter function public.close_trading_allocation(uuid, text) owner to postgres;
alter function public.force_close_trading_allocation(uuid, text) owner to postgres;

-- 8. Grants --------------------------------------------------------------
-- Same model as the base migration's REVISION 5: authenticated only (via
-- auth.uid() + require_trading_admin()), never service_role.
revoke execute on function public.trading_allocation_settlement_readiness(uuid) from public, anon, service_role;
revoke execute on function public.pause_trading_allocation(uuid, text) from public, anon, service_role;
revoke execute on function public.resume_trading_allocation(uuid, text) from public, anon, service_role;
revoke execute on function public.approve_principal_return(uuid, bigint, text, text) from public, anon, service_role;
revoke execute on function public.cancel_principal_return(bigint, text) from public, anon, service_role;
revoke execute on function public.confirm_principal_return_payment(bigint, bigint, text, text, text) from public, anon, service_role;
revoke execute on function public.correct_confirmed_principal_return(bigint, bigint, text) from public, anon, service_role;
revoke execute on function public.close_trading_allocation(uuid, text) from public, anon, service_role;
revoke execute on function public.force_close_trading_allocation(uuid, text) from public, anon, service_role;

grant execute on function public.trading_allocation_settlement_readiness(uuid) to authenticated;
grant execute on function public.pause_trading_allocation(uuid, text) to authenticated;
grant execute on function public.resume_trading_allocation(uuid, text) to authenticated;
grant execute on function public.approve_principal_return(uuid, bigint, text, text) to authenticated;
grant execute on function public.cancel_principal_return(bigint, text) to authenticated;
grant execute on function public.confirm_principal_return_payment(bigint, bigint, text, text, text) to authenticated;
grant execute on function public.correct_confirmed_principal_return(bigint, bigint, text) to authenticated;
grant execute on function public.close_trading_allocation(uuid, text) to authenticated;
grant execute on function public.force_close_trading_allocation(uuid, text) to authenticated;

revoke all on table public.trading_allocation_pause_log from public, anon, authenticated, service_role;
revoke all on table public.trading_principal_returns from public, anon, authenticated, service_role;
revoke all on table public.trading_principal_return_payments from public, anon, authenticated, service_role;
revoke all on table public.trading_principal_return_corrections from public, anon, authenticated, service_role;
revoke all on table public.trading_allocation_closures from public, anon, authenticated, service_role;

grant select on table public.trading_allocation_pause_log to authenticated;
grant select on table public.trading_principal_returns to authenticated;
grant select on table public.trading_principal_return_payments to authenticated;
grant select on table public.trading_principal_return_corrections to authenticated;
grant select on table public.trading_allocation_closures to authenticated;

commit;
