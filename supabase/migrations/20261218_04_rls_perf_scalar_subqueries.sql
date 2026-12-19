-- Migration-history reconciliation, 2026-12-18 (gap #2 of the 31-item audit).
--
-- RECOVERED FROM THE ISOLATED TEST PROJECT'S LEDGER - not authored or
-- invented. The ledger (supabase_migrations.schema_migrations) records a
-- remote-only entry named `f6_rls_perf_scalar_subqueries` (applied
-- 2026-12-14) with no corresponding file ever committed to this
-- repository. Every statement below was read back VERBATIM from that
-- entry's `statements` column, then independently re-verified by reading
-- the 16 policies' live `qual`/`with_check` expressions via pg_policies on
-- the isolated test project right now - both match exactly.
--
-- WHAT THIS DOES AND WHY
-- ----------------------
-- Rewrites `auth.uid()` as `(select auth.uid())` and `auth.role()` as
-- `(select auth.role())` inside 16 RLS policies across 16 tables. This is
-- the standard Supabase/Postgres RLS performance pattern (the Supabase
-- linter's own "auth_rls_initplan" advisory): wrapping the call in a
-- scalar subquery lets Postgres evaluate it once per statement via an
-- InitPlan instead of once per row, which matters once these tables hold
-- more than a trivial row count. Every policy's AUTHORIZATION LOGIC is
-- byte-for-byte unchanged - same column comparisons, same is_admin() OR
-- conditions, same EXISTS subqueries for the trading-allocation-ownership
-- checks. This migration changes query-plan caching only, never who can
-- see or write what.
--
-- PRODUCTION STATUS (verified read-only, not modified)
-- ------------------------------------------------------
-- Production (diqotofdbxpjdnhwnrbx) was checked and currently has the
-- UNOPTIMIZED form (bare auth.uid()) for at least profiles/ledger/orders/
-- withdrawals - this performance improvement has NOT been applied to
-- Production. It is a candidate for a future, separately-approved
-- Production migration; applying it there is outside this reconciliation
-- task's scope (Production stays read-only). This file brings the
-- isolated test project's migration history in line with what is already
-- live there, so a fresh rebuild of the test project reproduces its
-- actual current, already-tested state.
--
-- Scope: exactly these 16 policy replacements (drop + recreate, same
-- table, same command, same effective logic). No table, column, trigger,
-- grant, or any other policy is touched.

drop policy "own commissions" on public.commissions;
create policy "own commissions" on public.commissions for select using (is_admin() or (earner_id = (select auth.uid())));

drop policy "own entitlements" on public.entitlements;
create policy "own entitlements" on public.entitlements for select using (is_admin() or (member_id = (select auth.uid())));

drop policy "own ledger" on public.ledger;
create policy "own ledger" on public.ledger for select using ((member_id = (select auth.uid())) or is_admin());

drop policy "own orders" on public.orders;
create policy "own orders" on public.orders for select using (is_admin() or (member_id = (select auth.uid())));

drop policy "read own profile" on public.profiles;
create policy "read own profile" on public.profiles for select using ((id = (select auth.uid())) or is_admin());

drop policy "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy "own signal subscriptions" on public.signal_subscriptions;
create policy "own signal subscriptions" on public.signal_subscriptions for select using (is_admin() or (member_id = (select auth.uid())));

drop policy "own allocation closures" on public.trading_allocation_closures;
create policy "own allocation closures" on public.trading_allocation_closures for select using (is_admin() or exists (select 1 from trading_allocations a where a.id = trading_allocation_closures.allocation_id and a.member_id = (select auth.uid())));

drop policy "own trading credits" on public.trading_allocation_credits;
create policy "own trading credits" on public.trading_allocation_credits for select using (is_admin() or exists (select 1 from trading_allocations a where a.id = trading_allocation_credits.allocation_id and a.member_id = (select auth.uid())));

drop policy "own pause log" on public.trading_allocation_pause_log;
create policy "own pause log" on public.trading_allocation_pause_log for select using (is_admin() or exists (select 1 from trading_allocations a where a.id = trading_allocation_pause_log.allocation_id and a.member_id = (select auth.uid())));

drop policy "own trading allocations" on public.trading_allocations;
create policy "own trading allocations" on public.trading_allocations for select using ((member_id = (select auth.uid())) or is_admin());

drop policy "periods visible to members" on public.trading_pnl_periods;
create policy "periods visible to members" on public.trading_pnl_periods for select using (((select auth.role()) = 'authenticated'::text) or is_admin());

drop policy "own principal return payments" on public.trading_principal_return_payments;
create policy "own principal return payments" on public.trading_principal_return_payments for select using (is_admin() or exists (select 1 from trading_principal_returns r join trading_allocations a on a.id = r.allocation_id where r.id = trading_principal_return_payments.return_id and a.member_id = (select auth.uid())));

drop policy "own principal returns" on public.trading_principal_returns;
create policy "own principal returns" on public.trading_principal_returns for select using (is_admin() or exists (select 1 from trading_allocations a where a.id = trading_principal_returns.allocation_id and a.member_id = (select auth.uid())));

drop policy "trades visible to members" on public.trading_trades;
create policy "trades visible to members" on public.trading_trades for select using (((select auth.role()) = 'authenticated'::text) or is_admin());

drop policy "read own upline and team" on public.upline;
create policy "read own upline and team" on public.upline for select using ((member_id = (select auth.uid())) or (ancestor_id = (select auth.uid())) or is_admin());

drop policy "own withdrawals" on public.withdrawals;
create policy "own withdrawals" on public.withdrawals for select using ((member_id = (select auth.uid())) or is_admin());
