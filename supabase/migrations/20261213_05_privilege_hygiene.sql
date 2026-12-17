-- =============================================================================
-- Vantora — privilege hygiene (audit finding F-3)
-- =============================================================================
--
-- CONTEXT
-- -------
-- Supabase's own bootstrap default for the `public` schema grants broad
-- table/sequence/function privileges to `anon`/`authenticated`/`service_role`
-- on every object created, and relies on RLS as the real enforcement layer.
-- This project's RLS has been verified, table by table, to actually be that
-- gate: every table has at most an auth.uid()-scoped SELECT/UPDATE/INSERT
-- policy; no table anywhere has a DELETE policy (so DELETE is dead on every
-- table regardless of its grant); the handful of USING(true) SELECT policies
-- (commission_rates, modules, packages, pools, ranks, settings) are
-- intentional public reference/catalog data.
--
-- This migration makes two narrow, additive changes that remove grants
-- confirmed to be genuinely unnecessary, without touching any RLS policy,
-- table, or existing function body, and without changing any behavior any
-- real code path depends on today.
--
-- An attempt at a third change - narrowing the schema-wide default privilege
-- for FUTURE functions so a new one wouldn't automatically default to
-- anon/authenticated EXECUTE - was investigated and isolated-tested, but
-- dropped: `alter default privileges ... revoke execute on functions from
-- public, anon, authenticated` did NOT prevent a freshly created test
-- function from still ending up EXECUTE-able by anon in testing against
-- vantora-trading-test (confirmed twice, including after also revoking from
-- PUBLIC specifically). The exact Postgres mechanism responsible was not
-- fully diagnosed. Rather than ship an unverified change presented as a
-- fix, it is left out entirely - see the F-3 report for this as an open
-- item.
--
-- 1) lesson_catalog: this view has no INSTEAD OF trigger, so its INSERT/
--    UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER grants for anon/authenticated
--    are already 100% inert (Postgres refuses any write to a plain view).
--    Revoking them is pure hygiene - no behavior changes. SELECT for
--    authenticated is explicitly preserved.
--
-- 2) my_balance() / my_rank() / my_team(): self-scoped to auth.uid(), so
--    calling them as anon returns nothing useful, but anon's EXECUTE here
--    (inherited from the function default-privilege rule at creation time)
--    is a real, if low-value, unauthenticated access path with no
--    corresponding use anywhere in the app (confirmed: every .rpc() call to
--    these three in the codebase goes through the session-bound
--    `authenticated` client, gated by requireMember()). Revoked from PUBLIC,
--    re-granted explicitly to authenticated only.
--
-- NOT IN SCOPE (deliberately left untouched - see F-3 report for reasoning):
--   - is_admin() and my_tier(): referenced directly inside RLS USING clauses
--     evaluated under the querying role itself. Removing anon's EXECUTE here
--     would make Postgres unable to evaluate those policies for anon at all,
--     breaking anon's currently-correct, currently-used read paths (e.g.
--     free lessons via the `lessons` table) with a hard permission error,
--     not a narrowing of visible rows. This is required RLS scaffolding, not
--     a vulnerability.
--   - Table/sequence default privileges in `public`: left at the Supabase
--     default. RLS is the verified, consistently-applied gate; narrowing the
--     table-level default would be a bigger structural change with its own
--     new failure mode (a future migration forgetting a table grant,
--     silently breaking an intentionally-public table) traded for a risk
--     that is already covered by verified RLS.
--   - The other 27 tables' dead DELETE grants, and the PUBLIC EXECUTE on
--     trigger/event-trigger functions (guard_profile_update, handle_new_user,
--     rls_auto_enable, every trg_notify_*/trg_trading_*_guard): both
--     provably inert today, but a much larger diff for zero behavior change,
--     and touching trigger-function privileges has a small unnecessary risk
--     around trigger-firing semantics for no security benefit. Left for a
--     separate, explicitly-scoped cleanup if wanted.
-- =============================================================================

-- (1) lesson_catalog: strip dead write-grant residue, keep authenticated's SELECT.
revoke insert, update, delete, truncate, references, trigger
  on public.lesson_catalog
  from anon, authenticated;

-- (2) my_balance/my_rank/my_team: remove from PUBLIC (drops anon's access),
--     keep authenticated working exactly as the app already uses it.
revoke execute on function public.my_balance() from public;
revoke execute on function public.my_rank() from public;
revoke execute on function public.my_team() from public;

grant execute on function public.my_balance() to authenticated;
grant execute on function public.my_rank() to authenticated;
grant execute on function public.my_team() to authenticated;
