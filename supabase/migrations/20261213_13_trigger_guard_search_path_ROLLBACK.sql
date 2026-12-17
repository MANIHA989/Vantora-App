-- Rollback for 20261213_13_trigger_guard_search_path.sql
-- Restores the exact pre-hardening definitions (no `set search_path`),
-- identical bodies otherwise. CREATE OR REPLACE again preserves OID/grants/
-- trigger associations.

begin;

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

create or replace function public.trg_append_only_guard() returns trigger
language plpgsql as $$
begin
  raise exception '% rows are append-only', tg_table_name;
end;
$$;

create or replace function public.trg_payment_mismatch_reviews_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'payment_mismatch_reviews rows cannot be deleted';
  end if;
  if new.order_id <> old.order_id
     or new.gateway_payment_id <> old.gateway_payment_id
     or new.kind <> old.kind
     or new.expected_pay_amount is distinct from old.expected_pay_amount
     or new.expected_pay_currency is distinct from old.expected_pay_currency
     or new.observed_actually_paid <> old.observed_actually_paid
     or new.observed_pay_currency <> old.observed_pay_currency
     or new.provider_payment_status <> old.provider_payment_status
     or new.created_at <> old.created_at then
    raise exception 'payment_mismatch_reviews: everything except status/resolved_by/resolved_at/resolution_reason is immutable once set';
  end if;
  if old.status <> 'pending' and new.status <> old.status then
    raise exception 'payment_mismatch_reviews: review % is already resolved (%) and cannot change further', old.id, old.status;
  end if;
  if new.status <> old.status
     and coalesce(current_setting('vantora.allow_review_mutation', true), '') <> 'on' then
    raise exception 'payment_mismatch_reviews: status may only change via confirm_order_payment() or the admin review RPCs';
  end if;
  return new;
end;
$$;

commit;
