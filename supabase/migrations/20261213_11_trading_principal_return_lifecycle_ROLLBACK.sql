-- Rollback for 20261213_11_trading_principal_return_lifecycle.sql
--
-- Safe only if no real principal-return/pause/closure records have been
-- created yet (the migration note in that file documents a forward-fix
-- recovery strategy for after real records exist - see the "Migration
-- and rollback safety" section of the implementation report).
--
-- CORRECTED (final verification pass): that precondition was previously
-- only a comment - this script would, if ever run after real records
-- existed, unconditionally DROP all five new tables below, irreversibly
-- destroying confirmed-payment, correction, and force-close liability
-- audit history with no recovery path. The guard below now enforces the
-- precondition itself: it raises and aborts the whole transaction before
-- any DROP runs if a single row exists in any of these tables, rather
-- than relying on whoever runs this script to remember and manually
-- verify that first. There is deliberately no override flag - if this
-- guard fires, the correct response is the forward-fix path documented
-- in the implementation report, never forcing this rollback through.

begin;

do $$
declare
  v_row_count bigint;
begin
  select
    (select count(*) from public.trading_allocation_pause_log)
    + (select count(*) from public.trading_principal_returns)
    + (select count(*) from public.trading_principal_return_payments)
    + (select count(*) from public.trading_principal_return_corrections)
    + (select count(*) from public.trading_allocation_closures)
  into v_row_count;

  if v_row_count > 0 then
    raise exception
      'REFUSING TO ROLL BACK: % row(s) exist across the principal-return lifecycle tables (pause log, returns, payments, corrections, closures). Dropping these tables now would irreversibly destroy real financial/audit history, including any confirmed payments and force-close liability snapshots. This rollback is only safe on a database where this migration was applied but never used for a real allocation. If real records now exist, do not run this file - use a forward-fix migration instead.',
      v_row_count;
  end if;
end;
$$;

drop function if exists public.force_close_trading_allocation(uuid, text);
drop function if exists public.close_trading_allocation(uuid, text);
drop function if exists public.correct_confirmed_principal_return(bigint, bigint, text);
drop function if exists public.confirm_principal_return_payment(bigint, bigint, text, text, text);
drop function if exists public.cancel_principal_return(bigint, text);
drop function if exists public.approve_principal_return(uuid, bigint, text, text);
drop function if exists public.resume_trading_allocation(uuid, text);
drop function if exists public.pause_trading_allocation(uuid, text);
drop function if exists public.trading_allocation_settlement_readiness(uuid);

drop table if exists public.trading_allocation_closures;
drop table if exists public.trading_principal_return_corrections;
drop table if exists public.trading_principal_return_payments;
drop table if exists public.trading_principal_returns;
drop table if exists public.trading_allocation_pause_log;

drop function if exists public.trg_append_only_guard();
drop function if exists public.trg_trading_principal_returns_guard();

-- Restore the original allocations guard (pre-this-migration body: no
-- total_principal_returned_cents reference).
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

alter table public.trading_allocations
  drop constraint if exists trading_allocations_status_check;

alter table public.trading_allocations
  add constraint trading_allocations_status_check
  check (status = any (array['active', 'capped', 'closed']));

alter table public.trading_allocations
  drop constraint if exists trading_allocations_principal_returned_le_principal;

alter table public.trading_allocations
  drop column if exists total_principal_returned_cents;

commit;
