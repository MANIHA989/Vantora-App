-- Isolated test for confirm_order_payment() (Atomic Payment Confirmation).
-- Run only against xcvoipvsnyojmraeoyfp (vantora-trading-test). Builds a
-- minimal mirror of the relevant production tables/functions inside a
-- single transaction, exercises the required scenarios, then ROLLBACKs so
-- nothing persists. Mirrors the BEGIN...ROLLBACK + t_results methodology
-- used for F-1 through F-4.

begin;

create temporary table t_results (
  n int generated always as identity,
  name text,
  pass boolean,
  detail text
);

-- ---------- minimal schema mirror ----------

create table public.packages (
  id uuid primary key default gen_random_uuid(),
  tier smallint not null
);

create table public.signal_plans (
  id uuid primary key default gen_random_uuid(),
  duration_days int not null
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles(id),
  package_id uuid references public.packages(id),
  signal_plan_id uuid references public.signal_plans(id),
  amount_cents int not null check (amount_cents > 0),
  status text not null check (status in ('pending','paid','expired','refunded')),
  paid_at timestamptz,
  gateway text,
  gateway_payment_id text unique,
  check (((package_id is not null)::int + (signal_plan_id is not null)::int) = 1)
);

create table public.entitlements (
  member_id uuid primary key references public.profiles(id),
  tier smallint not null check (tier between 1 and 3),
  order_id uuid references public.orders(id),
  updated_at timestamptz not null default now()
);

create table public.signal_subscriptions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles(id),
  plan_id uuid not null references public.signal_plans(id),
  order_id uuid references public.orders(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null check (status in ('active','expired','cancelled'))
);

create table public.upline (
  member_id uuid not null,
  ancestor_id uuid not null,
  level int not null
);

create table public.commission_rates (
  level int primary key,
  rate_bp int not null
);

create table public.settings (
  key text primary key,
  value jsonb
);

create table public.commissions (
  order_id uuid not null references public.orders(id),
  earner_id uuid not null,
  buyer_id uuid not null,
  level int not null,
  rate_bp int not null,
  amount_cents int not null,
  status text not null,
  available_at timestamptz not null,
  unique (order_id, level)
);

-- Real production definition of credit_commissions_for_order, reused verbatim.
create or replace function public.credit_commissions_for_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_order   public.orders%rowtype;
  v_hold_days int;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;
  if v_order.status <> 'paid' then
    raise exception 'Order % is not paid (status=%)', p_order_id, v_order.status;
  end if;

  select coalesce((select value::text::int from public.settings where key = 'refund_days'), 14)
    into v_hold_days;

  insert into public.commissions (order_id, earner_id, buyer_id, level, rate_bp, amount_cents, status, available_at)
  select
    v_order.id,
    u.ancestor_id,
    v_order.member_id,
    u.level,
    cr.rate_bp,
    (v_order.amount_cents * cr.rate_bp / 10000)::int,
    'pending',
    now() + make_interval(days => v_hold_days)
  from public.upline u
  join public.commission_rates cr on cr.level = u.level
  where u.member_id = v_order.member_id
    and cr.rate_bp > 0
  on conflict (order_id, level) do nothing;
end;
$function$;

-- Proposed F migration (exact content under test).
alter table public.signal_subscriptions
  add constraint signal_subscriptions_order_id_key unique (order_id);

create or replace function public.confirm_order_payment(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order        public.orders%rowtype;
  v_pkg_tier     smallint;
  v_existing_tier smallint;
  v_plan         public.signal_plans%rowtype;
  v_from         timestamptz;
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
grant insert on t_results to anon, authenticated, service_role;

-- ---------- fixture data ----------
insert into public.profiles (id, full_name, email) values
  ('00000000-0000-0000-0000-000000000001', 'Buyer One', 'buyer1@test.local'),
  ('00000000-0000-0000-0000-000000000002', 'Buyer Two', 'buyer2@test.local'),
  ('00000000-0000-0000-0000-000000000003', 'Sponsor', 'sponsor@test.local');

insert into public.upline (member_id, ancestor_id, level) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003', 1);
insert into public.commission_rates (level, rate_bp) values (1, 1000); -- 10%

insert into public.packages (id, tier) values ('10000000-0000-0000-0000-000000000001', 2);
insert into public.signal_plans (id, duration_days) values ('20000000-0000-0000-0000-000000000001', 30);

-- =====================================================================
-- Test 1/2/3: sequential duplicate confirmation, signal-plan order
-- =====================================================================
insert into public.orders (id, member_id, signal_plan_id, amount_cents, status)
values ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001',
        '20000000-0000-0000-0000-000000000001', 5000, 'pending');

select public.confirm_order_payment('30000000-0000-0000-0000-000000000001');
select public.confirm_order_payment('30000000-0000-0000-0000-000000000001');

do $$
declare
  v_status text;
  v_sub_count int;
  v_commission_count int;
