-- Rollback for 20261213_10_revoke_trigger_public_execute.sql
--
-- Restores the default-at-creation EXECUTE-to-PUBLIC grant on exactly the
-- same three functions. Does not touch anon/authenticated (those were,
-- and remain, governed by migration 09, not by this migration or its
-- rollback), and does not touch any other function, table, policy or data.

grant execute on function public.handle_new_user() to public;
grant execute on function public.guard_notifications_update() to public;
grant execute on function public.rls_auto_enable() to public;
