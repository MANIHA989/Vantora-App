-- Isolated regression test for request_withdrawal() (audit finding F-1 fix).
--
-- REPRODUCIBILITY (rewritten in the final release-candidate verification
-- pass): this file previously fabricated its own throwaway profiles/ledger/
-- withdrawals/settings tables, stubbed its own fake auth.uid() in a
-- hand-created `auth` schema, and pulled in the real migration's function
-- body via a `\i` include. That required manual substitution to run under
-- any tool that can't interpret psql meta-commands, and the auth stub
-- actively conflicts with a real Supabase project's own `auth` schema
-- (CREATE FUNCTION auth.uid() fails there with "permission denied for
-- schema auth").
--
-- This version assumes the target project already has the real schema and
-- the real, unmodified request_withdrawal() function applied as ordinary
-- tracked migrations (this project's migration chain includes
-- 20261208_01_trading_ledger.sql and 20261213_02_withdrawal_request_lock.sql
-- applied via the project's normal migration tooling, not inlined here) and
-- uses Supabase's real auth.uid(), driven by setting the standard
-- request.jwt.claim.sub GUC per test actor - the same mechanism Supabase's
-- own PostgREST layer uses to populate it from a verified JWT. No table is
-- dropped or recreated, no function body is copied into this file, and no
-- custom auth stub is created. Run inside a single BEGIN ... ROLLBACK
-- transaction; nothing here is ever committed.
--
-- Test intent is unchanged from the original file: the same 8 numbered
-- assertions, the same fixtures, the same pass/fail criteria.

begin;

create temporary table t_results (id int generated always as identity, name text, pass boolean, detail text);

do $$
declare
  v_member_a uuid;
  v_member_b uuid;
begin
  insert into public.profiles (email, trc20_wallet, wallet_updated_at)
  values ('member-a@test.local', 'TMemberAWallet000000000000000000', now() - interval '100 hours')
  returning id into v_member_a;

  insert into public.profiles (email, trc20_wallet, wallet_updated_at)
  values ('member-b@test.local', 'TMemberBWallet000000000000000000', now() - interval '100 hours')
  returning id into v_member_b;

  -- Member A has a 100.00 USDT commission credit available.
  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_member_a, 'commission', 10000, 'seed', v_member_a);

  -- Member B has only 10.00 USDT - below the 50.00 minimum.
  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_member_b, 'commission', 1000, 'seed', v_member_b);

  perform set_config('test.member_a', v_member_a::text, false);
  perform set_config('test.member_b', v_member_b::text, false);
end $$;

-- ---------------------------------------------------------------------
-- Test 1: normal request succeeds, reserves the full available balance
-- ---------------------------------------------------------------------
do $$
declare
  v_a uuid := current_setting('test.member_a')::uuid;
  v_row record;
  v_bal bigint;
