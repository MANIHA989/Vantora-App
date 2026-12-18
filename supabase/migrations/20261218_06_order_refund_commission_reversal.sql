-- Closes a known gap (flagged in the 2026-12-18 commission-release
-- scheduler review): no code path anywhere reversed a commission when its
-- order was refunded. orders.refunded_at / refundable_until and the
-- commissions.status = 'reversed' value already existed in the schema, the
-- notifications trigger (trg_notify_order_update, migration
-- 20261213_01_notifications.sql) already fires a 'deposit_refunded'
-- notification the moment orders.status becomes 'refunded' - but nothing
-- ever set that status, and nothing ever reversed the tied commissions.
--
-- Scope decision made here (narrow, on purpose): NOWPayments is the sole
-- source of truth for whether a crypto payment was actually refunded - this
-- app has no way to push money back on-chain itself. So the only trigger
-- for this function is the webhook route forwarding NOWPayments' own
-- 'refunded' IPN status (see app/api/nowpayments/webhook/route.ts). There is
-- deliberately NO admin "mark as refunded" button added here: that would let
-- an admin flip an order to 'refunded' - and reverse real commissions -
-- without NOWPayments having refunded anything, which is a business
-- decision outside this fix's scope, not a safe default to invent.
--
-- Scope decision NOT made here (flagged, not resolved): this function only
-- reverses commissions still in 'pending' (i.e. still inside their hold
-- period, never released). It deliberately does NOT touch commissions
-- already 'available', let alone ones a member has already withdrawn -
-- clawing back money already credited to a member's spendable balance (or
-- already paid out) is a real business-policy question (claw back from
-- current balance? create a negative balance? pursue separately?) that
-- needs an explicit answer from the business, not a default coded here.
-- already_released_count in the return value surfaces exactly how many
-- such commissions exist for the refunded order, so an admin can see the
-- exposure and decide manually.

create or replace function public.process_order_refund(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_reversed_count int := 0;
  v_already_released_count int := 0;
begin
  select id, member_id, status, refunded_at
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  -- Only a previously-paid order can be refunded. Already-refunded is a
  -- safe no-op (idempotent against webhook retries), not an error.
  if v_order.status = 'refunded' then
    return jsonb_build_object('ok', true, 'already_refunded', true, 'reversed_count', 0, 'already_released_count', 0);
  end if;

  if v_order.status <> 'paid' then
    return jsonb_build_object('ok', false, 'error', 'order_not_paid', 'status', v_order.status);
  end if;

  update public.orders
  set status = 'refunded', refunded_at = now()
  where id = p_order_id;

  update public.commissions
  set status = 'reversed'
  where order_id = p_order_id
    and status = 'pending';
  get diagnostics v_reversed_count = row_count;

  select count(*) into v_already_released_count
  from public.commissions
  where order_id = p_order_id
    and status = 'available';

  return jsonb_build_object(
    'ok', true,
    'already_refunded', false,
    'reversed_count', v_reversed_count,
    'already_released_count', v_already_released_count
  );
end;
$$;

revoke all on function public.process_order_refund(uuid) from public;
revoke all on function public.process_order_refund(uuid) from anon, authenticated;
grant execute on function public.process_order_refund(uuid) to service_role;
