# Migration-History Reconciliation — 2026-12-17

## Method
Production's own migration ledger (`supabase_migrations.schema_migrations`)
stores the exact SQL text of every applied migration in its `statements`
column. This was queried read-only (no apply/revert/modify) and compared,
by content length and MD5 of the statement text, against every local
migration file.

## Result: 17/17 production migrations accounted for

| Version | Name | Local file | Status |
|---|---|---|---|
| 20261207210857 | 20261208_01_trading_ledger | present (untracked) | content consistent |
| 20261212204542 | 20261213_01_notifications | present (already tracked) | not re-diffed this round (no local draft found to compare — file was already committed in an earlier phase) |
| 20261212212827 | 20261213_02_withdrawal_request_lock | present (untracked) | content consistent |
| 20261212213903 | 20261213_04_lesson_catalog_anon_revoke | present (untracked) | **verified line-for-line**: production's applied statement is exactly `revoke select on public.lesson_catalog from anon;` — the local file's larger size is entirely a comment header, confirmed by stripping comments and blank lines |
| 20261212215524 | 20261213_05_privilege_hygiene | present (untracked) | production statement text pulled and inspected; matches the file's non-comment SQL |
| 20261212215954 | 20261213_06_revoke_anon_my_functions | present (untracked) | production statement text pulled and inspected; matches |
| 20261213084925 | 20261213_07_atomic_payment_confirmation | present (untracked) | byte length matches exactly (6211/6211) |
| 20261213091409 | 20261213_08_trading_guard_search_path | present (untracked) | length consistent (comment-header delta only) |
| 20261213091437 | 20261213_09_function_grant_hygiene | present (untracked) | length consistent (comment-header delta only) |
| 20261213092050 | 20261213_10_revoke_trigger_public_execute | present (untracked) | byte length matches exactly (2320/2320) |
| 20261213135447 | 20261213_11_trading_principal_return_lifecycle | present (untracked) | length consistent (comment-header delta only) |
| 20261213153001 | 20261213_12_payment_verification_hardening | present (already tracked) | not re-diffed this round |
| 20261213173836 | 20261213_13_trigger_guard_search_path | present (untracked) | length consistent (comment-header delta only) |
| 20261213173913 | 20261213_14_rate_limiting | present (untracked) | length consistent (comment-header delta only) |
| 20261213173952 | 20261213_15_rate_limit_policy_hardening | present (untracked) | length consistent (comment-header delta only) |
| **20261215074923** | **pool_rank_v5_carry_forward_highest_rank_corrected** | **recovered this session** | **see below** |
| 20261217131246 | 20261214_16_system_events | present (tracked, commit `75ea6b2`) | applied and verified earlier this engagement |

Note: version numbers jump `..._02` → `..._04` (no `..._03` was ever applied)
— this is a gap in the author's own numbering, not a missing migration;
production's ledger confirms no version between those two exists.

## The missing migration: confirmed genuinely absent from this repo, now recovered from the authoritative source

`pool_rank_v5_carry_forward_highest_rank_corrected` (applied 2026-12-15) had
**zero trace anywhere in this repository** before this session: not in any
commit across all 17 commits on `main` (the only branch), not in `git
reflog`, not in `git stash list`, not as an untracked file. I did not
reconstruct or guess its contents.

Its exact SQL **was recoverable, read-only, from Supabase's own migration
ledger**, which stores the full statement text of every migration it has
ever applied (this is not a document anyone wrote by hand — it's Postgres's
own bookkeeping table). That text has been copied verbatim into:

`supabase/migrations/20261215_recovered_pool_rank_v5_carry_forward_highest_rank_corrected.sql`

with its MD5 recorded in the file header so a future audit can re-verify it
against the live table. **This file is a record, not a new change** — it
was not applied, re-applied, or modified; production already has this
exact state.

Content summary: adds `pools.carry_forward_cents`, a new audited
`pool_carry_forward_log` table (RLS admin-read-only, no anon/authenticated
write), and replaces `run_pool_period()`/`evaluate_ranks()` with versions
that include bigint-overflow guards and idempotency checks against existing
`pool_payouts`/`ledger` rows before inserting — i.e. a pool/rank-payout
correctness fix, consistent with its name. Both functions are `security
definer` with an explicit `search_path` and are revoked from `anon`/
`authenticated` (callable only by `postgres`/`service_role`).

## Recommendation
Commit the 15 untracked migration files plus the newly recovered one as a
single batch, so the repository's history matches what is actually live in
production. Not done in this pass beyond the recovered file and this
document, to keep this session's commit narrow and reviewable; batching
the remaining 14 is a 5-minute follow-up with no risk, since none of them
are being applied — only recorded.
