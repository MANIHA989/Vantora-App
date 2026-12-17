-- RECOVERED FROM PRODUCTION — not authored locally.
--
-- This file did not exist anywhere in this repository (no commit, branch,
-- stash, or untracked file) even though Supabase's own migration-history
-- table (supabase_migrations.schema_migrations) confirms it was applied to
-- production on 2026-12-15 as version 20261215074923. The text below was
-- retrieved VERBATIM, read-only, from that table's `statements` column —
-- it is not reconstructed, paraphrased, or guessed. md5 of the statements
-- array as stored: 100f47c72dbdf85480a60c985a42b31e (recorded here so a
-- future diff against the live table can confirm this file still matches).
--
-- Recovery method: `select statements from supabase_migrations.schema_migrations
-- where name = 'pool_rank_v5_carry_forward_highest_rank_corrected'` via the
-- Supabase MCP execute_sql tool (read-only), 2026-12-17.
--
-- Added as part of migration-history reconciliation. NOT re-applied,
-- NOT modified — production already has this; this file exists so the
-- repository's history matches what is actually live.

-- VANTORA PRODUCTION MIGRATION — PACKAGE 1 (FORWARD, CORRECTED)
-- Corrected: is_admin() zero-arg signature; profiles FOR UPDATE alias fix
-- (avoids loop-variable/table-alias collision). Applied with explicit owner
-- authorization, 2026-12-15.

alter table public.pools
  add column if not exists carry_forward_cents bigint not null default 0;

create table if not exists public.pool_carry_forward_log (
  id bigint generated always as identity primary key,
  period_id integer not null references public.pool_periods(id),
  pool_id integer not null references public.pools(id),
  opening_carry_cents bigint not null,
  base_pool_amount_cents bigint not null,
  distributable_cents bigint not null,
  qualified_count integer not null,
  distributed_cents bigint not null,
  closing_carry_cents bigint not null,
  created_at timestamptz not null default now(),
  unique (period_id, pool_id)
);

alter table public.pool_carry_forward_log enable row level security;

create policy pool_carry_forward_log_admin_read
  on public.pool_carry_forward_log
  for select
  to authenticated
  using (public.is_admin());

revoke insert, update, delete, truncate on public.pool_carry_forward_log from anon, authenticated;

create or replace function public.run_pool_period(p_period_id integer)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_period public.pool_periods%rowtype;
  v_count int := 0;
  pl record;
  v_base_cents bigint;
  v_distributable_cents bigint;
  v_qualified uuid[];
  v_share_cents bigint;
  v_distributed_cents bigint;
  v_closing_carry_cents bigint;
  v_member uuid;
  v_ledger_id bigint;
  v_existing_amount int;
  v_existing_ledger_id bigint;
  v_existing_ledger_ok boolean;
  v_bigint_max constant bigint := 9223372036854775807;
  v_bigint_min constant bigint := -9223372036854775807 - 1;
