-- Trading-guard trigger search_path hygiene (low severity, defense-in-depth only)
--
-- Finding: 5 trading-table trigger functions have no search_path pinned
-- (security advisor: function_search_path_mutable). Verified via
-- pg_proc.prosecdef that all five are SECURITY INVOKER (prosecdef = false),
-- not SECURITY DEFINER - a search_path hijack here cannot escalate
-- privilege, since the function never runs with elevated rights beyond
-- whatever role fired the trigger (service_role, via createAdminClient(),
-- for every write path that reaches these tables). This is pure hygiene,
-- not a fix for an exploitable hole.
--
-- This migration ONLY adds `SET search_path = public` to each function's
-- existing, unchanged body (CREATE OR REPLACE FUNCTION with identical
-- logic). It does not alter trigger definitions, table structure, grants,
-- or ownership, and does not change behavior: every one of these functions
-- already references all its objects as bare names that resolve to
-- `public` under the database's default search_path, so pinning it
-- explicitly changes nothing about what the function does - it only
-- removes the (here, inert) possibility of a shadowing object earlier in
-- a future session's search_path being resolved instead.
--
-- NOT APPLIED TO PRODUCTION. Prepared for review only.

create or replace function public.trg_trading_allocations_guard()
returns trigger
language plpgsql
set search_path = public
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
      or new.closed_at is distinct from old.closed_at)
     and coalesce(current_setting('vantora.allow_allocation_mutation', true), '') <> 'on' then
    raise exception 'trading_allocations: status, counters and closed_at may only change via the trading-ledger posting/reversal RPCs';
  end if;
  return new;
end;
$$;

create or replace function public.trg_trading_trades_guard()
returns trigger
language plpgsql
set search_path = public
as $$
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

create or replace function public.trg_trading_pnl_periods_guard()
returns trigger
language plpgsql
set search_path = public
as $$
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

create or replace function public.trg_trading_allocation_credits_guard()
returns trigger
language plpgsql
set search_path = public
as $$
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

create or replace function public.trg_trading_trade_evidence_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'trading_trade_evidence rows are append-only - submit new evidence instead of editing or deleting an existing row';
end;
$$;
