-- Rollback for 20261213_05_privilege_hygiene.sql
--
-- Restores every privilege this migration changed, in reverse. No table,
-- function body, or RLS policy was ever touched by the forward migration,
-- so nothing else needs to be reverted.
-- NOT EXECUTED as part of this change - kept in source control for history.

-- (2) Restore my_balance/my_rank/my_team to their pre-fix PUBLIC EXECUTE grant.
revoke execute on function public.my_balance() from authenticated;
revoke execute on function public.my_rank() from authenticated;
revoke execute on function public.my_team() from authenticated;

grant execute on function public.my_balance() to public;
grant execute on function public.my_rank() to public;
grant execute on function public.my_team() to public;

-- (1) Restore lesson_catalog's dead write-grant residue for anon/authenticated.
grant insert, update, delete, truncate, references, trigger
  on public.lesson_catalog
  to anon, authenticated;
