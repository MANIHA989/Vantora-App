-- Atomic Payment Confirmation
--
-- Fixes a TOCTOU race in markOrderPaid() (lib/checkout.ts) between the two
-- callers that can both confirm the same order: the NOWPayments webhook
-- (app/api/nowpayments/webhook/route.ts) and the member-facing "check now"
-- fallback (app/checkout/actions.ts, checkPaymentStatus). The old code read
-- orders.status, checked it in JS, then wrote 'paid' and ran the granting
-- logic as separate, uncoordinated steps - two concurrent calls could both
-- pass the "not yet paid" check before either committed, and both then run
-- the downstream grants.
--
-- credit_commissions_for_order() was already safe under concurrency
-- (SELECT ... FOR UPDATE + INSERT ... ON CONFLICT (order_id, level) DO
-- NOTHING). grant_signal_subscription() was NOT: no lock, and
-- signal_subscriptions had no uniqueness on order_id, so a concurrent
-- double-call inserted two subscription rows and doubled the granted
-- duration (confirmed: each insert computes its start date from
-- GREATEST(now(), MAX(existing active ends_at)), so the second insert
-- stacks on top of the first).
--
-- Fix: move the whole order-transition + grant sequence into one new
-- SECURITY DEFINER function, confirm_order_payment(), so it all happens in
-- a single transaction:
--   1. SELECT ... FOR UPDATE on the order row - the single serialization
--      point a concurrent caller blocks on for the rest of this function.
--   2. Short-circuit (no-op, same idempotent "already paid" result) if the
--      order is already 'paid' - now atomic with the lock instead of a
--      separate earlier read.
--   3. Transition status -> 'paid', perform the course-entitlement upsert
--      OR the signal-subscription grant, then call the existing,
--      already-reviewed credit_commissions_for_order() - all inside this
--      one transaction. A failure anywhere in this sequence raises and
--      rolls back the ENTIRE transaction, including the status
--      transition - so a failed grant never leaves an order stuck "paid"
--      with missing entitlements; it stays retryable exactly as before
--      the call. (Verified directly: a forced downstream failure
--      propagates up through confirm_order_payment and aborts the whole
--      call - see isolated test results in the consolidated report.)
--
-- Authorization: EXECUTE is granted ONLY to service_role (the role the
-- app's createAdminClient() uses for both callers) and explicitly revoked
-- from anon/authenticated/PUBLIC. The function takes a bare order_id with
-- no ownership check, so if an ordinary authenticated user could call it
-- directly via PostgREST, they could mark ANY order "paid" (free
-- course/signals access) without ever paying - revoking EXECUTE from
-- authenticated/anon closes that off entirely; the existing JS-level
-- ownership check (checkPaymentStatus filters by member_id) plus the
-- NOWPayments-status verification in both callers remain unchanged and
-- still run before this RPC is ever called.
--
-- Also adds a defense-in-depth UNIQUE constraint on
-- signal_subscriptions.order_id (verified against production: zero
-- existing duplicate order_id rows, so this is safe to add) with an
-- ON CONFLICT (order_id) DO NOTHING on the insert, mirroring the pattern
-- credit_commissions_for_order() already uses for the commissions table.
-- This constraint is redundant with the FOR UPDATE lock above under
-- normal operation, but costs nothing and catches any future code path
-- that might call this logic outside that lock.

alter table public.signal_subscriptions
  add constraint signal_subscriptions_order_id_key unique (order_id);

create or replace function public.confirm_order_payment(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order         public.orders%rowtype;
  v_pkg_tier      smallint;
  v_existing_tier smallint;
  v_plan          public.signal_plans%rowtype;
  v_from          timestamptz;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Order not found.');
  end if;

  if v_order.status = 'paid' then
    return jsonb_build_object('ok', true, 'already_paid', true);
  end if;

  update public.orders set status = 'paid', paid_at = now() where id = v_order.id;

  if v_order.package_id is not null then
    select tier into v_pkg_tier from public.packages where id = v_order.package_id;
    if v_pkg_tier is null then
      raise exception 'Package not found for order %', v_order.id;
    end if;

    -- Never downgrade a member who already has a higher tier than what
    -- this order paid for - same rule the old JS code enforced.
    select tier into v_existing_tier from public.entitlements where member_id = v_order.member_id;

    if v_existing_tier is null or v_pkg_tier > v_existing_tier then
      insert into public.entitlements (member_id, tier, order_id, updated_at)
      values (v_order.member_id, v_pkg_tier, v_order.id, now())
      on conflict (member_id) do update
        set tier = excluded.tier, order_id = excluded.order_id, updated_at = excluded.updated_at;
    end if;

  elsif v_order.signal_plan_id is not null then
    select * into v_plan from public.signal_plans where id = v_order.signal_plan_id;
    if not found then
      raise exception 'Signal plan not found for order %', v_order.id;
    end if;

    select greatest(now(), coalesce(max(ends_at), now())) into v_from
    from public.signal_subscriptions
    where member_id = v_order.member_id and status = 'active' and ends_at > now();

    insert into public.signal_subscriptions (member_id, plan_id, order_id, starts_at, ends_at, status)
    values (v_order.member_id, v_plan.id, v_order.id, v_from, v_from + make_interval(days => v_plan.duration_days), 'active')
    on conflict (order_id) do nothing;
  end if;

  perform public.credit_commissions_for_order(v_order.id);

  return jsonb_build_object('ok', true, 'already_paid', false);
end;
$$;

revoke all on function public.confirm_order_payment(uuid) from public, anon, authenticated;
grant execute on function public.confirm_order_payment(uuid) to service_role;
