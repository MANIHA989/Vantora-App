-- =============================================================================
-- Vantora — F-3 corrective: revoke anon's explicit EXECUTE grant
-- =============================================================================
--
-- CONTEXT
-- -------
-- The prior F-3 migration (20261213_05_privilege_hygiene.sql) ran
-- `revoke execute on function public.my_balance() from public;` (and the
-- same for my_rank/my_team), intending to remove anon's access entirely.
-- Production's pre-migration ACL was
-- {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- which carries TWO separate grant entries covering anon: the bare `=X`
-- (PUBLIC, which anon inherits as every role is implicitly a member of
-- PUBLIC) AND a distinct, separately-recorded `anon=X` entry. Revoking from
-- PUBLIC only removed the first; the second, explicit grant to the named
-- `anon` role was untouched and still grants anon EXECUTE today, confirmed
-- via has_function_privilege('anon', ..., 'EXECUTE') = true for all three
-- functions post-migration.
--
-- FIX
-- ---
-- Revoke EXECUTE from the named `anon` role directly on these three
-- functions only. authenticated, service_role and postgres are not
-- mentioned in any REVOKE here, so their existing grants are untouched.
-- No function body, ownership, RLS policy, or other object is touched.
-- =============================================================================

revoke execute on function public.my_balance() from anon;
revoke execute on function public.my_rank() from anon;
revoke execute on function public.my_team() from anon;
