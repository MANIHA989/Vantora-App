-- Rollback for 20261213_12_payment_verification_hardening.sql
--
-- Safe only if no real payment-mismatch-review records have been created
-- yet. The guard below enforces this itself and refuses to run if any row
-- exists in payment_mismatch_reviews or payment_verification_log, since
-- those would be real audit/review history that this script would
-- otherwise irreversibly destroy. There is deliberately no override flag.
--
-- Also refuses if any order currently has status = 'payment_review': that
-- status value would no longer be permitted by the restored, narrower
-- orders_status_check, and silently reverting the constraint underneath
-- a row that depends on it would leave the row in a state the restored
-- constraint rejects outright (a check constraint add would simply fail,
-- which is actually the safe behavior - but this guard surfaces the real
-- reason up front instead of a confusing "constraint violation" from
-- further down the script).

begin;

do $$
declare
  v_row_count bigint;
  v_review_orders bigint;
begin
  select
    (select count(*) from public.payment_mismatch_reviews)
    + (select count(*) from public.payment_verification_log)
  into v_row_count;

  if v_row_count > 0 then
    raise exception
      'REFUSING TO ROLL BACK: % row(s) exist across payment_mismatch_reviews and payment_verification_log. Dropping these tables now would irreversibly destroy real payment-review and verification-audit history. This rollback is only safe on a database where this migration was applied but never used for a real payment. If real records now exist, use a forward-fix migration instead.',
      v_row_count;
  end if;

  select count(*) into v_review_orders from public.orders where status = 'payment_review';
  if v_review_orders > 0 then
    raise exception
      'REFUSING TO ROLL BACK: % order(s) currently have status = payment_review, which the restored orders_status_check would no longer permit. Resolve those orders (grant or reject) before rolling back.',
      v_review_orders;
  end if;
end;
$$;

drop function if exists public.admin_reject_payment_review(bigint, text);
drop function if exists public.admin_recheck_payment_review(bigint, text, text, numeric, text);
drop function if exists public.confirm_order_payment(uuid, text, text, numeric, text, text);

drop table if exists public.payment_mismatch_reviews;
drop table if exists public.payment_verification_log;

drop function if exists public.trg_payment_mismatch_reviews_guard();

alter table public.orders
  drop constraint if exists orders_status_check;

alter table public.orders
  add constraint orders_status_check
  check (status = any (array['pending', 'paid', 'expired', 'refunded']));

-- Restore migration 07's original confirm_order_payment(uuid) signature
-- and body so the application can run against the pre-hardening schema if
-- this rollback is ever genuinely needed.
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

commit;
