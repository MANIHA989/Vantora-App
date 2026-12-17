-- Trading Ledger (development-stage, additive migration) - REVISION 2
-- ---------------------------------------------------------------
-- Supersedes the first draft of this migration (never applied anywhere).
-- This revision addresses a formal review that found the v1 design
-- insufficient on six points. Each is called out below with the fix.
--
-- V1 ISSUE -> V2 FIX
-- -------------------------------------------------------------------
-- 1. RPC grants alone were the whole authorization model.
--    -> Every mutating function now also calls require_trading_admin(),
--       which independently checks profiles.role = 'admin' for the
--       actor id the caller passes in. EXECUTE is also now explicitly
--       REVOKEd from PUBLIC/anon/authenticated before being GRANTed to
--       service_role, instead of relying on the implicit no-grant
--       default. Defense in depth: even if the grant model were ever
--       misconfigured, or the admin client were called with the wrong
--       actor id by a bug in application code, the role check still
--       blocks a non-admin actor. The actor id itself MUST be read
--       server-side from the authenticated session (see the written
--       explanation sent alongside this file) - that half of the
--       contract cannot be enforced in SQL.
--
-- 2. The 2.5x cap was computed against a single net credited_total_cents
--    that losses could decrease, which would let a loss "buy back" cap
--    headroom and let a member be paid out more than 2.5x their
--    lifetime profit after a loss/profit cycle.
--    -> credited_total_cents is replaced by two monotonic counters:
--       total_profit_credited_cents (only ever increases; what the cap
--       is checked against) and total_loss_credited_cents (only ever
--       increases, tracks magnitude of losses credited, for reporting).
--       A loss is still posted to the member's ledger balance in full
--       (never clamped), but it never reduces total_profit_credited_cents,
--       so the cap cannot be "reset" by a loss.
--
-- 3. Allocations had no eligibility window, so a brand-new allocation
--    could be pro-rated into a period whose underlying trades closed
--    before the allocation existed, and principal was mutable with no
--    guard, which would silently reweight past periods.
--    -> Added effective_from / closed_at. The crediting function only
--       includes an allocation in a period's pro-rata split when
--       effective_from <= period.period_start AND (closed_at IS NULL OR
--       closed_at >= period.period_end) - i.e. the allocation must have
--       existed for the allocation's ENTIRE period window. principal_cents,
--       member_id, effective_from and created_at are now immutable
--       (enforced by trigger) - adding capital means opening a new
--       allocation row with its own effective_from, never editing an
--       existing one.
--
-- 4. Periods could overlap, a trade's closed_at falling in two periods'
--    ranges could be double-counted, posted periods could be edited or
--    deleted, and there was no reversal procedure.
--    -> trading_pnl_periods.period_range is a generated, GiST-indexed
--       range column with an EXCLUDE constraint (partial: only applies
--       to non-reversed periods) that makes a DB-level overlap
--       physically impossible to insert. Trades are also explicitly
--       claimed (trading_trades.counted_in_period_id) by the posting
--       function BEFORE summing, and only unclaimed trades are eligible
--       - a second, independent guarantee against double-counting even
--       if ranges were somehow misconfigured. Triggers make a posted
--       period immutable except for the one legal transition to
--       'reversed'. reverse_trading_pnl_period() is the only sanctioned
--       correction path: it inserts offsetting ledger rows (type
--       'reversal', an already-existing allowed ledger type), rolls
--       back the affected allocations' counters, frees the period's
--       trades so a corrected replacement period can re-claim them, and
--       marks the period 'reversed'.
--
-- 5. verify_trading_trade() both recorded evidence and flipped status in
--    one call, calling that "verified" implied more rigor than a single
--    admin's manual entry actually provides, and nothing stopped
--    editing/rejecting a trade already counted in a posted period.
--    -> submit_trade_evidence() and verify_trading_trade() are now two
--       separate calls: verification requires at least one evidence row
--       to already exist, plus validates closed_at is set, chronological
--       (closed_at > opened_at), and not in the future. "Verified" means
--       "an admin reviewed submitted evidence and attests it" - it is
--       NOT described anywhere as independent exchange confirmation
--       unless the evidence source is 'exchange_api' from an actual
--       automated reconciliation job (which does not exist yet; see the
--       written explanation). A trigger blocks editing the money-relevant
--       fields of, or deleting, any trade once counted_in_period_id is
--       set; reject_trading_trade() refuses outright once a trade is
--       counted - the only way to undo it is reversing the period.
--
-- 6. The existing ledger.type/amount_cents constraints were referenced
--    from memory rather than re-confirmed in this revision.
--    -> Re-inspected directly before writing this file:
--         ledger.type  CHECK (type = ANY (ARRAY['commission','rank_reward',
--           'pool_share','withdrawal','reversal','adjustment']))
--         ledger.amount_cents  CHECK (amount_cents <> 0)
--       'reversal' already exists as an allowed type - reversals in this
--       migration use it as-is, no further widening needed. amount_cents
--       <> 0 is already satisfied by this migration's existing guard
--       (ledger inserts are skipped whenever credited_amount_cents = 0).
--       Only 'trading_pnl' is newly added to the allowed list, for the
--       original (non-reversal) credits. Negative values are fully
--       supported by the existing schema with no change - a loss simply
--       inserts a negative amount_cents row, which my_balance() already
--       sums correctly (it does select sum(amount_cents) ... with no
--       sign-stripping), so a loss directly reduces available_cents,
--       i.e. withdrawal balance, exactly as a profit increases it.
--
-- Still explicitly OUT OF SCOPE (deferred, not forgotten):
--   - Principal-return / allocation-closing payout flow. When added, it
--     must check remaining cap headroom (cap - total_profit_credited_cents)
--     the same way profit credits do, so lifetime payout (profit +
--     eventual principal return) still never exceeds 2.5x principal.
--   - Automated exchange-API reconciliation (evidence rows support a
--     'exchange_api' source already; nothing calls a real API yet).
--   - Any UI/pages - this is schema + RPCs only.
--
-- REVISION 3 - fixes to a second review pass, unresolved items only:
--   (a) The 2.5x cap now bounds TOTAL lifetime payout (principal +
--       profit), not profit alone: headroom for profit credits is
--       cap_cents - principal_cents, since the principal itself will
--       also eventually be returned and counts against the same cap.
--   (b) trading_pnl_periods_guard now requires a transaction-local
--       guard flag (set only inside reverse_trading_pnl_period) before
--       it will allow a posted->reversed status transition, and
--       restricts which columns may change in that transition. A bare
--       `update ... set status = 'reversed'` outside the RPC now fails.
--   (c) trading_allocations gained a DELETE-blocking trigger (there was
--       none - only UPDATE was guarded) and its UPDATE guard now also
--       blocks status/total_profit_credited_cents/
--       total_loss_credited_cents/closed_at unless a transaction-local
--       guard flag is set (set only inside post_trading_pnl_period /
--       reverse_trading_pnl_period). trading_trade_evidence is now
--       fully append-only (no update, no delete, by anyone).
--   (d) post_trading_pnl_period now splits every period's P&L using a
--       deterministic largest-remainder method instead of truncating
--       integer division, so sum(requested_amount_cents) always equals
--       the period's total exactly, for profits and losses alike.
--   (e) Eligibility is now checked and row-locked BEFORE any trade is
--       claimed. A period with zero eligible allocations now raises an
--       exception and claims no trades, instead of silently posting
--       with nothing to credit.
--   (f) trading_allocation_credits.requested_amount_cents /
--       credited_amount_cents widened from integer to bigint for
--       overflow headroom; cap arithmetic already cast to bigint before
--       multiplying.
--   Still true from v2: true two-connection concurrency testing cannot
--   run from a single SQL script; see the written explanation for what
--   is proven by inspection vs. by an actual two-connection test.

