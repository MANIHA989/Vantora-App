-- Corrective migration: close the PUBLIC EXECUTE grant left open by
-- migration 20261213_09_function_grant_hygiene.sql
--
-- Finding (verified in production via has_function_privilege(), not
-- assumed): migration 09 revoked EXECUTE from `anon, authenticated`
-- explicitly, but every one of these 3 functions was created with
-- Postgres's default EXECUTE-to-PUBLIC grant still in place (the
-- `=X/postgres` entry in pg_proc.proacl, with no role name before `=`,
-- denotes a grant to the PUBLIC pseudo-role). Every ordinary role,
-- anon/authenticated included, inherits whatever PUBLIC can do, so
-- has_function_privilege('anon', 'public.handle_new_user()', 'EXECUTE')
-- still returned true after migration 09, and the security advisor still
-- listed all three functions under anon_security_definer_function_executable
-- / authenticated_security_definer_function_executable.
--
-- This migration explicitly revokes EXECUTE from PUBLIC on exactly these
-- three functions. It does not touch anon or authenticated directly
-- (migration 09 already handled those, and this does not re-grant or
-- re-revoke them), does not modify migration 08 or 09's changes, does not
-- alter function bodies, ownership, security mode (SECURITY DEFINER),
-- trigger/event-trigger attachments, or any other function, table, policy
-- or data. service_role and the function owner (postgres) are unaffected,
-- since REVOKE ... FROM PUBLIC never removes a role's own, separately
-- granted or inherited-via-ownership privileges.
--
-- functionally low-risk: handle_new_user() and guard_notifications_update()
-- are trigger functions and rls_auto_enable() is an event-trigger
-- function; none of the three is ever invoked as a bare/direct call in
-- this app's code, and Postgres's trigger/event-trigger firing mechanism
-- does not check the firing role's own EXECUTE grant on the function, so
-- removing PUBLIC's EXECUTE grant cannot affect trigger behavior.
--
-- Isolated-tested in vantora-trading-test (m10_test schema) before
-- being proposed for production. NOT APPLIED TO PRODUCTION. Prepared for
-- review only.

revoke execute on function public.handle_new_user() from public;
revoke execute on function public.guard_notifications_update() from public;
revoke execute on function public.rls_auto_enable() from public;
