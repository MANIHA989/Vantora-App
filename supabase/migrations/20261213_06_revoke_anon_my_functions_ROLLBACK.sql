-- Rollback for 20261213_06_revoke_anon_my_functions.sql
--
-- Restores anon's explicit EXECUTE grant on the three functions, returning
-- them to their current (post-20261213_05) state. Does not restore the
-- original bare PUBLIC grant removed by the earlier migration - that is
-- outside this migration's scope and its own rollback file already covers it.
-- NOT EXECUTED as part of this change - kept in source control for history.

grant execute on function public.my_balance() to anon;
grant execute on function public.my_rank() to anon;
grant execute on function public.my_team() to anon;