begin;

-- 1. Widen the ledger type check constraint (additive: existing rows
--    and existing allowed values are untouched, we only add one more).
--    Re-confirmed immediately before writing this migration:
--      CREATE CONSTRAINT ledger_type_check CHECK (type = ANY (ARRAY[
--        'commission'::text, 'rank_reward'::text, 'pool_share'::text,
--        'withdrawal'::text, 'reversal'::text, 'adjustment'::text]))
alter table public.ledger
  drop constraint ledger_type_check;

alter table public.ledger
  add constraint ledger_type_check
  check (type = any (array[
    'commission', 'rank_reward', 'pool_share', 'withdrawal', 'reversal',
    'adjustment', 'trading_pnl'
  ]));

-- 2. Tables -------------------------------------------------------

create table public.trading_allocations (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles(id),
  principal_cents integer not null check (principal_cents > 0),
  -- 25000 bp = 2.5x. The cap is checked against total_profit_credited_cents
  -- only (see below) - never against a net figure a loss could reduce.
  max_multiple_bp integer not null default 25000 check (max_multiple_bp > 0),
  -- The allocation only participates in a period's pro-rata split once
  -- effective_from <= period_start - this is what stops a newly created
  -- allocation from sharing in profit generated before it existed.
  effective_from timestamptz not null default now(),
  closed_at timestamptz,
  -- Monotonic, split counters (see the revision note above). Neither is
  -- ever decreased except by reverse_trading_pnl_period() undoing a
  -- specific earlier credit.
  total_profit_credited_cents bigint not null default 0 check (total_profit_credited_cents >= 0),
  total_loss_credited_cents bigint not null default 0 check (total_loss_credited_cents >= 0),
  status text not null default 'active'
    check (status = any (array['active', 'capped', 'closed'])),
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (closed_at is null or closed_at >= effective_from)
);

comment on table public.trading_allocations is
  'A member''s recorded trading-pool principal. principal_cents is set by an admin when a real deposit is confirmed off-platform (not via NOWPayments checkout). principal_cents, member_id, effective_from and created_at are immutable once inserted (enforced by trigger) - adding capital means a new allocation row, never editing an existing one, so past periods'' pro-rata weights can never be retroactively changed. total_profit_credited_cents is the lifetime sum of positive trading_pnl credits and is what the 2.5x cap (principal_cents * max_multiple_bp / 10000) is checked against; total_loss_credited_cents is the lifetime sum of loss magnitudes, tracked separately and never reduces the cap-relevant figure.';

create table public.trading_pnl_periods (
  id uuid primary key default gen_random_uuid(),
  period_start timestamptz not null,
  period_end timestamptz not null,
  status text not null default 'draft' check (status = any (array['draft', 'posted', 'reversed'])),
  posted_by uuid references public.profiles(id),
  posted_at timestamptz,
  reversed_by uuid references public.profiles(id),
  reversed_at timestamptz,
  reversed_reason text,
  created_at timestamptz not null default now(),
  check (period_end > period_start),
  period_range tstzrange generated always as (tstzrange(period_start, period_end, '[)')) stored
);

comment on table public.trading_pnl_periods is
  'A crediting window. Non-overlapping by construction (see the EXCLUDE constraint below, which deliberately ignores reversed periods so a corrected replacement period can reuse the same range). A posted period is immutable except for the single transition to reversed, enforced by trigger; the only sanctioned way to fix a posted period''s mistake is reverse_trading_pnl_period() followed by opening and posting a corrected replacement period.';

-- Non-overlap is enforced by the database itself, not by application
-- logic: two DRAFT or POSTED periods can never have overlapping ranges.
-- Reversed periods are excluded from this check (via the WHERE clause)
-- specifically so a corrected period can be opened over the same range
-- once the mistaken one has been reversed.
alter table public.trading_pnl_periods
  add constraint trading_pnl_periods_no_overlap
  exclude using gist (period_range with &&)
  where (status <> 'reversed');

