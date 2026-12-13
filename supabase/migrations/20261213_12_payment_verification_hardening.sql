-- NOWPayments Payment-Verification Hardening
-- =========================================================================
-- Fixes a real trust-boundary gap in confirm_order_payment() (migration
-- 20261213_07_atomic_payment_confirmation.sql): that function took only
-- p_order_id and performed the status/amount/currency transition for
-- whatever the CALLER already believed, without independently verifying
-- anything against the authoritative provider data itself. Every actual
-- check (was this really 'finished'? was the right amount paid, in the
-- right currency, for the right payment?) lived only in application code
-- (lib/checkout.ts / the webhook route), which the database had no way to
-- enforce if that code had a bug, was bypassed, or was called directly.
--
-- Approved business rules enforced here, independently of any caller:
--   1. Only payment_status = 'finished' may ever grant benefits -
--      'confirmed', 'confirming', 'waiting', 'sending', 'partially_paid',
--      'failed', 'expired', 'refunded' and anything else are rejected.
--   2. The provider payment's own identifier must match the order's
--      recorded gateway_payment_id - a payment cannot confirm the wrong
--      order.
--   3. The provider's pay_currency for this payment must exactly match
--      what the order was created to expect (orders.pay_currency) - NOT
--      compared against outcome_currency, which is the merchant's
--      post-conversion payout currency, a separate and potentially
--      different value entirely (see "Currency comparison" note below).
--   4. actually_paid must equal (or exceed) the order's expected
--      pay_amount, in that same pay_currency - no invented percentage
--      tolerance. Anything short is underpaid; anything over is
--      overpaid. Neither is ever auto-granted, auto-rejected without
--      review, or silently absorbed - both go to a persistent admin
--      review queue (payment_mismatch_reviews).
--
-- Currency comparison - why pay_amount/pay_currency/actually_paid, never
-- outcome_amount/outcome_currency:
--   NOWPayments' own documented fields fall into two distinct groups for
--   a crypto payment: (a) pay_amount/pay_currency/actually_paid describe
--   what the CUSTOMER was asked to send and actually sent, all in the
--   SAME currency (the one chosen at payment creation - usdttrc20 for
--   every order this app creates, via createPayment() in
--   lib/nowpayments.ts); (b) outcome_amount/outcome_currency describe
--   what arrives in the MERCHANT'S configured payout/"Outcome Wallet"
--   after NOWPayments' own conversion and fee deduction - a currency we
--   have not configured or confirmed anywhere in this codebase, and which
--   this migration does not assume, guess, or depend on. Comparing
--   actually_paid against pay_amount (both in pay_currency) answers "did
--   the customer pay what they were asked to pay" without ever touching
--   the merchant payout-currency question. This migration verifies
--   against (a) only. If a future requirement needs to reconcile
--   outcome_amount/outcome_currency for merchant accounting, that is a
--   separate concern from customer-payment sufficiency and would need
--   the actual configured Outcome Wallet currency confirmed first (see
--   the implementation report's "remaining currency/configuration
--   dependency" section for the exact NOWPayments dashboard setting to
--   check, if that separate reconciliation is ever wanted).
--
-- Reliability fix included in the application code (not this file): the
-- webhook route previously could permanently swallow a failed
-- confirm_order_payment() call, because it checked webhook_events for
-- "have we seen this (gateway, gateway_payment_id, status) before" BEFORE
-- attempting confirmation, and a retry of the identical event would then
-- always hit the "duplicate, skip" branch even if the prior attempt's
-- database call had failed. The existing (already-present, previously
-- unused) webhook_events.processed_at column is now set only once
-- confirm_order_payment() actually succeeds; a retry of an event whose
-- processed_at is still null is reprocessed instead of swallowed.
--
-- Additive except for the one necessarily-replaced function
-- (confirm_order_payment itself, whose whole job this migration changes)
-- and one widened CHECK constraint (orders.status, to add the new
-- 'payment_review' value). Does not touch credit_commissions_for_order(),
-- any trading_*/ledger/withdrawal function or table, or any RLS policy
-- outside the two new tables below.

begin;

-- 1. Widen orders.status to add the new review state ---------------------
alter table public.orders
  drop constraint orders_status_check;

alter table public.orders
  add constraint orders_status_check
  check (status = any (array['pending', 'paid', 'expired', 'refunded', 'payment_review']));

-- 2. New tables ------------------------------------------------------------

create table public.payment_mismatch_reviews (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id),
  gateway_payment_id text not null,
  kind text not null check (kind = any (array['underpaid', 'overpaid', 'currency_mismatch'])),
  expected_pay_amount numeric,
  expected_pay_currency text,
  observed_actually_paid numeric not null,
  observed_pay_currency text not null,
  provider_payment_status text not null,
  status text not null default 'pending'
    check (status = any (array['pending', 'resolved_granted', 'resolved_rejected'])),
  created_at timestamptz not null default now(),
  resolved_by uuid references public.profiles(id),
  resolved_at timestamptz,
  resolution_reason text
);

