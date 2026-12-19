# Migration-History Reconciliation — 2026-12-18 (isolated test project)

## Scope and method

The isolated test project's own migration ledger
(`supabase_migrations.schema_migrations` on `xcvoipvsnyojmraeoyfp`) records
46 applied entries. Comparing those against the local
`supabase/migrations/` folder (35 files before this round, 38 after) found
37 remote entries with no exactly-matching local filename — more than the
31 estimated in an earlier round's summary; the earlier estimate undercounted
the five `00*` bootstrap-fixture entries and some others. All 37 are
accounted for below.

The ledger's `statements` column stores the **exact SQL text** of every
applied migration, so every item below was investigated by reading that
text back verbatim (read-only `select`), never by guessing from a name,
and cross-checked against the live schema (`pg_proc`, `pg_policies`,
`pg_indexes`, `information_schema`) on both the isolated test project and,
where relevant, Production (read-only in both cases; nothing was applied,
reverted, or modified on Production).

## Findings, by category

### A — Test-project bootstrap/fixture migrations (13 items): no action needed

Production's foundational schema (`profiles`, `ledger`, `orders`,
`packages`, `withdrawals`, `signal_subscriptions`, `is_admin()`,
`handle_new_user()`, `my_balance()`, `my_team()`, education/lessons/
notifications tables, the `profiles` privileged-column guard, etc.)
**predates this repository's tracked migration history** — it was never
captured as a committed migration file for Production itself, the same way
every long-running Supabase project that started before migration tracking
has an undocumented baseline. These 13 entries are the isolated test
project's own catch-up work: recreating that baseline (and, in two cases,
fixing a regression the bootstrap work introduced in itself) so that later
*real* migrations could be tested in isolation. Every one of them says so
explicitly in its own header comment, and each was separately verified
against Production's live schema (`pg_get_functiondef`, `pg_policies`,
grant checks) at the time it was written.

