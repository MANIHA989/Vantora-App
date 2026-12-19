-- FOUNDATIONAL SCHEMA BASELINE - recovered from Production, 2026-12-18.
--
-- WHAT THIS IS
-- ------------
-- Production (diqotofdbxpjdnhwnrbx) was set up before this repository's
-- migration history began. 23 tables, 1 view, 12 functions and their
-- triggers, RLS policies and grants have existed in Production the whole
-- time but were never captured as a migration file anywhere - every later
-- migration (20261208_01 onward) assumes they already exist. This file
-- closes that gap.
--
-- METHOD (read-only against Production throughout; nothing applied there)
-- -------------------------------------------------------------------
-- Every object below was reconstructed from direct inspection of
-- Production's live catalogs on 2026-12-18:
--   - pg_attribute / pg_attrdef for every column, type, default, identity
--   - pg_constraint (pg_get_constraintdef) for every PK/FK/UNIQUE/CHECK
--   - pg_indexes for every index not already backed by a constraint
--   - pg_proc (pg_get_functiondef) for every function body, verbatim
--   - pg_trigger (pg_get_triggerdef) for every trigger, verbatim
--   - pg_policies for every RLS policy's exact qual/with_check expression
--   - information_schema.role_table_grants and has_function_privilege()
--     for every table and function grant
--   - pg_get_viewdef() for the one view (lesson_catalog)
-- No SQL in this file was invented, guessed, or reconstructed from memory.
-- Every statement reproduces something read back from Production's own
-- catalogs in this round. No customer data, credentials, secrets or
-- private information was retrieved or is included - this is schema only.
--
-- REVIEW FIX (2026-12-18, post-commit review): the 10 auto-incrementing id
-- columns (packages, signal_plans, modules, lessons, ledger, pool_periods,
-- signal_subscriptions, signals, audit_log, webhook_events) use
-- smallserial/serial/bigserial, matching Production's actual
-- attidentity='' + nextval()-default columns exactly - confirmed via
-- pg_attribute. The original draft used `generated always as identity`,
-- which is NOT equivalent: SQL-standard identity columns reject an
-- explicit id value on INSERT unless the statement uses OVERRIDING SYSTEM
-- VALUE, where Production's serial-style columns accept one freely (this
-- matters for seed data, data migrations, and restores that specify ids).
-- webhook_events' three-column UNIQUE constraint is now named explicitly
-- (webhook_events_unique_event) to match Production's actual constraint
-- name, rather than relying on Postgres's auto-generated name.
--
-- SCOPE - INCLUDED (23 tables + 1 view + 12 functions + 3 triggers)
-- -------------------------------------------------------------
-- Tables: profiles, upline, commission_rates, packages, signal_plans,
--   orders, commissions, entitlements, ledger, withdrawals, modules,
--   lessons, lesson_progress, ranks, member_ranks, pools, pool_periods,
--   pool_payouts, signal_subscriptions, signals, audit_log,
--   webhook_events, settings.
-- View: lesson_catalog.
-- Functions: is_admin, my_tier, new_referral_code, handle_new_user,
--   my_balance, my_team, my_rank, credit_commissions_for_order,
--   request_withdrawal, member_sales_cents, guard_profile_update,
--   guard_profiles_privileged_columns.
-- Triggers: on_auth_user_created (auth.users -> handle_new_user),
--   profiles_guard (profiles -> guard_profile_update),
--   trg_guard_profiles_privileged_columns
--   (profiles -> guard_profiles_privileged_columns).
--
-- SCOPE - EXCLUDED, DELIBERATELY
-- ------------------------------
-- - notifications and every trading_* table, plus their trg_notify_*
--   functions/triggers: already fully captured in committed migrations
--   (20261213_01_notifications.sql and the trading-ledger/principal-
--   return/pnl migrations from 20261208 onward). Recreating them here
--   would duplicate what those files already do.
-- - payment_mismatch_reviews, payment_verification_log,
--   pool_carry_forward_log, rate_limit_buckets, system_events: likewise
--   already captured in their own committed migrations.
-- - The 31 foreign-key-column indexes and the 16 scalar-subquery RLS
--   policy rewrites: already captured in
--   20261218_03_fk_performance_indexes.sql and
--   20261218_04_rls_perf_scalar_subqueries.sql (this round's earlier
--   work). This file adds only the handful of indexes NOT in that list
--   (see the INDEXES section below) to avoid any duplicate-object error
--   when migrations are applied in order.
-- - auth.users itself, Supabase Auth, Storage, Realtime and their
--   schemas/tables/triggers: these are provisioned and owned by the
--   Supabase platform when a project is created, not by application
--   migrations. A fresh Supabase project (via `supabase projects create`
--   / the dashboard) already has them; this file must never attempt to
--   create or alter anything in auth.*, storage.*, or realtime.*.
-- - Extensions (pgcrypto, uuid-ossp, pg_stat_statements, supabase_vault,
--   plpgsql): all five are enabled on Production and are standard
--   Supabase-provisioned extensions present on any new Supabase project
--   by default or enabled once via the dashboard/CLI - not recreated
--   here. gen_random_uuid(), used as a default below, requires pgcrypto
--   (or PostgreSQL 13+'s built-in equivalent) to already be enabled;
--   Supabase projects have this out of the box.
-- - All customer/member data. Zero rows are included or implied anywhere
--   in this file.
--
-- ORDER AND DEPENDENCIES
-- -----------------------
-- Tables are created in dependency order (profiles first, since nearly
-- everything references it via FK; a table that references another
-- table always appears after it). Functions are created after every
-- table they reference, since `language sql` function bodies are
-- validated against existing relations at CREATE TIME, not deferred to
-- first call. Triggers are created last, after both their function and
-- their table exist. RLS is enabled and policies are created after
-- is_admin()/my_tier() exist, since several policies call them. Grants
-- are applied last.
--
-- This file is intended to be the FIRST migration applied to a genuinely
-- empty Supabase project's public schema (immediately after the project
-- itself is provisioned, before any other file in this repository). It
-- is NOT intended to be applied to Production (which already has all of
-- this) or, in its current form, to the already-bootstrapped isolated
-- test project (which also already has it, via its own differently-named
-- catch-up migrations) - see the validation notes in
-- docs/production-baseline-2026-12-18.md for how it was actually tested.