create table public.trading_trades (
  id uuid primary key default gen_random_uuid(),
  symbol text not null,
  side text not null check (side = any (array['long', 'short'])),
  opened_at timestamptz not null,
  closed_at timestamptz,
  -- Signed. Negative = realized loss. Never derived/guessed - always
  -- entered from an actual closed position.
  realized_pnl_cents integer not null,
  status text not null default 'unverified'
    check (status = any (array['unverified', 'verified', 'rejected'])),
  -- Set exactly once, by post_trading_pnl_period(), the moment this
  -- trade's realized_pnl_cents is actually summed into a period. A trade
  -- with counted_in_period_id IS NULL has never contributed to a credit;
  -- one with it set can never contribute again (see the posting
  -- function's "claim" step) and can no longer be edited or rejected
  -- (see the trigger below) except by reversing that period first.
  counted_in_period_id uuid references public.trading_pnl_periods(id),
  recorded_by uuid references public.profiles(id),
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  check (status <> 'verified' or verified_by is not null),
  check (closed_at is null or closed_at > opened_at)
);

comment on table public.trading_trades is
  'Pool-level record of an actual closed trade. status=verified means an admin reviewed submitted evidence (trading_trade_evidence) and attests it - it is NOT a claim of independent, automated exchange confirmation unless the evidence source is exchange_api from a real reconciliation job (none exists yet). Only verified trades, and only once per trade (counted_in_period_id), are ever read by post_trading_pnl_period().';

create table public.trading_trade_evidence (
  id uuid primary key default gen_random_uuid(),
  trade_id uuid not null references public.trading_trades(id) on delete restrict,
  source text not null check (source = any (array['manual', 'exchange_api', 'csv_import'])),
  reference text not null,
  submitted_by uuid references public.profiles(id),
  submitted_at timestamptz not null default now()
);

comment on table public.trading_trade_evidence is
  'What a trade''s verification is based on. source=manual means an admin typed in a reference (an exchange trade ID, a statement line) - it is admin-asserted, not independently verified. Only source=exchange_api, written by an actual automated reconciliation job, would represent independent confirmation; nothing in this migration implements that job. One trade may accumulate several evidence rows over time. Submitting evidence (submit_trade_evidence) is a distinct, separate action from the verification decision itself (verify_trading_trade).';

create table public.trading_allocation_credits (
  id bigint generated always as identity primary key,
  allocation_id uuid not null references public.trading_allocations(id),
  period_id uuid not null references public.trading_pnl_periods(id),
  -- What the pro-rata share of this period's verified P&L would be,
  -- before any cap clamp is applied. Immutable once written.
  requested_amount_cents bigint not null,
  -- What was actually credited, after clamping to the 2.5x cap. A
  -- negative value (a loss share) is never clamped. Immutable once
  -- written.
  credited_amount_cents bigint not null,
  ledger_id bigint references public.ledger(id),
  -- Set by reverse_trading_pnl_period() if/when this credit is undone.
  reversal_ledger_id bigint references public.ledger(id),
  created_at timestamptz not null default now(),
  unique (allocation_id, period_id)
);

comment on table public.trading_allocation_credits is
  'One row per (allocation, period). The UNIQUE constraint is the duplicate-credit guard: post_trading_pnl_period() relies on an INSERT that either succeeds once or is skipped, never on an application-level "already ran" flag alone. requested_amount_cents and credited_amount_cents are immutable once written (enforced by trigger); only ledger_id and reversal_ledger_id may ever be backfilled afterward, and only once each.';

-- 3. Indexes -------------------------------------------------------

create index trading_allocations_member_id_idx on public.trading_allocations (member_id);
create index trading_trades_status_idx on public.trading_trades (status);
create index trading_trades_closed_at_idx on public.trading_trades (closed_at);
create index trading_trades_counted_in_period_id_idx on public.trading_trades (counted_in_period_id);
create index trading_trade_evidence_trade_id_idx on public.trading_trade_evidence (trade_id);
create index trading_allocation_credits_allocation_id_idx on public.trading_allocation_credits (allocation_id);
create index trading_allocation_credits_period_id_idx on public.trading_allocation_credits (period_id);

-- 4. Immutability / integrity triggers -----------------------------

create or replace function public.trg_trading_allocations_guard() returns trigger
language plpgsql as $$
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
  -- status and the two credited-amount counters are money-relevant
  -- history: they may only move via the posting/reversal RPCs, which set
  -- this transaction-local flag for the duration of their own updates.
  -- A direct UPDATE from anywhere else (an ad-hoc admin query, a bug in
  -- new code) is rejected even though service_role bypasses RLS.
  if (new.status <> old.status
      or new.total_profit_credited_cents <> old.total_profit_credited_cents
      or new.total_loss_credited_cents <> old.total_loss_credited_cents
      or new.closed_at is distinct from old.closed_at)
     and coalesce(current_setting('vantora.allow_allocation_mutation', true), '') <> 'on' then
    raise exception 'trading_allocations: status, counters and closed_at may only change via the trading-ledger posting/reversal RPCs';
  end if;
  return new;
end;
$$;

create trigger trading_allocations_guard_upd
  before update on public.trading_allocations
  for each row execute function public.trg_trading_allocations_guard();

create trigger trading_allocations_guard_del
  before delete on public.trading_allocations
  for each row execute function public.trg_trading_allocations_guard();

create or replace function public.trg_trading_trades_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'trading_trades rows cannot be deleted - use reject_trading_trade(), or reverse the period if it was already counted';
  end if;
  if old.counted_in_period_id is not null and (
       new.realized_pnl_cents <> old.realized_pnl_cents
    or new.closed_at is distinct from old.closed_at
    or new.opened_at <> old.opened_at
    or new.symbol <> old.symbol
    or new.side <> old.side
  ) then
    raise exception 'trade % already contributed to period % - reverse that period before changing it', old.id, old.counted_in_period_id;
  end if;
  return new;
end;
$$;

create trigger trading_trades_guard_upd
  before update on public.trading_trades
  for each row execute function public.trg_trading_trades_guard();

create trigger trading_trades_guard_del
  before delete on public.trading_trades
  for each row execute function public.trg_trading_trades_guard();

create or replace function public.trg_trading_pnl_periods_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('posted', 'reversed') then
      raise exception 'posted/reversed periods cannot be deleted';
    end if;
    return old;
  end if;
  if old.status = 'reversed' then
    raise exception 'reversed period % cannot be modified further', old.id;
  end if;
  if old.status = 'posted' and new.status <> 'reversed' then
    raise exception 'posted period % is immutable except via reverse_trading_pnl_period()', old.id;
  end if;
  if old.status = 'posted' and new.status = 'reversed' then
    -- reverse_trading_pnl_period() is the only caller that sets this
    -- transaction-local flag. A bare `update ... set status =
    -- 'reversed'` run from anywhere else - including by an admin with
    -- direct table access - is rejected: it would flip the status
    -- without inserting the offsetting ledger rows or rolling back the
    -- allocation counters that the RPC performs atomically alongside it.
    if coalesce(current_setting('vantora.allow_period_reversal', true), '') <> 'on' then
      raise exception 'period % may only be reversed via reverse_trading_pnl_period(), not a direct status update', old.id;
    end if;
    if new.period_start <> old.period_start
       or new.period_end <> old.period_end
       or new.posted_by is distinct from old.posted_by
       or new.posted_at is distinct from old.posted_at
       or new.created_at <> old.created_at then
      raise exception 'period %: only status/reversed_by/reversed_at/reversed_reason may change when reversing', old.id;
    end if;
  end if;
  return new;
end;
$$;

create trigger trading_pnl_periods_guard_upd
  before update on public.trading_pnl_periods
  for each row execute function public.trg_trading_pnl_periods_guard();

create trigger trading_pnl_periods_guard_del
  before delete on public.trading_pnl_periods
  for each row execute function public.trg_trading_pnl_periods_guard();

create or replace function public.trg_trading_allocation_credits_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'trading_allocation_credits rows cannot be deleted';
  end if;
  if new.requested_amount_cents <> old.requested_amount_cents
     or new.credited_amount_cents <> old.credited_amount_cents
     or new.allocation_id <> old.allocation_id
     or new.period_id <> old.period_id then
    raise exception 'trading_allocation_credits: requested/credited amounts are immutable once posted';
  end if;
  return new;
end;
$$;

create trigger trading_allocation_credits_guard_upd
  before update on public.trading_allocation_credits
  for each row execute function public.trg_trading_allocation_credits_guard();

create trigger trading_allocation_credits_guard_del
  before delete on public.trading_allocation_credits
  for each row execute function public.trg_trading_allocation_credits_guard();

-- trading_trade_evidence is append-only: there was previously no guard
-- at all on this table, so any writer able to reach it directly could
-- edit or delete a submitted reference after the fact. Correcting bad
-- evidence means submitting a new row via submit_trade_evidence(), never
-- touching an existing one.
create or replace function public.trg_trading_trade_evidence_guard() returns trigger
language plpgsql as $$
begin
  raise exception 'trading_trade_evidence rows are append-only - submit new evidence instead of editing or deleting an existing row';
end;
$$;

create trigger trading_trade_evidence_guard_upd
  before update on public.trading_trade_evidence
  for each row execute function public.trg_trading_trade_evidence_guard();

create trigger trading_trade_evidence_guard_del
  before delete on public.trading_trade_evidence
  for each row execute function public.trg_trading_trade_evidence_guard();

-- 5. RLS -------------------------------------------------------

alter table public.trading_allocations enable row level security;
alter table public.trading_trades enable row level security;
alter table public.trading_trade_evidence enable row level security;
alter table public.trading_pnl_periods enable row level security;
alter table public.trading_allocation_credits enable row level security;

-- Members can see their own allocation(s); admins see all. No member-
-- facing insert/update/delete policy exists on purpose: every write
-- goes through a SECURITY DEFINER function, reachable only via an
-- authenticated session (section 7, REVISION 5) - never service_role.
create policy "own trading allocations" on public.trading_allocations
  for select using (member_id = auth.uid() or is_admin());

-- Trades are pool-level, not per-member. Members can see the realized
-- trade history (including which ones are still unverified) so the
-- "not independently verified" status is visible to them, not hidden.
create policy "trades visible to members" on public.trading_trades
  for select using (auth.role() = 'authenticated' or is_admin());

-- Evidence references (exchange trade IDs, statement links) are
-- admin-only - members see the *status*, not the backing reference.
create policy "admin trade evidence" on public.trading_trade_evidence
  for select using (is_admin());

create policy "periods visible to members" on public.trading_pnl_periods
  for select using (auth.role() = 'authenticated' or is_admin());

create policy "own trading credits" on public.trading_allocation_credits
  for select using (
    is_admin()
    or exists (
      select 1 from public.trading_allocations a
      where a.id = trading_allocation_credits.allocation_id
        and a.member_id = auth.uid()
    )
  );

-- 6. RPCs -------------------------------------------------------
--
-- REVISION 5 - administrator identity. Every p_actor_id/p_created_by/
-- p_recorded_by/.../p_actor_id PARAMETER is removed from every function
-- below. Previously, require_trading_admin(p_actor_id) only checked
-- that the SUPPLIED uuid belonged to an admin - it could not verify
-- that the supplied uuid was the actual, authenticated caller, because
-- these RPCs were reachable via service_role, whose DB session carries
-- no per-request human identity at all (the service-role JWT's own
-- 'sub' is not a member/admin id). Any code holding the service-role
-- key could call any of these functions with ANY admin's uuid - a
-- parameter-tampering or session-handling bug in application code would
-- let it impersonate that admin with no way for the database to detect
-- it.
--
-- Fix: these RPCs no longer accept an actor parameter at all. They use
-- auth.uid() - which in this project resolves to
-- current_setting('request.jwt.claim.sub', true)::uuid, populated ONLY
-- from a cryptographically verified JWT that PostgREST itself checked.
-- A caller cannot set or forge this value; it does not exist unless the
-- request actually carried a valid, verified session for that specific
-- user. Grants move accordingly (section 7): EXECUTE goes to
-- `authenticated` only, not `service_role` - calling these now requires
-- the admin's own logged-in Supabase session (the session-bound
-- server/browser client), not the service-role admin client.
--
-- Old signatures are dropped first (RPCs before the shared helper they
-- call). This order isn't required by any catalog dependency - verified
-- directly against this project's my_balance(), whose only pg_depend
-- row is a namespace dependency on schema public, confirming a plpgsql
-- body's internal calls/reads are never recorded as dependencies, so
-- DROPping require_trading_admin(uuid) first would not have been
-- blocked and CASCADE would find nothing to remove either way. The
-- order below is kept purely so the file reads unambiguously and so no
-- window exists, even in a non-transactional apply, where an old RPC
-- could still be called after its helper is gone.
drop function if exists public.create_trading_allocation(uuid, integer, text, uuid, timestamptz);
drop function if exists public.record_trading_trade(text, text, timestamptz, timestamptz, integer, text, uuid);
drop function if exists public.submit_trade_evidence(uuid, text, text, uuid);
drop function if exists public.verify_trading_trade(uuid, uuid);
drop function if exists public.reject_trading_trade(uuid, uuid, text);
drop function if exists public.open_trading_pnl_period(timestamptz, timestamptz, uuid);
drop function if exists public.post_trading_pnl_period(uuid, uuid);
drop function if exists public.reverse_trading_pnl_period(uuid, uuid, text);
drop function if exists public.require_trading_admin(uuid);