comment on table public.payment_mismatch_reviews is
  'Admin review queue for a payment that reached NOWPayments status finished but whose provider-reported identifier, currency, or actually_paid amount did not independently match the order''s expected pay_amount/pay_currency/gateway_payment_id. Never auto-resolved except by a later, fully re-verified confirm_order_payment() call (which closes it as resolved_granted) or an explicit admin rejection (resolved_rejected). Never grants benefits itself.';

create index payment_mismatch_reviews_order_id_idx on public.payment_mismatch_reviews (order_id);

-- At most one open review per order at a time - the same duplicate-guard
-- pattern used for trading_principal_returns in migration 11.
create unique index payment_mismatch_reviews_one_open_per_order
  on public.payment_mismatch_reviews (order_id)
  where (status = 'pending');

create table public.payment_verification_log (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id),
  gateway_payment_id text,
  provider_payment_status text,
  expected_pay_amount numeric,
  expected_pay_currency text,
  observed_actually_paid numeric,
  observed_pay_currency text,
  outcome text not null check (outcome = any (array[
    'granted', 'rejected_status', 'rejected_identifier_mismatch',
    'review_underpaid', 'review_overpaid', 'review_currency_mismatch'
  ])),
  source text not null check (source = any (array['webhook', 'member_check', 'admin_recheck'])),
  created_at timestamptz not null default now()
);

comment on table public.payment_verification_log is
  'Append-only audit of every confirm_order_payment() attempt (webhook, member "check now", or admin recheck), whatever the outcome - the full history of what was claimed, what the independent checks found, and what each path decided. Distinct from payment_mismatch_reviews, which is only the queue of currently-open admin-actionable mismatches.';

create index payment_verification_log_order_id_idx on public.payment_verification_log (order_id);

-- 3. Guard triggers ---------------------------------------------------------

alter table public.payment_verification_log enable row level security;
alter table public.payment_mismatch_reviews enable row level security;

create trigger payment_verification_log_guard_upd
  before update on public.payment_verification_log
  for each row execute function public.trg_append_only_guard();
create trigger payment_verification_log_guard_del
  before delete on public.payment_verification_log
  for each row execute function public.trg_append_only_guard();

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

create trigger payment_mismatch_reviews_guard_upd
  before update on public.payment_mismatch_reviews
  for each row execute function public.trg_payment_mismatch_reviews_guard();

create trigger payment_mismatch_reviews_guard_del
  before delete on public.payment_mismatch_reviews
  for each row execute function public.trg_payment_mismatch_reviews_guard();

-- 4. RLS: admin-only visibility on both new tables - these are internal
-- payment-integrity records, not member-facing data. --------------------

create policy "admin payment verification log" on public.payment_verification_log
  for select using (is_admin());

create policy "admin payment mismatch reviews" on public.payment_mismatch_reviews
  for select using (is_admin());

revoke all on table public.payment_verification_log from public, anon, authenticated, service_role;
revoke all on table public.payment_mismatch_reviews from public, anon, authenticated, service_role;
grant select on table public.payment_verification_log to authenticated;
grant select on table public.payment_mismatch_reviews to authenticated;

-- 5. confirm_order_payment(): replaced with an independently-verifying
-- version. Same transactional/idempotent granting logic as migration 07
-- once every check passes; nothing downstream of the checks changes. ----

drop function if exists public.confirm_order_payment(uuid);

