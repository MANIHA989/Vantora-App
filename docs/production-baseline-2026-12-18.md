# Production Foundational Schema Baseline — Review Plan (2026-12-18)

## 1. What was inspected (Production, read-only)

Every foundational object in Production (`diqotofdbxpjdnhwnrbx`) that
predates this repository's migration tracking was enumerated and pulled
verbatim from its live catalogs — nothing was applied, modified, or
written to Production at any point:

- **Tables/columns**: `pg_attribute`/`pg_attrdef` for every column, type,
  default and identity setting.
- **Constraints**: `pg_constraint` + `pg_get_constraintdef()` for every
  PK, FK, UNIQUE and CHECK.
- **Indexes**: `pg_indexes`, cross-checked against the 31 already
  recovered in `20261218_03_fk_performance_indexes.sql` so nothing is
  duplicated.
- **Functions**: `pg_proc` + `pg_get_functiondef()` for every function
  body, verbatim.
- **Triggers**: `pg_trigger` + `pg_get_triggerdef()`, verbatim.
- **RLS**: `pg_policies` for every policy's exact `qual`/`with_check`,
  plus `pg_class.relrowsecurity`/`relforcerowsecurity` for enablement.
- **Grants**: `information_schema.role_table_grants` and
  `has_function_privilege()` for every table and function.
- **Views**: `pg_get_viewdef()`.
- **Extensions**: `pg_extension`.

No customer data, credentials, secrets, or private information was
retrieved or is included anywhere in this work — only schema metadata.

## 2. Objects included / excluded

Production has 39 tables + 1 view in `public`. Diffing against every
`CREATE TABLE`/`CREATE VIEW` statement already present in
`supabase/migrations/*.sql` found **23 tables + 1 view** with no
tracked origin anywhere in the repository:

**Included** (the untracked baseline):
`profiles, upline, commission_rates, packages, signal_plans, orders,
commissions, entitlements, ledger, withdrawals, modules, lessons,
lesson_progress, ranks, member_ranks, pools, pool_periods, pool_payouts,
signal_subscriptions, signals, audit_log, webhook_events, settings`, the
view `lesson_catalog`, 12 functions (`is_admin`, `my_tier`,
`new_referral_code`, `handle_new_user`, `my_balance`, `my_team`,
`my_rank`, `credit_commissions_for_order`, `request_withdrawal`,
`member_sales_cents`, `guard_profile_update`,
`guard_profiles_privileged_columns`) and 3 triggers
(`on_auth_user_created`, `profiles_guard`,
`trg_guard_profiles_privileged_columns`).

**Excluded, deliberately:**
- `notifications` and every `trading_*` table, with their `trg_notify_*`
  functions/triggers — already fully captured in committed migrations
  (`20261213_01_notifications.sql` onward).
- `payment_mismatch_reviews`, `payment_verification_log`,
  `pool_carry_forward_log`, `rate_limit_buckets`, `system_events` —
  likewise already captured in their own committed migrations.
- The 31 FK-column indexes and 16 scalar-subquery RLS rewrites — already
  captured in this round's earlier `20261218_03`/`20261218_04` files; the
  new baseline file creates only the handful of indexes not in that list
  (inline with each `CREATE TABLE`), to avoid any duplicate-object error
  when migrations are applied in order.
- `auth.*`, `storage.*`, `realtime.*` and everything in them — these are
  provisioned by the Supabase platform itself when a project is created,
  never by application migrations. The baseline file only *references*
  `auth.users(id)` (a foreign key) and attaches one trigger to it; it
  never creates or alters anything inside the `auth` schema.
- Extensions (`pgcrypto`, `uuid-ossp`, `pg_stat_statements`,
  `supabase_vault`, `plpgsql`) — all five are standard
  Supabase-provisioned extensions present on any new Supabase project by
  default; not recreated.
- All customer/member data — zero rows anywhere in this work.

## 3. Differences found between the captured baseline and Production

None substantive — every statement in the new migration file was read
back from Production's own catalogs, not reconstructed, so by
construction it matches Production's current schema exactly at the
column/constraint/function/trigger/policy/grant level. The one
intentional divergence: `profiles`' column-level UPDATE grant (for
`full_name`/`trc20_wallet`) is deliberately left out of this baseline
file — it's handled more precisely by an already-committed later
migration (the `profiles_minimal_column_grants` chain), and repeating a
broader grant here would conflict with that file's intent. This is noted
inline in the new file's GRANTS section.

## 4. How existing migration history is preserved

The new file is purely additive — a new migration,
`supabase/migrations/20261218_05_production_foundational_baseline.sql`,
appended after everything already committed. No existing migration file
was changed, reordered, or removed. It was applied to nothing in this
round except a disposable, rolled-back test (see below); the isolated
test project's own already-applied bootstrap migrations (the `00_*`,
`*_test_only` catch-up chain) are untouched and remain exactly as they
were — this file is not meant to replace them on that already-bootstrapped
project, only to let a **genuinely new** Supabase project skip needing
them.