begin
  perform set_config('request.jwt.claim.sub', v_a::text, true);
  select * into v_row from public.request_withdrawal();

  insert into t_results (name, pass, detail) values (
    '1. normal request succeeds',
    v_row.ok = true and v_row.amount_cents = 10000 and v_row.withdrawal_id is not null,
    format('ok=%s amount_cents=%s withdrawal_id=%s error=%s', v_row.ok, v_row.amount_cents, v_row.withdrawal_id, v_row.error)
  );

  select coalesce(sum(amount_cents), 0) into v_bal from public.ledger where member_id = v_a;
  insert into t_results (name, pass, detail) values (
    '1b. balance correctly reserved to zero',
    v_bal = 0,
    format('balance after request=%s', v_bal)
  );

  insert into t_results (name, pass, detail) values (
    '1c. withdrawal row has correct status/wallet/amount',
    exists (select 1 from public.withdrawals w where w.id = v_row.withdrawal_id and w.status = 'requested' and w.amount_cents = 10000 and w.wallet = 'TMemberAWallet000000000000000000'),
    'checked withdrawals row shape'
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 2: insufficient balance is rejected, nothing is written
-- ---------------------------------------------------------------------
do $$
declare
  v_b uuid := current_setting('test.member_b')::uuid;
  v_row record;
  v_count int;
begin
  perform set_config('request.jwt.claim.sub', v_b::text, true);
  select * into v_row from public.request_withdrawal();

  insert into t_results (name, pass, detail) values (
    '2. insufficient balance rejected',
    v_row.ok = false and v_row.error ilike '%Minimum withdrawal%',
    format('ok=%s error=%s', v_row.ok, v_row.error)
  );

  select count(*) into v_count from public.withdrawals where member_id = v_b;
  insert into t_results (name, pass, detail) values (
    '2b. no withdrawal row created on rejection',
    v_count = 0,
    format('withdrawals rows for member_b=%s', v_count)
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 3: duplicate request while one is already pending is rejected
-- ---------------------------------------------------------------------
do $$
declare
  v_a uuid := current_setting('test.member_a')::uuid;
  v_row record;
  v_count int;
begin
  -- Member A already has a 'requested' withdrawal from test 1.
  perform set_config('request.jwt.claim.sub', v_a::text, true);
  select * into v_row from public.request_withdrawal();

  insert into t_results (name, pass, detail) values (
    '3. duplicate pending request rejected',
    v_row.ok = false and v_row.error ilike '%already have a withdrawal request pending%',
    format('ok=%s error=%s', v_row.ok, v_row.error)
  );

  select count(*) into v_count from public.withdrawals where member_id = v_a;
  insert into t_results (name, pass, detail) values (
    '3b. still exactly one withdrawal row for member_a',
    v_count = 1,
    format('withdrawals rows for member_a=%s', v_count)
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 4: wallet-change hold window blocks a request
-- ---------------------------------------------------------------------
do $$
declare
  v_c uuid;
  v_row record;
begin
  insert into public.profiles (email, trc20_wallet, wallet_updated_at)
  values ('member-c@test.local', 'TMemberCWallet000000000000000000', now() - interval '1 hour')
  returning id into v_c;
  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_c, 'commission', 10000, 'seed', v_c);

  perform set_config('request.jwt.claim.sub', v_c::text, true);
  select * into v_row from public.request_withdrawal();

  insert into t_results (name, pass, detail) values (
    '4. wallet-hold window blocks request',
    v_row.ok = false and v_row.error ilike '%held for%hours after a wallet change%',
    format('ok=%s error=%s', v_row.ok, v_row.error)
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 5: no wallet on file blocks a request
-- ---------------------------------------------------------------------
do $$
declare
  v_d uuid;
  v_row record;
begin
  insert into public.profiles (email, trc20_wallet, wallet_updated_at)
  values ('member-d@test.local', null, null)
  returning id into v_d;
  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_d, 'commission', 10000, 'seed', v_d);

  perform set_config('request.jwt.claim.sub', v_d::text, true);
  select * into v_row from public.request_withdrawal();

  insert into t_results (name, pass, detail) values (
    '5. missing wallet blocks request',
    v_row.ok = false and v_row.error ilike '%Add a TRC-20 wallet%',
    format('ok=%s error=%s', v_row.ok, v_row.error)
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 6: caller identity cannot be forged - an unauthenticated call
-- (auth.uid() null) is rejected, never acts on anyone else's account
-- ---------------------------------------------------------------------
do $$
declare
  v_row record;
begin
  perform set_config('request.jwt.claim.sub', '', true);
  select * into v_row from public.request_withdrawal();

  insert into t_results (name, pass, detail) values (
    '6. unauthenticated call rejected (not signed in)',
    v_row.ok = false and v_row.error = 'Not signed in.',
    format('ok=%s error=%s', v_row.ok, v_row.error)
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 7: transaction rollback - if the function raises partway through
-- (simulated here by forcing an exception immediately after a successful
-- call, inside a nested PL/pgSQL subtransaction), neither the ledger
-- reservation nor the withdrawal row is left behind.
-- ---------------------------------------------------------------------
do $$
declare
  v_e uuid;
  v_ledger_before int;
  v_withdrawals_before int;
begin
  insert into public.profiles (email, trc20_wallet, wallet_updated_at)
  values ('member-e@test.local', 'TMemberEWallet000000000000000000', now() - interval '100 hours')
  returning id into v_e;
  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_e, 'commission', 10000, 'seed', v_e);

  select count(*) into v_ledger_before from public.ledger where member_id = v_e;
  select count(*) into v_withdrawals_before from public.withdrawals where member_id = v_e;

  perform set_config('request.jwt.claim.sub', v_e::text, true);

  -- PL/pgSQL has no literal SAVEPOINT/ROLLBACK TO SAVEPOINT statement -
  -- only an implicit BEGIN...EXCEPTION...END block creates/rolls back a
  -- subtransaction. This performs the same work, then forces an exception
  -- to trigger the same subtransaction rollback and verify Postgres's
  -- transactional guarantee: nothing the function did persists outside
  -- the rolled-back subtransaction.
  begin
    perform public.request_withdrawal();
    raise exception 'force rollback of nested subtransaction (test 7)';
  exception when others then
    null;
  end;

  insert into t_results (name, pass, detail) values (
    '7. work inside a rolled-back subtransaction leaves no trace',
    (select count(*) from public.ledger where member_id = v_e) = v_ledger_before
      and (select count(*) from public.withdrawals where member_id = v_e) = v_withdrawals_before,
    format('ledger rows before/after=%s/%s, withdrawals before/after=%s/%s',
      v_ledger_before, (select count(*) from public.ledger where member_id = v_e),
      v_withdrawals_before, (select count(*) from public.withdrawals where member_id = v_e))
  );
end $$;

-- ---------------------------------------------------------------------
-- Test 8: grants - only `authenticated` can execute, not anon/public
-- ---------------------------------------------------------------------
-- information_schema.routine_privileges always lists the function's OWNER
-- as an implicit grantee (is_grantable = YES) alongside any explicit
-- grants - that is standard Postgres behavior, not an application-added
-- grant. This assertion excludes the owner from the "who can execute this"
-- count and instead asserts, explicitly, exactly what matters:
-- `authenticated` has a non-grantable EXECUTE grant, and neither `anon`
-- nor PUBLIC has EXECUTE at all, and no grantee exists at all besides
-- `authenticated` and the function's own owner.
do $$
declare
  v_owner text;
  v_acl text;
  v_authenticated_ok boolean;
  v_anon_has_execute boolean;
  v_public_has_execute boolean;
begin
  select pg_get_userbyid(p.proowner) into v_owner
  from pg_proc p
  where p.proname = 'request_withdrawal';

  select string_agg(grantee || ':' || privilege_type || (case when is_grantable = 'YES' then ' (grantable)' else '' end), ', ')
  into v_acl
  from information_schema.routine_privileges
  where routine_name = 'request_withdrawal';

  select exists (
    select 1 from information_schema.routine_privileges
    where routine_name = 'request_withdrawal'
      and grantee = 'authenticated'
      and privilege_type = 'EXECUTE'
      and is_grantable = 'NO'
  ) into v_authenticated_ok;

  select exists (
    select 1 from information_schema.routine_privileges
    where routine_name = 'request_withdrawal' and grantee = 'anon'
  ) into v_anon_has_execute;

  select exists (
    select 1 from information_schema.routine_privileges
    where routine_name = 'request_withdrawal' and grantee = 'PUBLIC'
  ) into v_public_has_execute;

  insert into t_results (name, pass, detail) values (
    '8. EXECUTE restricted to authenticated only (excludes the function owner''s implicit, non-application grant from the check)',
    v_authenticated_ok and not v_anon_has_execute and not v_public_has_execute
    and not exists (
      select 1 from information_schema.routine_privileges
      where routine_name = 'request_withdrawal' and grantee not in ('authenticated', v_owner)
    ),
    format('owner=%s, grants=[%s]', v_owner, coalesce(v_acl, 'none'))
  );
end $$;

select * from t_results order by id;

rollback;