create or replace function public.require_trading_admin() returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'Vantora: caller is not authorized for this trading-ledger action (admin role required)';
  end if;
end;
$function$;

create or replace function public.create_trading_allocation(
  p_member_id uuid,
  p_principal_cents integer,
  p_note text default null,
  p_effective_from timestamptz default now()
) returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_principal_cents <= 0 then
    raise exception 'principal_cents must be positive';
  end if;

  insert into public.trading_allocations (member_id, principal_cents, note, created_by, effective_from)
  values (p_member_id, p_principal_cents, p_note, v_actor, p_effective_from)
  returning id into v_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (
    v_actor, 'trading_allocation_created', v_id::text,
    jsonb_build_object('member_id', p_member_id, 'principal_cents', p_principal_cents, 'effective_from', p_effective_from)
  );

  return v_id;
end;
$function$;

create or replace function public.record_trading_trade(
  p_symbol text,
  p_side text,
  p_opened_at timestamptz,
  p_closed_at timestamptz,
  p_realized_pnl_cents integer,
  p_notes text default null
) returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if p_closed_at is not null and p_closed_at <= p_opened_at then
    raise exception 'closed_at must be after opened_at';
  end if;
  if p_closed_at is not null and p_closed_at > now() then
    raise exception 'closed_at cannot be in the future';
  end if;

  insert into public.trading_trades
    (symbol, side, opened_at, closed_at, realized_pnl_cents, notes, recorded_by)
  values
    (p_symbol, p_side, p_opened_at, p_closed_at, p_realized_pnl_cents, p_notes, v_actor)
  returning id into v_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (
    v_actor, 'trading_trade_recorded', v_id::text,
    jsonb_build_object('symbol', p_symbol, 'realized_pnl_cents', p_realized_pnl_cents)
  );

  return v_id;
