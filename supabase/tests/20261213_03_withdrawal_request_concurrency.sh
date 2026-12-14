#!/usr/bin/env bash
# Genuine two-connection concurrency test for request_withdrawal() (audit
# finding F-1 fix). NOT EXECUTED by me anywhere - this sandbox has psql
# installed but no network path to the Supabase Postgres host, and this
# session's execute_sql tool only ever opens one connection per call, so the
# FOR UPDATE locking in the migration has only been proven here by direct
# inspection and by sequential calls (see 20261213_02_withdrawal_request_lock_test.sql).
# This script is the actual two-connection proof - run it yourself against a
# throwaway/non-production database (set DATABASE_URL first), exactly like
# its sibling 20261208_02_trading_ledger_concurrency.sh.
#
# What it proves:
#   Two concurrent request_withdrawal() calls from the SAME member never
#   both succeed in reserving the member's balance - the `SELECT ... FOR
#   UPDATE` on that member's profiles row means the second call blocks
#   until the first's transaction commits, then correctly sees either the
#   zeroed-out balance or the already-'requested' withdrawal and returns
#   ok=false, rather than reserving the same money twice.
#
# Usage:
#   export DATABASE_URL=postgres://...   # a non-production database only
#   ./20261213_03_withdrawal_request_concurrency.sh
#
# Requires: psql, and that request_withdrawal() (and its prerequisite
# schema: profiles, ledger, withdrawals, settings) already exists in the
# target database, with at least one real member profiles.id that has a
# trc20_wallet set, wallet_updated_at older than the hold window, and a
# ledger balance comfortably above the minimum withdrawal amount.

set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to a NON-PRODUCTION database before running this}"
MEMBER_ID="${MEMBER_ID:?Set MEMBER_ID to a real profiles.id with wallet set, past the hold window, with available balance}"

# Hard safety guard: refuse to run against anything but the isolated
# vantora-trading-test project (ref xcvoipvsnyojmraeoyfp), whatever
# DATABASE_URL is passed in. Production's ref is diqotofdbxpjdnhwnrbx -
# this check fails closed (exits) on production, on any other project, and
# on an unparseable URL, rather than trusting the caller to always get the
# env var right.
PROD_REF="diqotofdbxpjdnhwnrbx"
TEST_REF="xcvoipvsnyojmraeoyfp"
if [[ "$DATABASE_URL" != *"$TEST_REF"* ]]; then
  echo "REFUSING TO RUN: DATABASE_URL does not contain the vantora-trading-test project ref ($TEST_REF)." >&2
  if [[ "$DATABASE_URL" == *"$PROD_REF"* ]]; then
    echo "DATABASE_URL points at PRODUCTION ($PROD_REF). This script must never run against production." >&2
  fi
  exit 1
fi

echo "--- Target check passed: connecting to vantora-trading-test ($TEST_REF) only ---"

echo "--- Balance before ---"
psql "$DATABASE_URL" -X -q -t -A -c "select coalesce(sum(amount_cents),0) from public.ledger where member_id = '${MEMBER_ID}'::uuid;"

echo "--- Test: two concurrent request_withdrawal() calls, same member ---"
# Each background psql opens its OWN connection. Both call the function at
# (as close as the OS scheduler allows to) the same instant; the FOR UPDATE
# lock on the member's profiles row means one blocks until the other's
# transaction commits, then correctly sees the reservation already made.
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${MEMBER_ID}', false); select * from public.request_withdrawal();") &
PID1=$!
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${MEMBER_ID}', false); select * from public.request_withdrawal();") &
PID2=$!
wait "$PID1" "$PID2"

REQUESTED_ROWS=$(psql "$DATABASE_URL" -X -q -t -A -c "select count(*) from public.withdrawals where member_id = '${MEMBER_ID}'::uuid and status = 'requested';")
BALANCE_AFTER=$(psql "$DATABASE_URL" -X -q -t -A -c "select coalesce(sum(amount_cents),0) from public.ledger where member_id = '${MEMBER_ID}'::uuid;")

echo "requested withdrawal rows for this member: $REQUESTED_ROWS (must be 1, not 2)"
echo "ledger balance after both calls: $BALANCE_AFTER (must not be negative)"

if [[ "$REQUESTED_ROWS" != "1" ]]; then
  echo "FAIL: concurrent double-request produced more than one pending withdrawal"
  exit 1
fi
if [[ "$BALANCE_AFTER" -lt 0 ]]; then
  echo "FAIL: concurrent requests drove the member's ledger balance negative"
  exit 1
fi
echo "PASS: concurrent duplicate requests did not double-reserve the balance"

echo "Clean up the test withdrawal/ledger rows for this member manually - this script does not roll back."
