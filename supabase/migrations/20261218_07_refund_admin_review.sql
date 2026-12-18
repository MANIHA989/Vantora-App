-- Implements the approved business policy for refunded orders with
-- already-released commissions (requested 2026-12-18, following
-- 20261218_06_order_refund_commission_reversal.sql):
--   1. Pending commissions are reversed automatically (already done by
--      process_order_refund() - unchanged here).
--   2. Already-released ('available') commissions are NEVER automatically
--      deducted - they are flagged for admin review instead.
--   3. Already-withdrawn amounts are NEVER clawed back - they require a
--      separate, manual recovery decision; this migration only records
--      that such a decision is needed, it never acts on it.
--
-- commission_refund_reviews is an append-friendly audit table: one row is
-- created per already-'available' commission the moment process_order_refund()
-- detects it on a refund (never deleted, never silently rewritten - the
-- only mutation allowed is the one-time review-decision update in part 3
-- below, and even that never touches amount_cents, commission_id, or any
-- other original-record field). The underlying commissions and ledger rows
-- themselves are never touched by any of this - this table only ever
-- *points at* them for admin review.
--
-- Known, deliberate limitation (documented rather than quietly papered
-- over): money in `ledger` is fungible - a member's balance is a single
-- running sum, and there is no column anywhere that ties a specific
-- withdrawal back to the specific commission that funded it. So this
-- table cannot *definitively* say "this exact commission was withdrawn."
-- What it records instead is the member's current ledger balance at the
-- moment the refund was detected, and a derived best-effort signal
-- (`likely_still_in_balance`): true if that balance was still >= the
-- commission amount at that moment, meaning the funds were (at least
-- nominally) still sitting in the member's spendable balance and had not
-- yet been reserved/spent by a withdrawal; false means the member's
-- balance could no longer cover it, implying at least some of it is very
-- likely already withdrawn (or spent down by something else since). This
-- is surfaced to the admin as a labeled approximation, not asserted as
-- fact - the admin still makes the call.

create table public.commission_refund_reviews (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id),
  commission_id uuid not null references public.commissions(id),
  member_id uuid not null references public.profiles(id),
  commission_level smallint not null,
  amount_cents integer not null check (amount_cents >= 0),
  refunded_at timestamptz not null,
  member_balance_cents_at_detection bigint not null,
  likely_still_in_balance boolean not null,
  detected_at timestamptz not null default now(),
  status text not null default 'pending_review' check (status in ('pending_review', 'reviewed')),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  decision text,
  reason text,
  -- One review row per (order, commission) pair - process_order_refund()
  -- is idempotent and must never create a second row for a refund IPN
  -- retry on the same order.
  unique (order_id, commission_id),
  constraint reviewed_fields_consistent check (
    (status = 'pending_review' and reviewed_by is null and reviewed_at is null and decision is null and reason is null)
    or
    (status = 'reviewed' and reviewed_by is not null and reviewed_at is not null and decision is not null and reason is not null)
  )
);

create index commission_refund_reviews_status_idx on public.commission_refund_reviews (status, detected_at);
create index commission_refund_reviews_order_idx on public.commission_refund_reviews (order_id);

alter table public.commission_refund_reviews enable row level security;
-- Deliberately NO policies for anon/authenticated - same pattern as
-- payment_mismatch_reviews. All access goes through server actions using
-- the service-role client, gated by requireAdmin() in application code.
-- This is what keeps the data invisible to ordinary members (point 2 of
-- the task: "Do not expose this information to ordinary members").

revoke all on public.commission_refund_reviews from anon, authenticated;
grant select, update on public.commission_refund_reviews to service_role;
-- Only process_order_refund() (below) inserts rows - never a direct
-- application insert - so service_role gets select/update only, not
-- insert/delete. Nothing should ever delete a review row.

-- -----------------------------------------------------------------------
-- process_order_refund(): extended to record a review row for every
-- already-'available' commission it finds, instead of only counting them.
-- Everything from 20261218_06 is unchanged except this addition; the
-- reversal of 'pending' commissions and the idempotent already-refunded
-- short-circuit are identical.
-- -----------------------------------------------------------------------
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
  v_reviews_created_count int := 0;