| Migration | What it did | Verified |
|---|---|---|
| `00_prerequisites` | Creates minimal `profiles`/`ledger`/`audit_log`/`is_admin()` + 3 synthetic test identities | Explicitly labeled test fixture; mirrors Production's columns |
| `00b_withdrawals_settings_fixture` | Creates `withdrawals`/`settings` tables | Test fixture |
| `00c_shared_helpers_fixture` | Defines `is_admin()`/`my_balance()` (later corrected by `f12` and `fix_my_balance_return_shape_test_only`) | Test fixture (introduced the only self-inflicted regression in this group, fixed below) |
| `00d_profiles_id_default_fixture` | `alter table profiles alter column id set default gen_random_uuid()` | Test fixture |
| `00e_ecommerce_schema_fixture` | Creates `packages`, `orders`, `entitlements`, `signal_subscriptions`, `upline`, `commission_rates`, `commissions`, `webhook_events`, `credit_commissions_for_order()`, RLS policies | Explicitly labeled "replicates the real production e-commerce schema...exactly as inspected read-only from production" |
| `align_rls_profiles_ledger_upline_withdrawals` | Enables RLS + 5 policies on `profiles`/`ledger`/`upline`/`withdrawals` | Explicitly labeled "Align isolated test project RLS with production" |
| `f12_fix_is_admin_security_definer` | Restores `is_admin()` to `SECURITY DEFINER SET search_path` (undoing `00c`'s regression) | Confirmed live: `is_admin()` is currently `SECURITY DEFINER SET search_path TO 'public'` |
| `add_missing_handle_new_user_trigger_test_only` | Adds `new_referral_code()`, `handle_new_user()`, `on_auth_user_created` trigger | Explicitly labeled "Applied verbatim from production, test project only" |
| `fix_my_balance_return_shape_test_only` | Changes `my_balance()` from scalar to `TABLE(available_cents, pending_cents)` | Explicitly labeled; matches shape used by the 78-assertion test suite |
| `add_missing_my_team_my_rank_test_only` | Adds `my_team()`, `my_rank()` | Explicitly labeled "verified against production...applied verbatim" |
| `add_education_signals_notifications_schema_test_only` | Adds 5 tables + 1 view + 2 functions + 1 trigger for lessons/signals/notifications | Explicitly labeled "reproduces...tables that exist in production...but were never created in this isolated test project" |
| `fix_rls_disabled_test_only` | Enables RLS (was disabled with broad grants) on 4 tables, matching Production's restrictive model | Explicitly labeled |
| `f11_release_available_commissions_exact_prod_copy`, `f11_rate_limiter_exact_prod_copy` | Copies `release_available_commissions()` and a baseline `rate_limit_buckets` table from Production | Explicitly labeled "exact_prod_copy" |
| `f_pools_ranks_exact_prod_copy`, `f_pools_ranks_grant_fix` | Creates `ranks`/`pools`/`pool_payouts`/etc. baseline tables, then a grant fix | Explicitly labeled "exact_prod_copy" |

**No action**: these are one-time, test-environment-only bootstrap
operations. They do not belong in `supabase/migrations/` as ordinary
forward migrations because a genuinely fresh Supabase project (Production
included) does not need them "applied" — it needs the equivalent baseline
schema created by its own initial setup. This is the same category of gap
as the previously-documented, separately-tracked fact that Production's
core schema predates migration tracking entirely (see
`docs/migration-reconciliation-2026-12-17.md` for the Production-side
version of this same finding). **A fresh rebuild of the isolated test
project specifically (as opposed to a brand-new, empty Supabase project)
from `supabase/migrations/` alone will NOT reproduce this baseline** — see
"Is a fresh rebuild safe?" below.

### B — Dev-time test/rollback/reapply churn already captured verbatim in a committed file (7 items): no action needed

| Migrations | Committed file already matching | Verification |
|---|---|---|
| `20261213_13_trigger_guard_search_path_isolated_test`, `..._isolated_rollback_test`, `..._isolated_reapply` | `20261213_13_trigger_guard_search_path.sql` | Full text of the `_isolated_reapply` (final) entry is byte-identical to the committed file |
| `20261213_14_rate_limiting_isolated_test`, `..._isolated_rollback_test`, `..._isolated_reapply` | `20261213_14_rate_limiting.sql` | Full text of the `_isolated_reapply` (final) entry is byte-identical to the committed file |
| `system_events_f9` | `20261214_16_system_events.sql` | Byte-identical; the committed file's own header says "PROPOSED FOR PRODUCTION. NOT APPLIED TO PRODUCTION" |

These are the normal "write it, break it to prove the fix matters, put it
back" pattern of developing a migration directly against a live database
before committing the final file — the committed file already is the final
state. No discrepancy.

### C — Already fully reconciled in a prior round (8 items): no action needed

`f_pools_ranks_exact_prod_copy` (see group A) plus `f_pool_carry_forward`,
`f_rank_highest_only_concurrency_safe`, `f_v3_corrections`,
`f_v4_corrections`, `f_v5_overflow_guards`, `f_v5_overflow_guards_fix` are
the iterative development history of the pool-carry-forward / rank-tie
feature. Its **final, Production-applied** form was already recovered
verbatim (with an MD5 checksum of the ledger text) in a prior round of this
engagement as `20261215074923_pool_rank_v5_carry_forward_highest_rank_corrected.sql`,
whose own header documents the recovery. Re-verified this round: the test
project currently has `pool_carry_forward_log` and `pools.carry_forward_cents`
live, matching that file's intended schema. No further action.

### D — Genuine gaps, reconstructed this round (2 items)

| Migration | What it did | Why it's a real gap | Action |
|---|---|---|---|
| `f7_fk_indexes` + `f7_reconstructed_fk_indexes` (+ its `_rollback_test`/`_restore` dev churn) | Creates 31 foreign-key-column indexes across 23 tables | Purely additive performance indexes with **no local migration file at all** creating them, even though all 31 are confirmed live on both the test project and Production | **New file**: `supabase/migrations/20261218_03_fk_performance_indexes.sql` — all 31 `CREATE INDEX IF NOT EXISTS` statements, recovered verbatim, re-verified against live `pg_indexes` on both projects |
| `f6_rls_perf_scalar_subqueries` | Rewrites 16 RLS policies on 16 tables to wrap `auth.uid()`/`auth.role()` in `(select ...)` for query-plan caching (the Supabase `auth_rls_initplan` lint) | A genuine, logic-preserving performance improvement with **no local migration file**, confirmed live only on the test project — Production still has the unoptimized form | **New file**: `supabase/migrations/20261218_04_rls_perf_scalar_subqueries.sql` — all 16 drop+recreate statements, recovered verbatim, re-verified against live `pg_policies` on the test project. **Not applied to Production** (out of scope; flagged as a future candidate, pending separate approval) |

## Is a fresh database rebuild from the repository safe?

**Partially, with one clearly-scoped caveat.** With this round's two new
files added, `supabase/migrations/` now contains every *incremental*
change this engagement has made or tested, with no further drift beyond
what's documented above.

What it still does **not** contain, and was never going to as part of
this reconciliation, is Production's own foundational baseline schema
(every table, function, trigger and policy created before migration
tracking began — see group A). Running `supabase db reset` /
`supabase migration up` against a genuinely empty Postgres database from
this repository's migrations alone would fail immediately (the first real
migration, `20261208_01_trading_ledger.sql`, references `public.profiles`,
which no migration creates). This is not a new problem introduced by this
engagement or this round — it is an inherited gap from before migration
tracking existed — and reconstructing it in full (every foundational
table, function, trigger, index, and policy, byte-exact) was judged out of
scope for a single round given its size; it is flagged here as the one
remaining structural item, not fixed.

A rebuild of the **isolated test project specifically**, starting from
its current live state (which already has that baseline, bootstrapped by
the group-A migrations above) and applying only the forward migrations in
`supabase/migrations/` from this point on, is safe: ordering was checked
(all new/existing files are additive and idempotent — `CREATE ... IF NOT
EXISTS`, `CREATE OR REPLACE`, `DROP POLICY IF EXISTS`-equivalent drop+
recreate pairs) and produces no conflicts.

## Tests executed and exact results

- `tsc --noEmit`: clean (no code changes this round — only new/no-op SQL
  migration files and documentation).
- `npm run build`: succeeded, 34 routes generated.
- `scripts/full_platform_e2e_test.sql` (unchanged from the prior round):
  78/78 assertions passing, re-run after adding both new migration files
  to confirm no regression — same result.

No application code, RLS policy content, or financial function was
modified by this round's two new migrations beyond the verified
performance-only rewrites described above, so no new application-level
test coverage was needed; the existing 78-assertion suite already
exercises every table and function these two files touch.

## Commit

Both new migration files plus this document were committed locally on
`nowpayments-sandbox-test`. Not pushed, merged, or deployed. Production
was not modified; every Production query in this round was read-only.