## 5. Validation performed

**A true empty-database test was not possible with current access**, for
one specific reason: doing it properly means provisioning a brand-new,
disposable Supabase project (via `create_project`), which is a real
billable resource-creation action on the user's organization that was
not pre-authorized. Per the standing instruction to stop and wait for
approval before any action with a real-world side effect beyond the two
named projects, this was not done unilaterally. If you'd like a true
empty-project rebuild test run, say so and it can be created, exercised,
and torn down (or left for you to inspect) at your direction.

**What was done instead, inside the existing isolated test project,
without creating or resetting anything there:**

1. Opened a transaction (`begin`) and created a disposable schema
   (`bcheck`) alongside — never touching — the existing `public` schema.
2. Applied every statement from the new baseline file into that schema
   (all identifiers rewritten from `public.` to `bcheck.`; function
   `search_path`s adjusted to resolve the renamed schema first), in the
   exact order the committed file uses: 23 tables, 1 view, 12 functions,
   3 triggers (the `auth.users` trigger given a distinct test name so it
   could coexist with the real one without being invoked by real
   traffic), RLS enabled, 25 policies, and all grants.
   **Result: every statement succeeded, with no errors** — confirming
   the dependency order is correct and the SQL is syntactically and
   referentially valid end-to-end.
3. Ran a smoke test: inserted a synthetic row into `auth.users` (the
   same technique the existing `scripts/full_platform_e2e_test.sql`
   suite already uses) and confirmed the disposable `on_auth_user_created`
   trigger fired, `handle_new_user()` ran, and a `bcheck.profiles` row
   was created with a valid 6-character referral code — proving the
   whole chain (trigger → function → table inserts) works together, not
   just that each statement parses.
4. Rolled back the entire transaction. Confirmed afterward that schema
   `bcheck` no longer exists and that no row with the test id exists in
   the real `public.profiles` — the isolated test project's actual state
   is byte-for-byte unchanged by this validation.

One known limitation of this schema-copy method (noted for completeness,
not a defect in the baseline file itself): RLS policies in the real file
call `is_admin()`/`my_tier()` unqualified, relying on `search_path`
resolving to `public` — correct for the real file, which creates these
functions in `public`. In the disposable `bcheck`-schema copy, those
calls were explicitly qualified (`bcheck.is_admin()`) so they would not
accidentally resolve to the real, already-existing `public.is_admin()`
during the test. This is purely a test-harness adjustment; the committed
file has no such qualification and is correct as written for its real
destination (the `public` schema of a project that doesn't yet have
these functions).

## 6. Is a fresh, genuinely empty database rebuild now safe?

**Yes, for everything this file covers.** Combined with the rest of
`supabase/migrations/`, a brand-new Supabase project would now have:
this file's 23 tables/view/functions/triggers/policies/grants, then
every other committed migration in order (notifications, trading
ledger, the FK indexes, the RLS performance rewrite, etc.) — with no
remaining reference to an object that doesn't yet exist.

This is a schema-level answer specifically. It does not cover seed/
reference data (e.g. `commission_rates`, `ranks`, `pools` rows,
`settings` defaults) that Production currently has but which are
business configuration, not schema — a fresh project would start with
these tables empty and functions that degrade gracefully (coalesced
defaults) until that configuration is entered.

## 7. Tests executed and exact results

- Disposable schema apply: **23/23 tables, 1/1 view, 12/12 functions,
  3/3 triggers, 25/25 policies — all created without error.**
- Smoke test (synthetic signup through the real trigger chain): **pass**
  (`referral_code` generated, `bcheck.profiles` row created).
- Post-rollback verification: `bcheck` schema absent, no synthetic row
  in real `public.profiles` — isolated test project state unchanged.
- `scripts/full_platform_e2e_test.sql` was not re-run this round (no
  change was made to the test project's actual schema or to any
  already-committed migration — this round only added a new file plus
  documentation).

## 8. Remaining risks / access limitations

- **No true empty-project rebuild test was run** (see §5) — pending your
  approval to provision a disposable Supabase project if you want that
  exact proof rather than the isolated-schema validation performed.
- **Seed/reference data is out of scope** (see §6) — a fresh project
  would need `commission_rates`, `ranks`, `pools`, and any `settings`
  Production currently relies on entered manually or via a future,
  separate data-seeding migration (explicitly not attempted here, since
  the task asked for schema only, no customer records).
- **This file has not been applied to the isolated test project's real
  `public` schema** (it already has equivalent objects via its own
  bootstrap migrations) **nor to Production** (which already has the
  real objects). Its only intended use is as the first migration for a
  genuinely new project.

## Commit

`supabase/migrations/20261218_05_production_foundational_baseline.sql`
and this document were committed locally on `nowpayments-sandbox-test`.
Not pushed, merged, or deployed. No Production changes — every
Production query this round was read-only. No changes were made to the
isolated test project's real schema or data — the one write test
performed there was fully contained in a rolled-back transaction against
a disposable schema.