begin
  select id, member_id, status, refunded_at
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if v_order.status = 'refunded' then
    return jsonb_build_object('ok', true, 'already_refunded', true, 'reversed_count', 0, 'already_released_count', 0, 'reviews_created_count', 0);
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

  -- One review row per already-released commission on this order, each
  -- snapshotting that earner's current ledger balance at this moment.
  -- ON CONFLICT DO NOTHING makes this safe against a (shouldn't-happen,
  -- but defense-in-depth) re-entrant call on the same order: the earlier
  -- `status = 'refunded'` short-circuit above is the primary idempotency
  -- guard, this is a second, independent one at the data layer.
  insert into public.commission_refund_reviews
    (order_id, commission_id, member_id, commission_level, amount_cents, refunded_at, member_balance_cents_at_detection, likely_still_in_balance)
  select
    c.order_id,
    c.id,
    c.earner_id,
    c.level,
    c.amount_cents,
    now(),
    coalesce((select sum(l.amount_cents) from public.ledger l where l.member_id = c.earner_id), 0),
    coalesce((select sum(l.amount_cents) from public.ledger l where l.member_id = c.earner_id), 0) >= c.amount_cents
  from public.commissions c
  where c.order_id = p_order_id
    and c.status = 'available'
  on conflict (order_id, commission_id) do nothing;
  get diagnostics v_reviews_created_count = row_count;

  return jsonb_build_object(
    'ok', true,
    'already_refunded', false,
    'reversed_count', v_reversed_count,
    'already_released_count', v_already_released_count,
    'reviews_created_count', v_reviews_created_count
  );
end;
$$;

revoke all on function public.process_order_refund(uuid) from public;
revoke all on function public.process_order_refund(uuid) from anon, authenticated;
grant execute on function public.process_order_refund(uuid) to service_role;

-- -----------------------------------------------------------------------
-- record_commission_refund_review(): the one allowed mutation of a review
-- row - an admin recording their decision. Never touches amount_cents,
-- commissions, ledger, or any balance. Grants to `authenticated` with an
-- internal is_admin() check (same two-layer pattern as
-- admin_recheck_payment_review() / admin_reject_payment_review() in
-- 20261213_12_payment_verification_hardening.sql) so this is callable
-- through the session-bound client, not just the service-role client -
-- RLS/auth.uid() stays a real second layer under the is_admin() check,
-- and a non-admin authenticated call is rejected by is_admin() even
-- though the table itself has no policies granting authenticated access.
create or replace function public.record_commission_refund_review(
  p_review_id bigint,
  p_decision text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_review record;
  v_clean_decision text := nullif(trim(p_decision), '');
  v_clean_reason text := nullif(trim(p_reason), '');
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  if v_clean_decision is null then
    return jsonb_build_object('ok', false, 'error', 'decision_required');
  end if;
  if v_clean_reason is null then
    return jsonb_build_object('ok', false, 'error', 'reason_required');
  end if;

  select id, status, order_id, commission_id, member_id, amount_cents
  into v_review
  from public.commission_refund_reviews
  where id = p_review_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'review_not_found');
  end if;

  if v_review.status = 'reviewed' then
    return jsonb_build_object('ok', false, 'error', 'already_reviewed');
  end if;

  update public.commission_refund_reviews
  set status = 'reviewed',
      reviewed_by = v_actor,
      reviewed_at = now(),
      decision = v_clean_decision,
      reason = v_clean_reason
  where id = p_review_id;

  -- Append-only audit trail of the decision itself, independent of the
  -- review row's own (single, allowed) mutation above - so even if the
  -- review row were ever inspected or exported mid-flight, there is a
  -- separate, immutable record of who decided what and when.
  insert into public.audit_log (actor_id, action, target, details)
  values (
    v_actor,
    'commission_refund_review_decided',
    p_review_id::text,
    jsonb_build_object(
      'order_id', v_review.order_id,
      'commission_id', v_review.commission_id,
      'member_id', v_review.member_id,
      'amount_cents', v_review.amount_cents,
      'decision', v_clean_decision,
      'reason', v_clean_reason
    )
  );

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.record_commission_refund_review(bigint, text, text) from public;
revoke all on function public.record_commission_refund_review(bigint, text, text) from anon;
grant execute on function public.record_commission_refund_review(bigint, text, text) to authenticated, service_role;