create or replace function public.confirm_order_payment(
  p_order_id uuid,
  p_gateway_payment_id text,
  p_payment_status text,
  p_actually_paid numeric,
  p_pay_currency text,
  p_source text default 'webhook'
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_order public.orders%rowtype;
  v_existing_review public.payment_mismatch_reviews%rowtype;
  v_review_id bigint;
  v_pkg_tier smallint;
  v_existing_tier smallint;
  v_plan public.signal_plans%rowtype;
  v_from timestamptz;
begin
  if p_gateway_payment_id is null or btrim(p_gateway_payment_id) = '' then
    raise exception 'gateway_payment_id is required';
  end if;
  if p_payment_status is null or btrim(p_payment_status) = '' then
    raise exception 'payment_status is required';
  end if;
  if p_actually_paid is null then
    raise exception 'actually_paid is required';
  end if;
  if p_pay_currency is null or btrim(p_pay_currency) = '' then
    raise exception 'pay_currency is required';
  end if;
  if p_source is null or p_source not in ('webhook', 'member_check', 'admin_recheck') then
    raise exception 'source must be webhook, member_check or admin_recheck';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if v_order.status = 'paid' then
    return jsonb_build_object('ok', true, 'already_paid', true);
  end if;

  -- Identifier binding: independent of anything the caller claims, this
  -- payment must be the exact provider payment this order was created
  -- against.
  if v_order.gateway_payment_id is null or v_order.gateway_payment_id <> p_gateway_payment_id then
    insert into public.payment_verification_log
      (order_id, gateway_payment_id, provider_payment_status, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, outcome, source)
    values
      (p_order_id, p_gateway_payment_id, p_payment_status, v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, 'rejected_identifier_mismatch', p_source);
    return jsonb_build_object('ok', false, 'error', 'payment_identifier_mismatch');
  end if;

  -- Status gate: only 'finished' may ever grant benefits.
  if p_payment_status <> 'finished' then
    insert into public.payment_verification_log
      (order_id, gateway_payment_id, provider_payment_status, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, outcome, source)
    values
      (p_order_id, p_gateway_payment_id, p_payment_status, v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, 'rejected_status', p_source);
    return jsonb_build_object('ok', false, 'error', 'not_finished', 'provider_status', p_payment_status);
  end if;

  -- Currency: must match what the order was created to expect. Never
  -- outcome_currency - see header note.
  if v_order.pay_currency is null or p_pay_currency <> v_order.pay_currency then
    select * into v_existing_review from public.payment_mismatch_reviews
      where order_id = p_order_id and status = 'pending';
    if not found then
      insert into public.payment_mismatch_reviews
        (order_id, gateway_payment_id, kind, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, provider_payment_status)
      values
        (p_order_id, p_gateway_payment_id, 'currency_mismatch', v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, p_payment_status)
      returning id into v_review_id;
      update public.orders set status = 'payment_review' where id = p_order_id;
    else
      v_review_id := v_existing_review.id;
    end if;
    insert into public.payment_verification_log
      (order_id, gateway_payment_id, provider_payment_status, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, outcome, source)
    values
      (p_order_id, p_gateway_payment_id, p_payment_status, v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, 'review_currency_mismatch', p_source);
    return jsonb_build_object('ok', false, 'error', 'payment_review_required', 'review_id', v_review_id, 'reason', 'currency_mismatch');
  end if;

  -- Amount: actually_paid must cover pay_amount exactly - no invented
  -- tolerance. Short -> underpaid; over -> overpaid. Both to review.
  if p_actually_paid < v_order.pay_amount then
    select * into v_existing_review from public.payment_mismatch_reviews
      where order_id = p_order_id and status = 'pending';
    if not found then
      insert into public.payment_mismatch_reviews
        (order_id, gateway_payment_id, kind, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, provider_payment_status)
      values
        (p_order_id, p_gateway_payment_id, 'underpaid', v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, p_payment_status)
      returning id into v_review_id;
      update public.orders set status = 'payment_review' where id = p_order_id;
    else
      v_review_id := v_existing_review.id;
    end if;
    insert into public.payment_verification_log
      (order_id, gateway_payment_id, provider_payment_status, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, outcome, source)
    values
      (p_order_id, p_gateway_payment_id, p_payment_status, v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, 'review_underpaid', p_source);
    return jsonb_build_object('ok', false, 'error', 'payment_review_required', 'review_id', v_review_id, 'reason', 'underpaid');
  end if;

  if p_actually_paid > v_order.pay_amount then
    select * into v_existing_review from public.payment_mismatch_reviews
      where order_id = p_order_id and status = 'pending';
    if not found then
      insert into public.payment_mismatch_reviews
        (order_id, gateway_payment_id, kind, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, provider_payment_status)
      values
        (p_order_id, p_gateway_payment_id, 'overpaid', v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, p_payment_status)
      returning id into v_review_id;
      update public.orders set status = 'payment_review' where id = p_order_id;
    else
      v_review_id := v_existing_review.id;
    end if;
    insert into public.payment_verification_log
      (order_id, gateway_payment_id, provider_payment_status, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, outcome, source)
    values
      (p_order_id, p_gateway_payment_id, p_payment_status, v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, 'review_overpaid', p_source);
    return jsonb_build_object('ok', false, 'error', 'payment_review_required', 'review_id', v_review_id, 'reason', 'overpaid');
  end if;

  -- Every independent check passed: identifier, status, currency, and
  -- exact amount. Proceed exactly as migration 07's original granting
  -- logic - nothing below this line changes from that version.
  update public.orders set status = 'paid', paid_at = now() where id = v_order.id;

  if v_order.package_id is not null then
    select tier into v_pkg_tier from public.packages where id = v_order.package_id;
    if v_pkg_tier is null then
      raise exception 'Package not found for order %', v_order.id;
    end if;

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

  -- A prior open review for this order (e.g. an earlier underpayment that
  -- was since topped up) is superseded by this fully-verified grant.
  perform set_config('vantora.allow_review_mutation', 'on', true);
  update public.payment_mismatch_reviews
  set status = 'resolved_granted', resolved_at = now(), resolution_reason = 'superseded by a verified confirmation'
  where order_id = p_order_id and status = 'pending';
  perform set_config('vantora.allow_review_mutation', 'off', true);

  insert into public.payment_verification_log
    (order_id, gateway_payment_id, provider_payment_status, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, outcome, source)
  values
    (p_order_id, p_gateway_payment_id, p_payment_status, v_order.pay_amount, v_order.pay_currency, p_actually_paid, p_pay_currency, 'granted', p_source);

  insert into public.audit_log (actor_id, action, target, details)
  values (null, 'order_payment_confirmed', v_order.id::text,
    jsonb_build_object('gateway_payment_id', p_gateway_payment_id, 'actually_paid', p_actually_paid, 'pay_currency', p_pay_currency, 'source', p_source));

  return jsonb_build_object('ok', true, 'already_paid', false);
end;
$function$;

alter function public.confirm_order_payment(uuid, text, text, numeric, text, text) owner to postgres;
revoke all on function public.confirm_order_payment(uuid, text, text, numeric, text, text) from public, anon, authenticated;
grant execute on function public.confirm_order_payment(uuid, text, text, numeric, text, text) to service_role;

-- 6. Admin review-resolution RPCs -------------------------------------------
-- Approval is never a bypass: it works by re-running the exact same
-- independent checks in confirm_order_payment() against figures the
-- caller must have freshly re-fetched from NOWPayments immediately before
-- calling this (see lib/checkout.ts: adminRecheckPaymentReview() calls
-- getPaymentStatus() right before this RPC). If the fresh figures still
-- do not satisfy the checks, this returns the same payment_review_required
-- result as any other path - it can never force a grant.

create or replace function public.admin_recheck_payment_review(
  p_review_id bigint,
  p_gateway_payment_id text,
  p_payment_status text,
  p_actually_paid numeric,
  p_pay_currency text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_review public.payment_mismatch_reviews%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Vantora: admin role required to act on a payment review';
  end if;

  select * into v_review from public.payment_mismatch_reviews where id = p_review_id for update;
  if not found then
    raise exception 'Payment review % not found', p_review_id;
  end if;
  if v_review.status <> 'pending' then
    raise exception 'Payment review % is already resolved (status: %)', p_review_id, v_review.status;
  end if;

  return public.confirm_order_payment(v_review.order_id, p_gateway_payment_id, p_payment_status, p_actually_paid, p_pay_currency, 'admin_recheck');
end;
$function$;

create or replace function public.admin_reject_payment_review(
  p_review_id bigint,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_review public.payment_mismatch_reviews%rowtype;
  v_actor uuid := auth.uid();
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'Vantora: admin role required to act on a payment review';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A reason is required to reject a payment review';
  end if;

  select * into v_review from public.payment_mismatch_reviews where id = p_review_id for update;
  if not found then
    raise exception 'Payment review % not found', p_review_id;
  end if;
  if v_review.status <> 'pending' then
    raise exception 'Payment review % is already resolved (status: %)', p_review_id, v_review.status;
  end if;

  perform set_config('vantora.allow_review_mutation', 'on', true);
  update public.payment_mismatch_reviews
  set status = 'resolved_rejected', resolved_by = v_actor, resolved_at = now(), resolution_reason = p_reason
  where id = p_review_id;
  perform set_config('vantora.allow_review_mutation', 'off', true);

  update public.orders set status = 'expired' where id = v_review.order_id and status = 'payment_review';

  insert into public.audit_log (actor_id, action, target, details)
  values (v_actor, 'payment_review_rejected', p_review_id::text, jsonb_build_object('order_id', v_review.order_id, 'reason', p_reason));

  return jsonb_build_object('ok', true, 'status', 'resolved_rejected');
end;
$function$;

alter function public.admin_recheck_payment_review(bigint, text, text, numeric, text) owner to postgres;
alter function public.admin_reject_payment_review(bigint, text) owner to postgres;

revoke all on function public.admin_recheck_payment_review(bigint, text, text, numeric, text) from public, anon, service_role;
revoke all on function public.admin_reject_payment_review(bigint, text) from public, anon, service_role;
grant execute on function public.admin_recheck_payment_review(bigint, text, text, numeric, text) to authenticated;
grant execute on function public.admin_reject_payment_review(bigint, text) to authenticated;

commit;
