-- Migration-history consistency fix, 2026-12-18:
--
-- This file did not previously exist in the repo. The isolated test
-- project's applied-migration ledger (supabase_migrations.schema_migrations)
-- records TWO separate versions for the admin-only-RPC grant fix:
--   20261218105839  20261218_02_revoke_admin_only_rpc_grants
--   20261218105901  20261218_02b_revoke_public_grant_admin_only_rpcs
-- because the fix was applied in two steps while diagnosing the PUBLIC-grant
-- root cause (see 20261218_02_revoke_admin_only_rpc_grants.sql's own header
-- comment for the full story). The checked-in 02 file was then edited after
-- the fact to contain the complete, final, correct fix (both the per-role
-- and PUBLIC revokes, plus the service_role re-grant) in one file - which is
-- the right content for anyone building a fresh database from migrations in
-- order - but no corresponding 02b file was ever added to the repo, so the
-- remote ledger's two recorded versions and the local migrations folder's
-- one file were out of sync (`supabase migration list` would show 02b as
-- applied remotely but absent locally).
--
-- This file closes that gap. It is a pure no-op reconciliation migration:
-- every statement here is already covered by 20261218_02_revoke_admin_only_
-- rpc_grants.sql and is written to be safely idempotent (REVOKE/GRANT are
-- naturally idempotent in Postgres - re-running them when already in the
-- desired state changes nothing and raises no error).
--
-- Applied to the isolated test project (vantora-trading-test) only, to
-- match its existing ledger entry. Not applicable to Production, which
-- never had this migration applied at all (see Production verification
-- notes elsewhere in this engagement) and has its own, already-correct
-- grant configuration for these four functions.

revoke execute on function public.run_pool_period(integer) from anon, authenticated, public;
revoke execute on function public.evaluate_ranks(date) from anon, authenticated, public;
revoke execute on function public.release_available_commissions() from anon, authenticated, public;
revoke execute on function public.credit_commissions_for_order(uuid) from anon, authenticated, public;

grant execute on function public.run_pool_period(integer) to service_role;
grant execute on function public.evaluate_ranks(date) to service_role;
grant execute on function public.release_available_commissions() to service_role;
grant execute on function public.credit_commissions_for_order(uuid) to service_role;
