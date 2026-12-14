#!/usr/bin/env bash
# Genuine two-connection concurrency test for the migration-11 principal-
# return lifecycle (approve_principal_return / confirm_principal_return_payment).
#
# NOT EXECUTED by me anywhere. This session's execute_sql tool only ever
# opens one connection per call - two "parallel" tool calls were tried and
# confirmed (via pg_backend_pid() and clock_timestamp()) to be dispatched
# sequentially by the harness, never truly overlapping, so no genuine lock-
# contention has been observed for this feature yet. This script is the
# actual two-connection proof: run it yourself, with real psql and a
# DATABASE_URL, against the isolated vantora-trading-test project only.
#
# What it proves:
#   1. Two concurrent confirm_principal_return_payment() calls against the
#      SAME pending return never both succeed in a way that double-counts:
#      the lock ordering inside the RPC (return row first, then allocation
#      row, both FOR UPDATE) means the second call blocks until the first
#      commits, then re-checks total_principal_returned_cents and the
#      requested_amount_cents ceiling - exceeding either must be rejected,
#      not silently summed past the limit.
#   2. Two concurrent approve_principal_return() calls against the SAME
#      allocation never both succeed: the partial unique index
#      (trading_principal_returns_one_open_per_allocation) means at most
#      one ends up with a pending_payment row; the loser must see
#      {ok:false, error:'return_already_pending'} (or a unique-violation
#      surfaced as a Postgres error), never a second open approval.
#
# Usage:
#   export DATABASE_URL=postgres://...   # vantora-trading-test ONLY
#   export ADMIN_ID=<a real profiles.id with role='admin'>
#   export MEMBER_ID=<a real profiles.id>
#   ./20261213_04_principal_return_concurrency.sh
#
# Requires: psql, and that migration 11 (and its prerequisite trading-ledger
# migration) already exists in the target database.

set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to a NON-PRODUCTION database before running this}"
ADMIN_ID="${ADMIN_ID:?Set ADMIN_ID to a real profiles.id with role='admin'}"
MEMBER_ID="${MEMBER_ID:?Set MEMBER_ID to a real profiles.id}"

# Hard safety guard, identical in spirit to the other concurrency scripts in
# this directory: refuse to run against anything but the isolated
# vantora-trading-test project, whatever DATABASE_URL is passed in.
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

SETUP_SQL=$(cat <<SQL
begin;
select set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
select public.create_trading_allocation('${MEMBER_ID}'::uuid, 50000, 'concurrency test (principal return)', now() - interval '1 day') as alloc_id \gset
-- Pause it immediately - settlement readiness requires paused status with
-- no unverified/unclaimed trades and no open draft period, which a brand
-- new allocation with no trades already satisfies once paused.
select public.pause_trading_allocation(:'alloc_id'::uuid, 'concurrency test setup');
commit;
select :'alloc_id' as alloc_id;
SQL
)

echo "--- Setting up one paused allocation with no trades (settlement-ready) ---"
ALLOC_ID=$(psql "$DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "$SETUP_SQL" | tail -1)
echo "alloc_id = $ALLOC_ID"

echo "--- Test 1: two concurrent approve_principal_return() calls, same allocation ---"
# Each background psql opens its OWN connection. Both attempt to approve a
# return for the SAME allocation at (as close as the OS scheduler allows to)
# the same instant. The partial unique index means at most one can end up
# pending_payment.
OUT1=$(mktemp)
OUT2=$(mktemp)
(psql "$DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select public.approve_principal_return('${ALLOC_ID}'::uuid, 10000, 'concurrency test approval A', 'concA');" > "$OUT1" 2>&1) &
PID1=$!
(psql "$DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select public.approve_principal_return('${ALLOC_ID}'::uuid, 10000, 'concurrency test approval B', 'concB');" > "$OUT2" 2>&1) &
PID2=$!
wait "$PID1" "$PID2" || true

OPEN_RETURNS=$(psql "$DATABASE_URL" -X -q -t -A -c "select count(*) from public.trading_principal_returns where allocation_id = '${ALLOC_ID}'::uuid and status = 'pending_payment';")
echo "open (pending_payment) returns for this allocation: $OPEN_RETURNS (must be 1, not 2)"
if [[ "$OPEN_RETURNS" != "1" ]]; then
  echo "FAIL: concurrent double-approval produced more than one open return"
  cat "$OUT1" "$OUT2"
  exit 1
fi
echo "PASS: concurrent double-approval did not produce two open returns"

RETURN_ID=$(psql "$DATABASE_URL" -X -q -t -A -c "select id from public.trading_principal_returns where allocation_id = '${ALLOC_ID}'::uuid and status = 'pending_payment' limit 1;")

echo "--- Test 2: two concurrent confirm_principal_return_payment() calls, same return, amounts that together exceed the approved 100.00 USDT ---"
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select * from public.confirm_principal_return_payment('${RETURN_ID}'::uuid, 7000, 'USDT', 'concurrency test payment A', 'payA');") &
PID3=$!
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select * from public.confirm_principal_return_payment('${RETURN_ID}'::uuid, 7000, 'USDT', 'concurrency test payment B', 'payB');") &
PID4=$!
wait "$PID3" "$PID4" || true

TOTAL_PAID=$(psql "$DATABASE_URL" -X -q -t -A -c "select coalesce(sum(amount_cents),0) from public.trading_principal_return_payments where return_id = '${RETURN_ID}'::uuid;")
echo "total paid against this return: $TOTAL_PAID cents (must be <= 10000, the approved amount - never both 7000s summed to 14000)"
if [[ "$TOTAL_PAID" -gt 10000 ]]; then
  echo "FAIL: concurrent payment confirmations exceeded the approved amount - double-counting occurred"
  exit 1
fi
echo "PASS: concurrent payment confirmations did not exceed the approved amount"

rm -f "$OUT1" "$OUT2"
echo "All principal-return concurrency tests passed. Clean up this allocation/return/payments manually - this script does not roll back."
