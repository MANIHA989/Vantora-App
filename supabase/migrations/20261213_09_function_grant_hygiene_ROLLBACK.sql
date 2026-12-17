-- Rollback for 20261213_09_function_grant_hygiene.sql
-- Restores the pre-migration grants (both roles had EXECUTE via the
-- default PUBLIC grant new functions get; re-grant explicitly to restore
-- the exact prior state).

grant execute on function public.handle_new_user() to anon, authenticated;
grant execute on function public.guard_notifications_update() to anon, authenticated;
grant execute on function public.rls_auto_enable() to anon, authenticated;
