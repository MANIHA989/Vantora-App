-- Rollback for 20261213_04_lesson_catalog_anon_revoke.sql
--
-- Restores anon's SELECT grant on public.lesson_catalog, returning the view
-- to its pre-fix state (anonymous requests can again read the full lesson
-- catalog metadata, including locked lesson titles/tiers). No other object
-- is affected by either the forward migration or this rollback.
-- NOT EXECUTED as part of this change - kept in source control for history.

grant select on public.lesson_catalog to anon;