begin
  select * into v_period from public.pool_periods where id = p_period_id for update;
  if not found then
    raise exception 'Pool period % not found', p_period_id;
  end if;
  if v_period.status = 'approved' then
    raise exception 'Pool period % was already run', p_period_id;
  end if;

  for pl in
    select id, monthly_target_cents, share_bp, carry_forward_cents
    from public.pools
    order by id
    for update
  loop
    if pl.share_bp > 0 and v_period.net_profit_cents > (v_bigint_max / pl.share_bp) then
      raise exception 'Pool % base calculation would overflow bigint arithmetic (net_profit_cents % x share_bp %)', pl.id, v_period.net_profit_cents, pl.share_bp;
    end if;
    if pl.share_bp < 0 and v_period.net_profit_cents > (v_bigint_min / pl.share_bp) then
      raise exception 'Pool % base calculation would overflow bigint arithmetic (net_profit_cents % x share_bp %)', pl.id, v_period.net_profit_cents, pl.share_bp;
    end if;

    v_base_cents := (v_period.net_profit_cents * pl.share_bp / 10000)::bigint;

    if v_base_cents > 0 and pl.carry_forward_cents > 0
       and v_base_cents > (v_bigint_max - pl.carry_forward_cents) then
      raise exception 'Pool % distributable calculation would overflow bigint arithmetic (base % + carry %)', pl.id, v_base_cents, pl.carry_forward_cents;
    end if;
    if v_base_cents < 0 and pl.carry_forward_cents < 0
       and v_base_cents < (v_bigint_min - pl.carry_forward_cents) then
      raise exception 'Pool % distributable calculation would overflow bigint arithmetic (base % + carry %)', pl.id, v_base_cents, pl.carry_forward_cents;
    end if;

    v_distributable_cents := v_base_cents + pl.carry_forward_cents;

    select array_agg(p.id) into v_qualified
    from public.profiles p
    where public.member_sales_cents(p.id, v_period.period_start, v_period.period_end) >= pl.monthly_target_cents;

    if v_qualified is null or array_length(v_qualified, 1) = 0 or v_distributable_cents <= 0 then
      v_distributed_cents := 0;
      v_closing_carry_cents := greatest(v_distributable_cents, 0);
    else
      v_share_cents := (v_distributable_cents / array_length(v_qualified, 1))::bigint;

      if v_share_cents > 2147483647 or v_share_cents < -2147483648 then
        raise exception 'Pool % computed share % cents exceeds amount_cents column range', pl.id, v_share_cents;
      end if;

      if v_share_cents <= 0 then
        v_distributed_cents := 0;
        v_closing_carry_cents := v_distributable_cents;
      else
        if v_share_cents > 0 and array_length(v_qualified, 1) > (v_bigint_max / v_share_cents) then
          raise exception 'Pool % distributed total would overflow bigint arithmetic (share % x count %)', pl.id, v_share_cents, array_length(v_qualified,1);
        end if;

        v_distributed_cents := v_share_cents * array_length(v_qualified, 1);
        v_closing_carry_cents := v_distributable_cents - v_distributed_cents;

        foreach v_member in array v_qualified loop
          select pp.amount_cents, pp.ledger_id
            into v_existing_amount, v_existing_ledger_id
          from public.pool_payouts pp
          where pp.period_id = p_period_id and pp.pool_id = pl.id and pp.member_id = v_member;

          if found then
            if v_existing_amount is distinct from v_share_cents then
              raise exception 'Existing payout amount mismatch for period %, pool %, member %: expected % cents, found % cents',
                p_period_id, pl.id, v_member, v_share_cents, v_existing_amount;
            end if;
            if v_existing_ledger_id is null then
              raise exception 'Existing payout for period %, pool %, member % has no linked ledger entry',
                p_period_id, pl.id, v_member;
            end if;
            select exists (
              select 1 from public.ledger l
              where l.id = v_existing_ledger_id and l.member_id = v_member
                and l.type = 'pool_share' and l.amount_cents = v_existing_amount
            ) into v_existing_ledger_ok;
            if not v_existing_ledger_ok then
              raise exception 'Existing payout for period %, pool %, member % is linked to a missing or inconsistent ledger entry (ledger_id %)',
                p_period_id, pl.id, v_member, v_existing_ledger_id;
            end if;
          else
            insert into public.ledger (member_id, type, amount_cents, ref_id, note)
            values (v_member, 'pool_share', v_share_cents, pl.id::text, 'Pool ' || pl.id || ' share for ' || v_period.period_start)
            returning id into v_ledger_id;

            insert into public.pool_payouts (period_id, pool_id, member_id, amount_cents, ledger_id)
            values (p_period_id, pl.id, v_member, v_share_cents, v_ledger_id);

            v_count := v_count + 1;
          end if;
        end loop;
      end if;
    end if;

    update public.pools set carry_forward_cents = v_closing_carry_cents where id = pl.id;

    insert into public.pool_carry_forward_log
      (period_id, pool_id, opening_carry_cents, base_pool_amount_cents, distributable_cents, qualified_count, distributed_cents, closing_carry_cents)
    values
      (p_period_id, pl.id, pl.carry_forward_cents, v_base_cents, v_distributable_cents, coalesce(array_length(v_qualified,1),0), v_distributed_cents, v_closing_carry_cents)
    on conflict (period_id, pool_id) do nothing;
  end loop;

  update public.pool_periods set status = 'approved', approved_at = now() where id = p_period_id;
  return v_count;
end;
$function$;

create or replace function public.evaluate_ranks(p_period date)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_start date := date_trunc('month', p_period)::date;
  v_end   date := (date_trunc('month', p_period) + interval '1 month - 1 day')::date;
  v_count int := 0;
  m record;
  r record;
  v_sales bigint;
  v_ledger_id bigint;
  v_highest_rank_id int;
  v_highest_reward_cents int;
  v_highest_rank_name text;
begin
  for m in select prof.id from public.profiles prof order by prof.id for update of prof loop
    v_sales := public.member_sales_cents(m.id, v_start, v_end);
    if v_sales <= 0 then
      continue;
    end if;

    v_highest_rank_id := null;
    v_highest_reward_cents := null;
    v_highest_rank_name := null;

    for r in
      select id, name, monthly_target_cents, reward_cents
      from public.ranks
      where monthly_target_cents <= v_sales
      order by monthly_target_cents asc, id asc
    loop
      if exists (select 1 from public.member_ranks where member_id = m.id and rank_id = r.id) then
        continue;
      end if;

      v_highest_rank_id := r.id;
      v_highest_reward_cents := r.reward_cents;
      v_highest_rank_name := r.name;

      insert into public.member_ranks (member_id, rank_id, period, reward_ledger_id)
      values (m.id, r.id, v_start, null)
      on conflict (member_id, rank_id) do nothing;
    end loop;

    if v_highest_rank_id is not null then
      insert into public.ledger (member_id, type, amount_cents, ref_id, note)
      values (m.id, 'rank_reward', v_highest_reward_cents, v_highest_rank_id::text, 'Reached rank: ' || v_highest_rank_name)
      returning id into v_ledger_id;

      update public.member_ranks
      set reward_ledger_id = v_ledger_id
      where member_id = m.id and rank_id = v_highest_rank_id;

      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$function$;

revoke execute on function public.run_pool_period(integer) from anon, authenticated;
revoke execute on function public.evaluate_ranks(date) from anon, authenticated;
grant execute on function public.run_pool_period(integer) to postgres, service_role;
grant execute on function public.evaluate_ranks(date) to postgres, service_role;
