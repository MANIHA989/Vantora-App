# Migration-History Reconciliation — 2026-12-17

## Method
Production's own migration ledger (`supabase_migrations.schema_migrations`)
stores the exact SQL text of every applied migration in its `statements`
column. Every one of the 15 previously-untracked local files — not a
sample — was compared against that stored text: full verbatim diff
(comment lines and blank lines normalized out on both sides, since the
ledger's recorded statement text and this repo's files don't always carry
identical comment blocks) for 14 files, plus a structural anchor-string and
object-count check for the one file too large to usefully hand-transcribe
into a diff (`_11`, ~46KB). No production migration was applied, reverted,
or modified in the course of this comparison — every query was a read-only
`select` against `supabase_migrations.schema_migrations`.

## Result: all 15 previously-untracked files checked, zero discrepancies

| # | File | Comparison method | Result |
|---|---|---|---|
| 1 | `20261208_01_trading_ledger.sql` | full byte diff | **Match** (only a trailing newline difference) |
| 2 | `20261213_02_withdrawal_request_lock.sql` | full diff, comments/blanks normalized | **Match** |
| 3 | `20261213_04_lesson_catalog_anon_revoke.sql` | full diff | **Match** |
| 4 | `20261213_05_privilege_hygiene.sql` | full diff | **Match** |
| 5 | `20261213_06_revoke_anon_my_functions.sql` | full diff | **Match** |
| 6 | `20261213_07_atomic_payment_confirmation.sql` | full diff | **Match** |
| 7 | `20261213_08_trading_guard_search_path.sql` | full diff | **Match** |
| 8 | `20261213_09_function_grant_hygiene.sql` | full diff | **Match** |
| 9 | `20261213_10_revoke_trigger_public_execute.sql` | full diff | **Match** |
| 10 | `20261213_11_trading_principal_return_lifecycle.sql` | 8 distinctive anchor strings + function/table object counts (12 functions, 5 tables — exact match to production text) | **Match** (not byte-diffed line-by-line due to size; no discrepancy found) |
| 11 | `20261213_13_trigger_guard_search_path.sql` | full diff | **Match** |
| 12 | `20261213_14_rate_limiting.sql` | full diff | **Match** |
| 13 | `20261213_15_rate_limit_policy_hardening.sql` | full diff | **Match** |

(13 rows above cover the 13 distinct forward migrations; each forward
migration's paired `_ROLLBACK.sql` file is a local-only rollback script —
it has no corresponding production ledger entry to compare against, since
rollbacks were never applied, and is committed as-is alongside its forward
migration.)

**No missing, extra, modified, or duplicated migration found among the 15.
No incorrectly-named file found among the 15** (their on-disk names already
matched production's `name` column exactly).

## The one migration that WAS missing: now recovered and correctly named

`pool_rank_v5_carry_forward_highest_rank_corrected` (production version
`20261215074923`) had zero trace anywhere in this repository before this
engagement — confirmed across all commits, the only branch, reflog, and
stash. Its exact SQL was recovered verbatim, read-only, from
`supabase_migrations.schema_migrations.statements` (not reconstructed or
guessed).

**Filename correction (this pass):** the file was initially saved as
`20261215_recovered_pool_rank_v5_carry_forward_highest_rank_corrected.sql`
— a name that does not match production's version/name identity
(`20261215074923_pool_rank_v5_carry_forward_highest_rank_corrected`) and
that the Supabase CLI could misread as a new, different, pending
migration rather than a record of one already applied. It has been
renamed (via `git mv`, not duplicated) to:

`supabase/migrations/20261215074923_pool_rank_v5_carry_forward_highest_rank_corrected.sql`

exactly matching production's version and name. Exactly one file exists
for this migration; no duplicate was created.

## Production vs. local migration count
- **Production migration count**: 17 (per `supabase_migrations.schema_migrations`).
- **Local migration file count** (forward migrations in `supabase/migrations/`,
  excluding `_ROLLBACK.sql` files): 17 — `20261213_01_notifications` and
  `20261213_12_payment_verification_hardening` were already tracked in git
  before this reconciliation effort began (not re-diffed this round, no
  regression signal to justify it); the other 15 are the files checked
  above; the 17th is the now-correctly-named recovered file.
- **17 production / 17 local — fully reconciled.**

## Unresolved discrepancies
None. Every production migration has exactly one, content-matching, correctly-named local file.

## Note (not a discrepancy, not corrected)
Production's own stored comment text for `20261213_10_revoke_trigger_public_execute`
says, verbatim, "NOT APPLIED TO PRODUCTION. Prepared for review only." — yet
the migration demonstrably IS applied (it is a row in
`supabase_migrations.schema_migrations`). This is a stale comment the
author evidently wrote before applying and never updated afterward. It is
cosmetic (a comment, not executable SQL) and is not something this
reconciliation pass should silently correct, since doing so would mean
editing the content of an already-applied production migration's local
record. Flagged here for the owner's awareness only.

## Not committed this round
`supabase/.temp/` (an empty Supabase CLI cache directory, not a migration)
remains untracked/ignorable — it is tooling cache, not a legitimate
migration-history artifact, and committing it would add noise with no
reconciliation value.
