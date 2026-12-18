-- Module 8 (admin permissions) testing finding, 2026-12-18:
--
-- Four SECURITY DEFINER functions had no internal caller-authorization
-- check at all (unlike every trading-ledger RPC, which calls
-- require_trading_admin(), and unlike admin_recheck_payment_review() /
-- admin_reject_payment_review(), which check auth.uid() + is_admin()
-- directly) AND were left executable by `authenticated`, with two of them
-- (run_pool_period, evaluate_ranks) even executable by `anon`
-- (unauthenticated callers holding only the public API key):
--
--   - run_pool_period(p_period_id)          -- anon + authenticated
--   - evaluate_ranks(p_period)               -- anon + authenticated
--   - release_available_commissions()        -- anon + authenticated
--   - credit_commissions_for_order(p_order_id) -- anon + authenticated
--
-- Verified against the isolated test project's actually-deployed grants
-- (has_function_privilege), not assumed from migration files.
--
-- Application code only ever invokes these four through
-- lib/supabase/admin.ts's service-role client, from:
--   - app/admin/pools/actions.ts (runPoolPeriod, runRankEvaluation),
--     both behind requireAdmin()
--   - app/api/cron/release-commissions/route.ts, behind the CRON_SECRET
--     bearer-token check
-- No code path calls any of the four with a user-session-scoped client.
-- Revoking authenticated/anon execute is therefore safe for every real
-- call path (service_role is unaffected by these REVOKEs) and closes a
-- direct-PostgREST-call bypass of the app-layer admin/cron gates - the
-- same defense-in-depth this project's own privilege-hygiene migrations
-- (20261213_06, 20261213_09) already apply elsewhere.
--
-- This migration has been applied to the isolated test project
-- (vantora-trading-test) only. It must NOT be applied to Production
-- without separate explicit approval.

-- Explicit per-role revokes alone are not enough: these functions were
-- also left with their default PostgreSQL PUBLIC execute grant (every
-- role, including anon/authenticated, is implicitly a member of PUBLIC),
-- so PUBLIC's grant must be revoked too, with an explicit grant back to
-- service_role for the real call paths.
revoke execute on function public.run_pool_period(integer) from anon, authenticated, public;
revoke execute on function public.evaluate_ranks(date) from anon, authenticated, public;
revoke execute on function public.release_available_commissions() from anon, authenticated, public;
revoke execute on function public.credit_commissions_for_order(uuid) from anon, authenticated, public;

grant execute on function public.run_pool_period(integer) to service_role;
grant execute on function public.evaluate_ranks(date) to service_role;
grant execute on function public.release_available_commissions() to service_role;
grant execute on function public.credit_commissions_for_order(uuid) to service_role;