-- =====================================================================
-- TABLES
-- =====================================================================

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null,
  referral_code text not null unique,
  sponsor_id uuid references public.profiles(id),
  trc20_wallet text,
  wallet_updated_at timestamptz,
  role text not null default 'member' check (role in ('member','admin')),
  created_at timestamptz not null default now(),
  constraint no_self_sponsor check (sponsor_id is null or sponsor_id <> id)
);
create index profiles_sponsor_idx on public.profiles(sponsor_id);

create table public.upline (
  member_id uuid not null references public.profiles(id) on delete cascade,
  ancestor_id uuid not null references public.profiles(id) on delete cascade,
  level smallint not null check (level >= 1 and level <= 7),
  primary key (member_id, level),
  unique (member_id, ancestor_id)
);
create index upline_ancestor_idx on public.upline(ancestor_id, level);

create table public.commission_rates (
  level smallint primary key check (level >= 1 and level <= 7),
  rate_bp integer not null check (rate_bp >= 0 and rate_bp <= 10000)
);

create table public.packages (
  id smallserial primary key,
  slug text not null unique,
  name text not null,
  tier smallint not null unique check (tier >= 1 and tier <= 3),
  price_cents integer not null check (price_cents > 0),
  active boolean not null default true
);

create table public.signal_plans (
  id smallserial primary key,
  slug text not null unique,
  name text not null,
  price_cents integer not null check (price_cents > 0),
  duration_days smallint not null check (duration_days > 0),
  active boolean not null default true
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles(id),
  package_id smallint references public.packages(id),
  amount_cents integer not null check (amount_cents > 0),
  upgrade_from_tier smallint,
  status text not null default 'pending' check (status in ('pending','paid','expired','refunded','payment_review')),
  gateway text not null default 'nowpayments',
  gateway_payment_id text unique,
  pay_address text,
  pay_amount numeric(20,6),
  pay_currency text,
  tx_hash text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  refundable_until timestamptz,
  refunded_at timestamptz,
  signal_plan_id smallint references public.signal_plans(id),
  constraint orders_exactly_one_product check (((package_id is not null)::int + (signal_plan_id is not null)::int) = 1)
);
create index orders_member_idx on public.orders(member_id, created_at desc);
create index orders_paid_idx on public.orders(status, paid_at);