end;
$function$;

-- Distinct from verify_trading_trade(): this only records what the
-- verification will be based on. It does not change the trade's status.
create or replace function public.submit_trade_evidence(
  p_trade_id uuid,
  p_source text,
  p_reference text
) returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  if not exists (select 1 from public.trading_trades where id = p_trade_id) then
    raise exception 'Trade % not found', p_trade_id;
  end if;

  insert into public.trading_trade_evidence (trade_id, source, reference, submitted_by)
  values (p_trade_id, p_source, p_reference, v_actor)
  returning id into v_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (
    v_actor, 'trading_trade_evidence_submitted', p_trade_id::text,
    jsonb_build_object('source', p_source, 'reference', p_reference)
  );

  return v_id;
end;
$function$;

-- The actual verification decision. Requires at least one evidence row
-- to already exist (via submit_trade_evidence), and validates the
-- trade's own timestamps, before flipping status. "Verified" here means
-- "an admin reviewed submitted evidence and attests it" - see the
-- comment on trading_trades for what it does NOT mean.
create or replace function public.verify_trading_trade(
  p_trade_id uuid
) returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_trade public.trading_trades%rowtype;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  select * into v_trade from public.trading_trades where id = p_trade_id for update;
  if not found then
    raise exception 'Trade % not found', p_trade_id;
  end if;
  if v_trade.status <> 'unverified' then
    raise exception 'Trade % is not awaiting verification (current status: %)', p_trade_id, v_trade.status;
  end if;
  if v_trade.closed_at is null then
    raise exception 'Trade % has no closed_at - an open position cannot be verified', p_trade_id;
  end if;
  if v_trade.closed_at <= v_trade.opened_at then
    raise exception 'Trade % has an invalid closed_at/opened_at ordering', p_trade_id;
  end if;
  if v_trade.closed_at > now() then
    raise exception 'Trade % has a closed_at in the future', p_trade_id;
  end if;
  if not exists (select 1 from public.trading_trade_evidence where trade_id = p_trade_id) then
    raise exception 'Trade % has no submitted evidence - call submit_trade_evidence() first', p_trade_id;
  end if;

  update public.trading_trades
  set status = 'verified', verified_by = v_actor, verified_at = now()
  where id = p_trade_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_trade_verified', p_trade_id::text, '{}'::jsonb);
end;
$function$;

