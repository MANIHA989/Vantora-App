-- =============================================================================
-- Vantora — pin search_path on three trigger-guard functions (audit finding F-15)
-- =============================================================================
--
-- PROBLEM
-- -------
-- public.trg_trading_principal_returns_guard, public.trg_append_only_guard and
-- public.trg_payment_mismatch_reviews_guard were added by migrations 11 and 12
-- without an explicit `SET search_path`, unlike every other guard/RPC function
-- hardened in migration 08 (trading_guard_search_path). The Supabase advisor
-- flags all three as "Function Search Path Mutable".
--
-- CORRECTION TO THE AUDIT REPORT: these three functions are confirmed, by
-- direct inspection of pg_proc.prosecdef in production, to be ordinary
-- SECURITY INVOKER functions (prosecdef = false), not SECURITY DEFINER as the
-- prior audit's prose stated — the Supabase advisor's
-- function_search_path_mutable lint fires for any function with a mutable
-- search_path regardless of SECURITY DEFINER/INVOKER status, and this
-- migration's own title/finding ID referred to the advisor finding, which is
-- accurate; only the audit report's characterization of *why* it matters was
-- imprecise. Practical exploitability here was already low (they only call
-- the built-in current_setting(), always resolved via pg_catalog, and
-- compare NEW/OLD row fields - no unqualified table/function calls that a
-- search-path shadow could redirect), but pinning search_path is the
-- project's own established convention (migration 08) and costs nothing.
--
-- FIX
-- ---
-- CREATE OR REPLACE each function with an identical body (preserving guard
-- logic, column checks, exception messages and the vantora.allow_*_mutation
-- flag checks verbatim) plus `set search_path to 'public'`. CREATE OR REPLACE
-- preserves the function's OID, ownership, and every existing trigger
-- association (triggers reference functions by OID, not by re-parsing the
-- CREATE statement), so no trigger needs to be dropped or recreated, and no
-- grant changes are needed — these are trigger-only functions with no direct
-- EXECUTE grant to begin with.
--
-- SCOPE
-- -----
-- Exactly these three functions. No trigger, table, policy, RLS rule or any
-- other function is touched. No business logic, guard condition, or error
-- message changes.
-- =============================================================================

begin;

create or replace function public.trg_trading_principal_returns_guard() returns trigger
language plpgsql
set search_path to 'public'
as $$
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
language plpgsql
set search_path to 'public'
as $$
begin
  raise exception '% rows are append-only', tg_table_name;
end;
$$;

create or replace function public.trg_payment_mismatch_reviews_guard() returns trigger
language plpgsql
set search_path to 'public'
as $$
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

-- Verification (run after apply): all three should show search_path=public
-- select proname, proconfig from pg_proc
--   where proname in ('trg_trading_principal_returns_guard','trg_append_only_guard','trg_payment_mismatch_reviews_guard');

commit;