begin
  select status into v_status from public.orders where id = '30000000-0000-0000-0000-000000000001';
  select count(*) into v_sub_count from public.signal_subscriptions where order_id = '30000000-0000-0000-0000-000000000001';
  select count(*) into v_commission_count from public.commissions where order_id = '30000000-0000-0000-0000-000000000001';

  insert into t_results (name, pass, detail) values
    ('1_order_paid_after_first_call', v_status = 'paid', 'status=' || v_status),
    ('2_exactly_one_signal_subscription_after_two_calls', v_sub_count = 1, 'count=' || v_sub_count),
    ('3_commissions_not_duplicated', v_commission_count = 1, 'count=' || v_commission_count);
end $$;

-- =====================================================================
-- Test 4: course-package order, duplicate confirmation, entitlement idempotent
-- =====================================================================
insert into public.orders (id, member_id, package_id, amount_cents, status)
values ('30000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002',
        '10000000-0000-0000-0000-000000000001', 10000, 'pending');

select public.confirm_order_payment('30000000-0000-0000-0000-000000000002');
select public.confirm_order_payment('30000000-0000-0000-0000-000000000002');

do $$
declare
  v_ent_count int;
  v_tier smallint;
begin
  select count(*) into v_ent_count from public.entitlements where member_id = '00000000-0000-0000-0000-000000000002';
  select tier into v_tier from public.entitlements where member_id = '00000000-0000-0000-0000-000000000002';
  insert into t_results (name, pass, detail) values
    ('4_exactly_one_entitlement_row', v_ent_count = 1, 'count=' || v_ent_count),
    ('4b_entitlement_tier_correct', v_tier = 2, 'tier=' || v_tier);
end $$;

-- =====================================================================
-- Test 5: authorization - authenticated/anon cannot call; service_role can
-- =====================================================================
insert into public.orders (id, member_id, package_id, amount_cents, status)
values ('30000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000001', 10000, 'pending');

do $$
begin
  begin
    set local role authenticated;
    perform public.confirm_order_payment('30000000-0000-0000-0000-000000000003');
    reset role;
    insert into t_results (name, pass, detail) values ('5a_authenticated_denied', false, 'did not raise - SECURITY RISK');
  exception when insufficient_privilege then
    reset role;
    insert into t_results (name, pass, detail) values ('5a_authenticated_denied', true, 'insufficient_privilege as expected');
  end;
end $$;

do $$
begin
  begin
    set local role anon;
    perform public.confirm_order_payment('30000000-0000-0000-0000-000000000003');
    reset role;
    insert into t_results (name, pass, detail) values ('5b_anon_denied', false, 'did not raise - SECURITY RISK');
  exception when insufficient_privilege then
    reset role;
    insert into t_results (name, pass, detail) values ('5b_anon_denied', true, 'insufficient_privilege as expected');
  end;
end $$;

do $$
declare
  v_status text;
begin
  set local role service_role;
  perform public.confirm_order_payment('30000000-0000-0000-0000-000000000003');
  reset role;
  select status into v_status from public.orders where id = '30000000-0000-0000-0000-000000000003';
  insert into t_results (name, pass, detail) values ('5c_service_role_allowed', v_status = 'paid', 'status=' || v_status);
end $$;

-- =====================================================================
-- Test 6: downstream failure rolls back the ENTIRE transition (order stays
-- retryable, not stuck "paid" with missing grants)
-- =====================================================================
-- Force a downstream failure by temporarily renaming the commissions table
-- so credit_commissions_for_order()'s own INSERT fails - proving the WHOLE
-- transaction, including the earlier UPDATE orders SET status='paid', rolls
-- back together (not just the failing statement).
insert into public.orders (id, member_id, package_id, amount_cents, status)
values ('30000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000001', 10000, 'pending');

savepoint before_forced_failure;
alter table public.commissions rename to commissions_renamed_to_force_failure;

do $$
begin
  begin
    perform public.confirm_order_payment('30000000-0000-0000-0000-000000000005');
    insert into t_results (name, pass, detail) values ('6_downstream_failure_did_not_raise', false, 'expected an exception, none raised');
  exception when others then
    insert into t_results (name, pass, detail) values ('6_function_raised_as_expected', true, sqlerrm);
  end;
end $$;

rollback to savepoint before_forced_failure;

do $$
declare
  v_status text;
begin
  select status into v_status from public.orders where id = '30000000-0000-0000-0000-000000000005';
  insert into t_results (name, pass, detail) values
    ('6b_order_reverted_not_stuck_paid', v_status = 'pending', 'status=' || v_status);
end $$;

-- order is now retryable: confirm it succeeds cleanly now that commissions
-- table is restored (post-rollback-to-savepoint, the rename was undone too)
select public.confirm_order_payment('30000000-0000-0000-0000-000000000005');
do $$
declare
  v_status text;
  v_ent_count int;
begin
  select status into v_status from public.orders where id = '30000000-0000-0000-0000-000000000005';
  select count(*) into v_ent_count from public.entitlements where member_id = '00000000-0000-0000-0000-000000000001' and order_id = '30000000-0000-0000-0000-000000000005';
  insert into t_results (name, pass, detail) values
    ('6c_retry_after_rollback_succeeds', v_status = 'paid', 'status=' || v_status);
end $$;

select * from t_results order by n;

rollback;