create or replace function public.reject_trading_trade(
  p_trade_id uuid,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_trade public.trading_trades%rowtype;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  select * into v_trade from public.trading_trades where id = p_trade_id for update;
  if not found then
    raise exception 'Trade % not found', p_trade_id;
  end if;
  if v_trade.counted_in_period_id is not null then
    raise exception 'Trade % already contributed to posted period % - reverse that period first', p_trade_id, v_trade.counted_in_period_id;
  end if;

  update public.trading_trades
  set status = 'rejected', notes = coalesce(notes || E'\n', '') || coalesce('Rejected: ' || p_reason, 'Rejected')
  where id = p_trade_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_trade_rejected', p_trade_id::text, jsonb_build_object('reason', p_reason));
end;
$function$;

create or replace function public.open_trading_pnl_period(
  p_period_start timestamptz,
  p_period_end timestamptz
) returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  -- The EXCLUDE constraint on trading_pnl_periods will raise a
  -- '23P01 exclusion_violation' here if this range overlaps an existing
  -- draft or posted period - that is the DB-level overlap guard, not
  -- application logic.
  insert into public.trading_pnl_periods (period_start, period_end)
  values (p_period_start, p_period_end)
  returning id into v_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_period_opened', v_id::text, jsonb_build_object('period_start', p_period_start, 'period_end', p_period_end));

  return v_id;
end;
$function$;

-- The core crediting function. Idempotent: calling it twice on the
-- same (non-draft) period is a safe no-op the second time. Eligibility,
-- cap and double-counting rules are documented inline.
create or replace function public.post_trading_pnl_period(
  p_period_id uuid
) returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_period public.trading_pnl_periods%rowtype;
  v_total_pnl_cents bigint;
  v_total_principal_cents bigint;
  v_eligible_count int;
  v_alloc record;
  v_cap_cents bigint;
  v_max_profit_cents bigint;
  v_credited_cents bigint;
  v_ledger_id bigint;
  v_credit_row_id bigint;
  v_allocations_affected int := 0;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  select * into v_period from public.trading_pnl_periods where id = p_period_id for update;
  if not found then
    raise exception 'Period % not found', p_period_id;
  end if;
  if v_period.status <> 'draft' then
    -- Already posted (or reversed, which never re-posts): safe no-op,
    -- not an error, so a retried call (webhook retry, operator
    -- double-click) never double-credits.
    return;
  end if;

  -- Eligibility is checked and row-locked BEFORE any trade is touched.
  -- An allocation only shares in this period's P&L if it existed for the
  -- period's ENTIRE window (effective_from at or before period_start,
  -- not closed before period_end). If nothing is eligible, the period
  -- fails outright here: no trade is claimed, nothing is posted, and the
  -- unclaimed trades remain available for whenever an eligible
  -- allocation does exist.
  select count(*), coalesce(sum(principal_cents), 0)
  into v_eligible_count, v_total_principal_cents
  from (
    select principal_cents from public.trading_allocations
    where status in ('active', 'capped')
      and effective_from <= v_period.period_start
      and (closed_at is null or closed_at >= v_period.period_end)
    for update
  ) elig;

  if v_eligible_count = 0 or v_total_principal_cents = 0 then
    raise exception 'Period % has no eligible allocations for this window - nothing to post, no trades claimed', p_period_id;
  end if;

  -- Claim eligible trades. This is the second, independent guarantee
  -- (beyond the EXCLUDE constraint on period ranges) that a trade can
  -- never contribute to two periods: only verified trades whose
  -- counted_in_period_id IS STILL NULL are ever eligible, and this
  -- UPDATE sets it to this period atomically under row locks (FOR UPDATE
  -- in the claimed CTE) before any sum is taken.
  with claimed as (
    select id from public.trading_trades
    where status = 'verified'
      and closed_at is not null
      and closed_at >= v_period.period_start
      and closed_at < v_period.period_end
      and counted_in_period_id is null
    for update
  )
  update public.trading_trades t
  set counted_in_period_id = p_period_id
  from claimed
  where t.id = claimed.id;

  select coalesce(sum(realized_pnl_cents), 0) into v_total_pnl_cents
  from public.trading_trades
  where counted_in_period_id = p_period_id;

  -- Deterministic largest-remainder rounding. Each allocation's exact
  -- pro-rata share is floored (toward -infinity, well defined for a loss
  -- too); since sum(raw_share) over all eligible allocations equals
  -- v_total_pnl_cents exactly, whatever is lost to flooring is always a
  -- small non-negative integer number of cents, handed out one cent at a
  -- time to the allocations with the largest fractional remainder, ties
  -- broken by allocation id for a reproducible result. This guarantees
  -- sum(requested_amount_cents) = v_total_pnl_cents exactly, for both
  -- profits and losses - no cent is ever created or lost to truncation.
  drop table if exists pg_temp.t_shares;
  create temporary table pg_temp.t_shares on commit drop as
  with elig as (
    select a.id, a.member_id, a.principal_cents, a.max_multiple_bp,
           a.total_profit_credited_cents
    from public.trading_allocations a
    where a.status in ('active', 'capped')
      and a.effective_from <= v_period.period_start
      and (a.closed_at is null or a.closed_at >= v_period.period_end)
  ),
  raw as (
    select *,
      (v_total_pnl_cents::numeric * principal_cents) / v_total_principal_cents::numeric as raw_share
    from elig
  ),
  based as (
    select *, floor(raw_share) as base_cents, raw_share - floor(raw_share) as remainder
    from raw
  ),
  ranked as (
    select *, row_number() over (order by remainder desc, id) as rn
    from based
  ),
  tot as (
    select (v_total_pnl_cents - sum(base_cents))::bigint as leftover from based
  )
  select r.id, r.member_id, r.principal_cents, r.max_multiple_bp,
         r.total_profit_credited_cents,
         (r.base_cents + case when r.rn <= (select leftover from tot) then 1 else 0 end)::bigint as requested_cents
  from ranked r;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);

  for v_alloc in select * from pg_temp.t_shares order by id loop
    v_cap_cents := (v_alloc.principal_cents::bigint * v_alloc.max_multiple_bp) / 10000;
    -- The cap bounds TOTAL lifetime payout - principal plus profit, not
    -- profit alone. The principal itself will eventually be returned and
    -- counts against this same cap, so the headroom available for
    -- profit credits is the cap minus the principal, never the full cap.
    v_max_profit_cents := v_cap_cents - v_alloc.principal_cents;

    if v_alloc.requested_cents > 0 then
      if v_alloc.total_profit_credited_cents + v_alloc.requested_cents > v_max_profit_cents then
        v_credited_cents := greatest(v_max_profit_cents - v_alloc.total_profit_credited_cents, 0);
      else
        v_credited_cents := v_alloc.requested_cents;
      end if;
    else
      -- Losses are never clamped - the cap governs cumulative profit
      -- paid out, not net exposure, so a loss always applies in full.
      v_credited_cents := v_alloc.requested_cents;
    end if;

    -- Duplicate-credit guard: this INSERT is the single source of truth
    -- for "already credited this period". If a row already exists for
    -- (allocation_id, period_id), nothing below runs for this allocation.
    insert into public.trading_allocation_credits
      (allocation_id, period_id, requested_amount_cents, credited_amount_cents)
    values
      (v_alloc.id, p_period_id, v_alloc.requested_cents, v_credited_cents)
    on conflict (allocation_id, period_id) do nothing
    returning id into v_credit_row_id;

    if v_credit_row_id is not null then
      if v_credited_cents <> 0 then
        insert into public.ledger (member_id, type, amount_cents, ref_id, note, created_by)
        values (
          v_alloc.member_id, 'trading_pnl', v_credited_cents, p_period_id::text,
          'Trading P&L for period ' || v_period.period_start::date || ' to ' || v_period.period_end::date,
          v_actor
        )
        returning id into v_ledger_id;

        update public.trading_allocation_credits
        set ledger_id = v_ledger_id
        where id = v_credit_row_id;
      end if;

      if v_credited_cents > 0 then
        update public.trading_allocations
        set
          total_profit_credited_cents = total_profit_credited_cents + v_credited_cents,
          status = case
            when total_profit_credited_cents + v_credited_cents >= v_max_profit_cents then 'capped'
            else status
          end
        where id = v_alloc.id;
      elsif v_credited_cents < 0 then
        update public.trading_allocations
        set total_loss_credited_cents = total_loss_credited_cents + (-v_credited_cents)
        where id = v_alloc.id;
      end if;

      v_allocations_affected := v_allocations_affected + 1;
    end if;

    v_credit_row_id := null;
  end loop;

  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  update public.trading_pnl_periods
  set status = 'posted', posted_by = v_actor, posted_at = now()
  where id = p_period_id;

  insert into public.audit_log (actor_id, action, target, details)
  values (
    v_actor, 'trading_period_posted', p_period_id::text,
    jsonb_build_object(
      'total_pnl_cents', v_total_pnl_cents,
      'total_principal_cents', v_total_principal_cents,
      'allocations_affected', v_allocations_affected
    )
  );