create table public.commissions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  earner_id uuid not null references public.profiles(id),
  buyer_id uuid not null references public.profiles(id),
  level smallint not null check (level >= 1 and level <= 7),
  rate_bp integer not null,
  amount_cents integer not null check (amount_cents >= 0),
  status text not null default 'pending' check (status in ('pending','available','reversed')),
  available_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (order_id, level)
);
create index commissions_due_idx on public.commissions(status, available_at);
create index commissions_earner_idx on public.commissions(earner_id, created_at desc);

create table public.entitlements (
  member_id uuid primary key references public.profiles(id) on delete cascade,
  tier smallint not null check (tier >= 1 and tier <= 3),
  order_id uuid references public.orders(id),
  updated_at timestamptz not null default now()
);

create table public.ledger (
  id bigserial primary key,
  member_id uuid not null references public.profiles(id),
  type text not null check (type in ('commission','rank_reward','pool_share','withdrawal','reversal','adjustment','trading_pnl')),
  amount_cents integer not null check (amount_cents <> 0),
  ref_id text,
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index ledger_member_idx on public.ledger(member_id, created_at desc);

create table public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles(id),
  amount_cents integer not null check (amount_cents > 0),
  wallet text not null,
  status text not null default 'requested' check (status in ('requested','approved','sent','rejected')),
  ledger_id bigint references public.ledger(id),
  tx_hash text,
  reason text,
  processed_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index withdrawals_status_idx on public.withdrawals(status, created_at);

create table public.modules (
  id smallserial primary key,
  number smallint not null unique,
  title text not null,
  tier smallint not null check (tier >= 1 and tier <= 3),
  intro text
);

create table public.lessons (
  id smallserial primary key,
  module_id smallint not null references public.modules(id),
  code text not null unique,
  position smallint not null,
  title text not null,
  minutes smallint not null default 6,
  is_free boolean not null default false,
  body_markdown text not null,
  takeaway text not null default '',
  quiz jsonb not null default '[]'::jsonb,
  unique (module_id, position)
);

create table public.lesson_progress (
  member_id uuid not null references public.profiles(id) on delete cascade,
  lesson_id smallint not null references public.lessons(id),
  opened_at timestamptz not null default now(),
  completed_at timestamptz,
  quiz_score smallint,
  primary key (member_id, lesson_id)
);
create index idx_lesson_progress_lesson_id on public.lesson_progress(lesson_id);

create table public.ranks (
  id smallint primary key,
  name text not null unique,
  monthly_target_cents bigint not null,
  reward_cents integer not null
);

create table public.member_ranks (
  member_id uuid not null references public.profiles(id),
  rank_id smallint not null references public.ranks(id),
  period date not null,
  reward_ledger_id bigint references public.ledger(id),
  primary key (member_id, rank_id)
);

create table public.pools (
  id smallint primary key,
  monthly_target_cents bigint not null,
  share_bp integer not null default 100,
  carry_forward_cents bigint not null default 0
);

create table public.pool_periods (
  id serial primary key,
  period_start date not null,
  period_end date not null,
  net_profit_cents bigint not null check (net_profit_cents >= 0),
  status text not null default 'draft' check (status in ('draft','approved')),
  approved_by uuid references public.profiles(id),
  approved_at timestamptz,
  unique (period_start, period_end)
);

create table public.pool_payouts (
  period_id integer not null references public.pool_periods(id),
  pool_id smallint not null references public.pools(id),
  member_id uuid not null references public.profiles(id),
  amount_cents integer not null,
  ledger_id bigint references public.ledger(id),
  primary key (period_id, pool_id, member_id)
);

create table public.signal_subscriptions (
  id bigserial primary key,
  member_id uuid not null references public.profiles(id),
  plan_id smallint not null references public.signal_plans(id),
  order_id uuid unique references public.orders(id),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  status text not null default 'active' check (status in ('active','expired','cancelled'))
);
create index signal_subs_member_idx on public.signal_subscriptions(member_id, ends_at desc);

create table public.signals (
  id bigserial primary key,
  pair text not null,
  direction text not null check (direction in ('long','short')),
  entry text not null,
  stop_loss text not null,
  target text not null,
  notes text not null default '',
  status text not null default 'open' check (status in ('open','hit_target','stopped_out','closed')),
  posted_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index idx_signals_posted_by on public.signals(posted_by);
create index signals_created_idx on public.signals(created_at desc);

create table public.audit_log (
  id bigserial primary key,
  actor_id uuid references public.profiles(id),
  action text not null,
  target text,
  details jsonb,
  created_at timestamptz not null default now()
);

create table public.webhook_events (
  id bigserial primary key,
  gateway text not null,
  gateway_payment_id text,
  status text,
  payload jsonb not null,
  signature_ok boolean not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  constraint webhook_events_unique_event unique (gateway, gateway_payment_id, status)
);
create index webhook_payment_idx on public.webhook_events(gateway_payment_id);

create table public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- =====================================================================
-- VIEW
-- =====================================================================

create view public.lesson_catalog as
select l.id, l.code, l.position, l.title, l.minutes, l.is_free,
       m.id as module_id, m.number as module_number, m.title as module_title, m.tier
from public.lessons l
join public.modules m on m.id = l.module_id;

-- =====================================================================
-- FUNCTIONS (created after every table/view they reference)
-- =====================================================================

create or replace function public.is_admin()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$function$;

create or replace function public.my_tier()
 returns smallint
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce((select tier from public.entitlements where member_id = auth.uid()), 0)::smallint;
$function$;

create or replace function public.new_referral_code()
 returns text
 language plpgsql
 set search_path to 'public'
as $function$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  code text;
begin
  loop
    code := '';
    for i in 1..6 loop
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.profiles where referral_code = code);
  end loop;
  return code;
end;
$function$;

create or replace function public.handle_new_user()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_sponsor uuid;
  v_code    text := upper(trim(coalesce(new.raw_user_meta_data ->> 'referral_code', '')));
begin
  if v_code <> '' then
    select id into v_sponsor from public.profiles where referral_code = v_code;
  end if;

  insert into public.profiles (id, full_name, email, referral_code, sponsor_id)
  values (
    new.id,
    left(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 120),
    new.email,
    public.new_referral_code(),
    v_sponsor
  );

  if v_sponsor is not null then
    -- sponsor = level 1, sponsor's level 1..6 become levels 2..7
    insert into public.upline (member_id, ancestor_id, level)
    select new.id, v_sponsor, 1
    union all
    select new.id, u.ancestor_id, u.level + 1
    from public.upline u
    where u.member_id = v_sponsor and u.level <= 6;
  end if;

  return new;
end;
$function$;

create or replace function public.my_balance()
 returns table(available_cents bigint, pending_cents bigint)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select
    coalesce((select sum(amount_cents) from public.ledger where member_id = auth.uid()), 0)::bigint,
    coalesce((select sum(amount_cents) from public.commissions where earner_id = auth.uid() and status = 'pending'), 0)::bigint;
$function$;

create or replace function public.my_team()
 returns table(level smallint, full_name text, joined_at timestamptz, tier smallint)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select u.level, p.full_name, p.created_at, coalesce(e.tier, 0)::smallint
  from public.upline u
  join public.profiles p on p.id = u.member_id
  left join public.entitlements e on e.member_id = u.member_id
  where u.ancestor_id = auth.uid()
  order by u.level, p.created_at;
$function$;

create or replace function public.my_rank()
 returns table(rank_id smallint, name text, achieved_period date)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select r.id, r.name, mr.period
  from public.member_ranks mr
  join public.ranks r on r.id = mr.rank_id
  where mr.member_id = auth.uid()
  order by r.monthly_target_cents desc
  limit 1;
$function$;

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

create or replace function public.request_withdrawal()
 returns table(ok boolean, error text, withdrawal_id uuid, amount_cents integer)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_member uuid := auth.uid();
  v_wallet text;
  v_wallet_updated_at timestamptz;
  v_min_cents integer;
  v_hold_hours numeric;
  v_unlocks_at timestamptz;
  v_available_cents bigint;
  v_already_pending boolean;
  v_ledger_id bigint;
  v_withdrawal_id uuid;
begin
  if v_member is null then
    return query select false, 'Not signed in.'::text, null::uuid, null::integer;
    return;
  end if;

  perform 1 from public.profiles where id = v_member for update;

  select trc20_wallet, wallet_updated_at into v_wallet, v_wallet_updated_at
  from public.profiles where id = v_member;

  if v_wallet is null or v_wallet = '' then
    return query select false, 'Add a TRC-20 wallet address on your Profile page first.'::text, null::uuid, null::integer;
    return;
  end if;

  select coalesce((value #>> '{}')::numeric, 5000) into v_min_cents
  from public.settings where key = 'min_withdrawal_cents';
  if v_min_cents is null then v_min_cents := 5000; end if;

  select coalesce((value #>> '{}')::numeric, 48) into v_hold_hours
  from public.settings where key = 'wallet_hold_hours';
  if v_hold_hours is null then v_hold_hours := 48; end if;

  if v_wallet_updated_at is not null then
    v_unlocks_at := v_wallet_updated_at + make_interval(hours => v_hold_hours::int) ;
    if now() < v_unlocks_at then
      return query select
        false,
        format(
          'Your wallet address was changed recently. For security, withdrawals are held for %s hours after a wallet change - about %sh left.',
          v_hold_hours::int,
          ceil(extract(epoch from (v_unlocks_at - now())) / 3600)::int
        ),
        null::uuid, null::integer;
      return;
    end if;
  end if;

  select exists (
    select 1 from public.withdrawals
    where member_id = v_member and status = 'requested'
  ) into v_already_pending;
  if v_already_pending then
    return query select false, 'You already have a withdrawal request pending review.'::text, null::uuid, null::integer;
    return;
  end if;

  select coalesce(sum(l.amount_cents), 0) into v_available_cents
  from public.ledger l where l.member_id = v_member;

  if v_available_cents < v_min_cents then
    return query select
      false,
      format('Minimum withdrawal is %s USDT. Your available balance is %s USDT.',
        to_char(v_min_cents / 100.0, 'FM999999990.00'),
        to_char(v_available_cents / 100.0, 'FM999999990.00')),
      null::uuid, null::integer;
    return;
  end if;

  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_member, 'withdrawal', -v_available_cents, 'Withdrawal requested', v_member)
  returning id into v_ledger_id;

  insert into public.withdrawals (member_id, amount_cents, wallet, status, ledger_id)
  values (v_member, v_available_cents, v_wallet, 'requested', v_ledger_id)
  returning id into v_withdrawal_id;

  return query select true, null::text, v_withdrawal_id, v_available_cents::integer;
end;
$function$;

create or replace function public.member_sales_cents(p_member uuid, p_start date, p_end date)
 returns bigint
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_basis text;
  v_total bigint;
begin
  select coalesce((select value::text from public.settings where key = 'sales_basis'), '"team"')
    into v_basis;
  v_basis := trim(both '"' from v_basis);

  if v_basis = 'personal' then
    select coalesce(sum(amount_cents), 0) into v_total
    from public.orders
    where member_id = p_member and status = 'paid' and paid_at::date between p_start and p_end;
  else
    select coalesce(sum(amount_cents), 0) into v_total
    from public.orders o
    where o.status = 'paid' and o.paid_at::date between p_start and p_end
      and (o.member_id = p_member or o.member_id in (
        select member_id from public.upline where ancestor_id = p_member
      ));
  end if;

  return v_total;
end;
$function$;

create or replace function public.guard_profile_update()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if current_user in ('authenticated', 'anon') then
    if new.sponsor_id is distinct from old.sponsor_id
       or new.role is distinct from old.role
       or new.referral_code is distinct from old.referral_code
       or new.email is distinct from old.email then
      raise exception 'Only name and wallet can be changed from the app';
    end if;
  elsif new.sponsor_id is distinct from old.sponsor_id
        and coalesce(current_setting('app.allow_sponsor_change', true), '') <> 'on' then
    raise exception 'Sponsor changes must use admin_change_sponsor() so the upline is rebuilt';
  end if;

  if new.trc20_wallet is distinct from old.trc20_wallet then
    new.wallet_updated_at := now();
  end if;
  return new;
end;
$function$;

create or replace function public.guard_profiles_privileged_columns()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if current_setting('role', true) is distinct from 'service_role' then
    if new.role is distinct from old.role
       or new.referral_code is distinct from old.referral_code
       or new.sponsor_id is distinct from old.sponsor_id then
      raise exception 'insufficient_privilege: role, referral_code and sponsor_id can only be changed by service_role'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$function$;

-- =====================================================================
-- TRIGGERS
-- =====================================================================

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create trigger profiles_guard
  before update on public.profiles
  for each row execute function public.guard_profile_update();

create trigger trg_guard_profiles_privileged_columns
  before update on public.profiles
  for each row execute function public.guard_profiles_privileged_columns();

-- =====================================================================
-- ROW LEVEL SECURITY
-- =====================================================================

alter table public.profiles enable row level security;
alter table public.upline enable row level security;
alter table public.commission_rates enable row level security;
alter table public.packages enable row level security;
alter table public.signal_plans enable row level security;
alter table public.orders enable row level security;
alter table public.commissions enable row level security;
alter table public.entitlements enable row level security;
alter table public.ledger enable row level security;
alter table public.withdrawals enable row level security;
alter table public.modules enable row level security;
alter table public.lessons enable row level security;
alter table public.lesson_progress enable row level security;
alter table public.ranks enable row level security;
alter table public.member_ranks enable row level security;
alter table public.pools enable row level security;
alter table public.pool_periods enable row level security;
alter table public.pool_payouts enable row level security;
alter table public.signal_subscriptions enable row level security;
alter table public.signals enable row level security;
alter table public.audit_log enable row level security;
alter table public.webhook_events enable row level security;
alter table public.settings enable row level security;

create policy "read own profile" on public.profiles for select using ((id = auth.uid()) or is_admin());
create policy "update own profile" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy "read own upline and team" on public.upline for select using ((member_id = auth.uid()) or (ancestor_id = auth.uid()) or is_admin());
create policy "read rates" on public.commission_rates for select using (true);
create policy "read packages" on public.packages for select using (true);
create policy "signal plans are public" on public.signal_plans for select using (active or is_admin());
create policy "own orders" on public.orders for select using ((member_id = auth.uid()) or is_admin());
create policy "own commissions" on public.commissions for select using ((earner_id = auth.uid()) or is_admin());
create policy "own entitlement" on public.entitlements for select using ((member_id = auth.uid()) or is_admin());
create policy "own ledger" on public.ledger for select using ((member_id = auth.uid()) or is_admin());
create policy "own withdrawals" on public.withdrawals for select using ((member_id = auth.uid()) or is_admin());
create policy "read modules" on public.modules for select using (true);
create policy "read lessons by tier" on public.lessons for select using (is_free or is_admin() or (select m.tier from public.modules m where m.id = lessons.module_id) <= my_tier());
create policy "own progress read" on public.lesson_progress for select using ((member_id = auth.uid()) or is_admin());
create policy "own progress insert" on public.lesson_progress for insert with check (member_id = auth.uid());
create policy "own progress update" on public.lesson_progress for update using (member_id = auth.uid()) with check (member_id = auth.uid());
create policy "read ranks" on public.ranks for select using (true);
create policy "own ranks" on public.member_ranks for select using ((member_id = auth.uid()) or is_admin());
create policy "read pools" on public.pools for select using (true);
create policy "admin pool periods" on public.pool_periods for select using (is_admin());
create policy "own pool payouts" on public.pool_payouts for select using ((member_id = auth.uid()) or is_admin());
create policy "own signal subscriptions" on public.signal_subscriptions for select using ((member_id = auth.uid()) or is_admin());
create policy "signals visible to active subscribers" on public.signals for select using (is_admin() or exists (select 1 from public.signal_subscriptions s where s.member_id = auth.uid() and s.status = 'active' and s.ends_at > now()));
create policy "admin audit" on public.audit_log for select using (is_admin());
create policy "admin webhooks" on public.webhook_events for select using (is_admin());
create policy "read settings" on public.settings for select using (true);

-- =====================================================================
-- GRANTS
-- =====================================================================
-- Matches Production's table-level grants exactly: broad grants at the
-- table level (the Supabase default for new public-schema tables), with
-- RLS policies above as the real access gate. profiles and
-- lesson_catalog are the two deliberate exceptions, matching Production.

grant delete, insert, references, select, trigger, truncate, update on
  public.profiles, public.upline, public.commission_rates, public.packages,
  public.signal_plans, public.orders, public.commissions,
  public.entitlements, public.ledger, public.withdrawals, public.modules,
  public.lessons, public.lesson_progress, public.ranks,
  public.member_ranks, public.pools, public.pool_periods,
  public.pool_payouts, public.signal_subscriptions, public.signals,
  public.audit_log, public.webhook_events, public.settings
  to service_role;

grant delete, insert, references, select, trigger, truncate, update on
  public.upline, public.commission_rates, public.packages,
  public.signal_plans, public.orders, public.commissions,
  public.entitlements, public.ledger, public.withdrawals, public.modules,
  public.lessons, public.lesson_progress, public.ranks,
  public.member_ranks, public.pools, public.pool_periods,
  public.pool_payouts, public.signal_subscriptions, public.signals,
  public.audit_log, public.webhook_events, public.settings
  to anon, authenticated;

-- profiles: anon/authenticated get everything except UPDATE (column-level
-- UPDATE grants for full_name/trc20_wallet are handled by a later,
-- already-committed migration - 00e/profiles_minimal_column_grants - not
-- repeated here to avoid clobbering that migration's more precise grant).
grant delete, insert, references, select, trigger, truncate on
  public.profiles to anon, authenticated;

-- lesson_catalog: authenticated can read it, anon cannot (matches the
-- already-committed 20261213_04_lesson_catalog_anon_revoke.sql, which
-- revokes anon's access - this grant intentionally never includes anon).
grant select on public.lesson_catalog to authenticated;
grant delete, insert, references, select, trigger, truncate, update on
  public.lesson_catalog to service_role;

revoke execute on function
  public.is_admin(), public.my_tier(), public.handle_new_user(),
  public.new_referral_code(), public.my_balance(), public.my_team(),
  public.my_rank(), public.credit_commissions_for_order(uuid),
  public.request_withdrawal(), public.member_sales_cents(uuid, date, date),
  public.guard_profile_update(), public.guard_profiles_privileged_columns()
  from public;

grant execute on function public.is_admin() to anon, authenticated, service_role;
grant execute on function public.my_tier() to anon, authenticated, service_role;
grant execute on function public.guard_profile_update() to anon, authenticated, service_role;
grant execute on function public.guard_profiles_privileged_columns() to anon, authenticated, service_role;
grant execute on function public.my_balance() to authenticated, service_role;
grant execute on function public.my_team() to authenticated, service_role;
grant execute on function public.my_rank() to authenticated, service_role;
grant execute on function public.request_withdrawal() to authenticated;
grant execute on function public.handle_new_user() to service_role;
grant execute on function public.new_referral_code() to service_role;
grant execute on function public.credit_commissions_for_order(uuid) to service_role;
grant execute on function public.member_sales_cents(uuid, date, date) to service_role;

-- =====================================================================
-- INDEXES not already created by 20261218_03_fk_performance_indexes.sql
-- =====================================================================
-- (all business-named indexes below are created inline with their table
-- above; nothing further needed here - this section intentionally left
-- as a marker so a reviewer checking for completeness can see none were
-- missed. idx_lesson_progress_lesson_id, idx_signals_posted_by,
-- commissions_due_idx, commissions_earner_idx, ledger_member_idx,
-- orders_member_idx, orders_paid_idx, profiles_sponsor_idx,
-- signal_subs_member_idx, signals_created_idx, webhook_payment_idx and
-- withdrawals_status_idx were all created above, in their table's own
-- CREATE TABLE block.