end;
$function$;

-- The only sanctioned correction path for a posted period's mistake.
-- Inserts offsetting (type = 'reversal') ledger rows for every nonzero
-- credit the period produced, rolls back each affected allocation's
-- total_profit_credited_cents / total_loss_credited_cents by exactly
-- what that credit added, un-claims the period's trades (so a corrected
-- replacement period can re-claim and re-sum them), and marks the
-- period 'reversed' - the one transition the immutability trigger
-- still allows on a posted period.
create or replace function public.reverse_trading_pnl_period(
  p_period_id uuid,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_period public.trading_pnl_periods%rowtype;
  v_credit record;
  v_reversal_ledger_id bigint;
  v_member_id uuid;
  v_cap_cents bigint;
  v_max_profit_cents bigint;
  v_actor uuid := auth.uid();
begin
  perform public.require_trading_admin();

  select * into v_period from public.trading_pnl_periods where id = p_period_id for update;
  if not found then
    raise exception 'Period % not found', p_period_id;
  end if;
  if v_period.status <> 'posted' then
    raise exception 'Only a posted period can be reversed (current status: %)', v_period.status;
  end if;

  perform set_config('vantora.allow_allocation_mutation', 'on', true);

  for v_credit in
    select c.*, a.member_id as alloc_member_id, a.principal_cents, a.max_multiple_bp
    from public.trading_allocation_credits c
    join public.trading_allocations a on a.id = c.allocation_id
    where c.period_id = p_period_id
    order by c.id
    for update of c
  loop
    if v_credit.credited_amount_cents <> 0 then
      insert into public.ledger (member_id, type, amount_cents, ref_id, note, created_by)
      values (
        v_credit.alloc_member_id, 'reversal', -v_credit.credited_amount_cents, p_period_id::text,
        'Reversal of trading P&L for period ' || v_period.period_start::date || ' to ' || v_period.period_end::date
          || coalesce(': ' || p_reason, ''),
        v_actor
      )
      returning id into v_reversal_ledger_id;

      update public.trading_allocation_credits
      set reversal_ledger_id = v_reversal_ledger_id
      where id = v_credit.id;

      v_cap_cents := (v_credit.principal_cents::bigint * v_credit.max_multiple_bp) / 10000;
      -- Same total-payout cap semantics as post_trading_pnl_period:
      -- the capped/active threshold is measured against cap minus
      -- principal, not the full cap.
      v_max_profit_cents := v_cap_cents - v_credit.principal_cents;

      if v_credit.credited_amount_cents > 0 then
        update public.trading_allocations
        set
          total_profit_credited_cents = total_profit_credited_cents - v_credit.credited_amount_cents,
          status = case
            when status = 'capped'
             and (total_profit_credited_cents - v_credit.credited_amount_cents) < v_max_profit_cents
            then 'active'
            else status
          end
        where id = v_credit.allocation_id;
      else
        update public.trading_allocations
        set total_loss_credited_cents = total_loss_credited_cents - (-v_credit.credited_amount_cents)
        where id = v_credit.allocation_id;
      end if;
    end if;
  end loop;

  perform set_config('vantora.allow_allocation_mutation', 'off', true);

  -- Free this period's trades so a corrected replacement period can
  -- claim and re-sum them.
  update public.trading_trades
  set counted_in_period_id = null
  where counted_in_period_id = p_period_id;

  perform set_config('vantora.allow_period_reversal', 'on', true);

  update public.trading_pnl_periods
  set status = 'reversed', reversed_by = v_actor, reversed_at = now(), reversed_reason = p_reason
  where id = p_period_id;

  perform set_config('vantora.allow_period_reversal', 'off', true);

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'trading_period_reversed', p_period_id::text, jsonb_build_object('reason', p_reason));
end;
$function$;

-- 6b. Explicit ownership pinning --------------------------------------
-- REVISION 5 hardening: `drop function` + `create or replace function`
-- above makes the role that RUNS this migration the owner implicitly -
-- nothing enforced that role is `postgres` specifically. That matters
-- here more than usual: a SECURITY DEFINER function runs with its
-- OWNER's privileges, and REVOKE never restricts an object's owner (see
-- section 7a). If any of these nine objects ended up owned by
-- `service_role` - for example because a future change applies this
-- migration through a service-role-authenticated connection instead of
-- the `postgres` role every other migration in this project has used
-- (confirmed by inspection: public.ledger, public.profiles,
-- public.commissions, public.orders, public.withdrawals,
-- public.my_balance, public.credit_commissions_for_order and
-- public.is_admin are all owned by postgres) - the REVOKE ALL in
-- section 7a would be silently defeated for that object, because an
-- owner's own access is never affected by REVOKE.
--
-- ALTER FUNCTION ... OWNER TO requires either being a superuser, being
-- the current owner, or (as here) already being a member of the target
-- role - `postgres` in this Supabase project is not superuser
-- (rolsuper = false, confirmed) but is bypassrls and, more to the
-- point, is the role that creates these objects in the first place, so
-- it already owns them and this statement is a no-op confirmation, not
-- a privilege escalation. No CASCADE is used or needed: ALTER OWNER
-- does not accept CASCADE, and changing a function's owner has no
-- dependent objects to cascade to - it only changes whose privileges
-- the function's own SECURITY DEFINER body runs with, not anything
-- about functions/tables it references.
--
-- Order: the helper first, then the eight RPCs in the same order they
-- were created above - there is no dependency requirement for ALTER
-- OWNER (unlike the DROP order in section 6's header), this order is
-- kept purely for readability and to mirror the creation order.
alter function public.require_trading_admin() owner to postgres;
alter function public.create_trading_allocation(uuid, integer, text, timestamptz) owner to postgres;
alter function public.record_trading_trade(text, text, timestamptz, timestamptz, integer, text) owner to postgres;
alter function public.submit_trade_evidence(uuid, text, text) owner to postgres;
alter function public.verify_trading_trade(uuid) owner to postgres;
alter function public.reject_trading_trade(uuid, text) owner to postgres;
alter function public.open_trading_pnl_period(timestamptz, timestamptz) owner to postgres;
alter function public.post_trading_pnl_period(uuid) owner to postgres;
alter function public.reverse_trading_pnl_period(uuid, text) owner to postgres;

-- 7. Grants -------------------------------------------------------
-- REVISION 5: EXECUTE moves from service_role to authenticated, for the
-- reason in section 6's header - these RPCs now authorize via auth.uid(),
-- which only exists on a verified end-user session, so service_role
-- (which never carries per-request human identity) gains nothing by
-- being granted EXECUTE and is removed from it. require_trading_admin()
-- still rejects a non-admin authenticated caller internally, so a
-- regular member with a valid session cannot do anything these RPCs
-- don't already allow a member to do.

revoke execute on function public.require_trading_admin() from public, anon, service_role;
revoke execute on function public.create_trading_allocation(uuid, integer, text, timestamptz) from public, anon, service_role;
revoke execute on function public.record_trading_trade(text, text, timestamptz, timestamptz, integer, text) from public, anon, service_role;
revoke execute on function public.submit_trade_evidence(uuid, text, text) from public, anon, service_role;
revoke execute on function public.verify_trading_trade(uuid) from public, anon, service_role;
revoke execute on function public.reject_trading_trade(uuid, text) from public, anon, service_role;
revoke execute on function public.open_trading_pnl_period(timestamptz, timestamptz) from public, anon, service_role;
revoke execute on function public.post_trading_pnl_period(uuid) from public, anon, service_role;
revoke execute on function public.reverse_trading_pnl_period(uuid, text) from public, anon, service_role;

grant execute on function public.require_trading_admin() to authenticated;
grant execute on function public.create_trading_allocation(uuid, integer, text, timestamptz) to authenticated;
grant execute on function public.record_trading_trade(text, text, timestamptz, timestamptz, integer, text) to authenticated;
grant execute on function public.submit_trade_evidence(uuid, text, text) to authenticated;
grant execute on function public.verify_trading_trade(uuid) to authenticated;
grant execute on function public.reject_trading_trade(uuid, text) to authenticated;
grant execute on function public.open_trading_pnl_period(timestamptz, timestamptz) to authenticated;
grant execute on function public.post_trading_pnl_period(uuid) to authenticated;
grant execute on function public.reverse_trading_pnl_period(uuid, text) to authenticated;

-- 7a. Table-level lockdown -------------------------------------------
-- REVISION 5: REVOKE ALL (not just insert/update/delete - also closes
-- TRUNCATE, which is NOT governed by RLS at all and would otherwise let
-- any of these three roles empty the ledger/allocation/evidence/period
-- history in one statement, bypassing every row-level trigger in this
-- file; and REFERENCES/TRIGGER, which have no legitimate use by these
-- roles either) from PUBLIC explicitly as well as anon/authenticated/
-- service_role - a privilege granted to PUBLIC applies to every role
-- regardless of a REVOKE aimed at named roles, so PUBLIC has to be
-- listed too, not assumed clear (verified: this project does occasionally
-- use column-level grants elsewhere - public.profiles.full_name and
-- .trc20_wallet carry a real, separate column ACL to authenticated - so
-- "nothing extra is granted" is never assumed, always checked).
--
-- SELECT is then granted back to authenticated ONLY - not service_role,
-- not anon, not PUBLIC. Every legitimate write already happens inside a
-- SECURITY DEFINER function owned by postgres (unaffected by any REVOKE
-- aimed at these other roles), and every legitimate read is already
-- covered by this file's RLS policies (is_admin() for the admin
-- branch), reachable only through the admin's own authenticated
-- session - the same identity model as the RPCs above, not a second,
-- wider one via a service-role bypass. This matters most for
-- trading_trade_evidence: it holds admin-asserted evidence references,
-- gated by an is_admin()-only policy; before this revision, service_role
-- could read every row directly with no is_admin() check in the way at
-- all, because service_role bypasses RLS entirely. After this revision,
-- a compromised or leaked service-role key gets zero access - not even
-- read - to any of these five tables.
revoke all on table public.trading_allocations from public, anon, authenticated, service_role;
revoke all on table public.trading_trades from public, anon, authenticated, service_role;
revoke all on table public.trading_trade_evidence from public, anon, authenticated, service_role;
revoke all on table public.trading_pnl_periods from public, anon, authenticated, service_role;
revoke all on table public.trading_allocation_credits from public, anon, authenticated, service_role;

grant select on table public.trading_allocations to authenticated;
grant select on table public.trading_trades to authenticated;
grant select on table public.trading_trade_evidence to authenticated;
grant select on table public.trading_pnl_periods to authenticated;
grant select on table public.trading_allocation_credits to authenticated;

-- What this does NOT fix, and nothing in SQL can: a connection that is
-- itself the table owner (`postgres`) - for example someone using the
-- Supabase SQL editor - is immune to any REVOKE here, because REVOKE
-- never restricts an object's owner. The vantora.allow_*_mutation
-- trigger flags (section 4) are kept specifically for that remaining
-- case: a BEFORE trigger fires for the owner's own direct writes too,
-- so an accidental owner-level UPDATE that skips the RPC is still
-- caught, even though a *deliberate* owner-level bypass (set the flag,
-- then write, or ALTER TABLE ... DISABLE TRIGGER) is not something a
-- migration file can prevent - that is a credential-custody and
-- operational-access control, outside this file's scope.

commit;
