#!/usr/bin/env bash
# Genuine two-connection concurrency test for post_trading_pnl_period() and
# reverse_trading_pnl_period(). NOT EXECUTED by me anywhere - a single SQL
# script (and this session's single psql/execute_sql access) cannot open two
# real database connections at once, so the locking logic in the migration
# has only been proven by inspection and by sequential calls so far. This
# script is the actual two-connection proof; run it yourself against a
# throwaway/non-production database (set DATABASE_URL first).
#
# What it proves:
#   1. Two concurrent post_trading_pnl_period() calls on the SAME period
#      never both credit it (the second must be a safe no-op, not a
#      duplicate credit) - this is what the FOR UPDATE lock on the period
#      row, plus the unique(allocation_id, period_id) constraint, is for.
#   2. A concurrent post and reverse on the same period serialize rather
#      than race - one must complete before the other proceeds, never an
#      interleaving that leaves the ledger/period in an inconsistent state.
#
# Usage:
#   export DATABASE_URL=postgres://...   # a non-production database only
#   ./20261208_02_trading_ledger_concurrency.sh
#
# Requires: psql, and that the trading_ledger migration (and its
# prerequisite schema: profiles, ledger, audit_log, is_admin()) already
# exists in the target database, with at least one real admin profile id
# and one real member profile id to substitute below.
#
# REVISION 5: every RPC call below sets request.jwt.claim.sub to ADMIN_ID
# via set_config() immediately before the call, instead of passing an
# actor-id parameter - the parameter no longer exists on any of these
# functions, which now authorize via auth.uid() exclusively. This is
# session-level (is_local = false, third argument), not transaction-
# local, because each psql -c invocation here is its own fresh
# connection running in implicit autocommit - there is no multi-
# statement transaction for a `true` (local) setting to be scoped to.
# DATABASE_URL should connect as the table-owning role (object-owner
# EXECUTE bypass), exactly as the main test file requires - auth.uid()
# is still read from this GUC regardless of which Postgres role the
# connection itself is in.

set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to a NON-PRODUCTION database before running this}"
ADMIN_ID="${ADMIN_ID:?Set ADMIN_ID to a real profiles.id with role='admin'}"
MEMBER_ID="${MEMBER_ID:?Set MEMBER_ID to a real profiles.id}"

SETUP_SQL=$(cat <<SQL
begin;
select set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
select public.create_trading_allocation('${MEMBER_ID}'::uuid, 100000, 'concurrency test', now() - interval '1 day') as alloc_id \gset
select public.record_trading_trade('BTC/USDT','long', now() - interval '2 hours', now() - interval '1 hour', 5000, 'concurrency test trade') as trade_id \gset
select public.submit_trade_evidence(:'trade_id'::uuid, 'manual', 'concurrency test ref');
select public.verify_trading_trade(:'trade_id'::uuid);
select public.open_trading_pnl_period(now() - interval '2 hours', now() - interval '1 hour' + interval '1 second') as period_id \gset
commit;
select :'period_id' as period_id;
SQL
)

echo "--- Setting up one allocation, one verified trade, one draft period ---"
PERIOD_ID=$(psql "$DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "$SETUP_SQL" | tail -1)
echo "period_id = $PERIOD_ID"

echo "--- Test 1: two concurrent post_trading_pnl_period() calls, same period ---"
# Each background psql opens its OWN connection. Both call post at (as
# close as the OS scheduler allows to) the same instant; the FOR UPDATE
# lock on the period row means one blocks until the other's transaction
# commits, then sees status <> 'draft' and returns as a no-op.
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select public.post_trading_pnl_period('${PERIOD_ID}'::uuid);" ) &
PID1=$!
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select public.post_trading_pnl_period('${PERIOD_ID}'::uuid);" ) &
PID2=$!
wait "$PID1" "$PID2"

CREDIT_ROWS=$(psql "$DATABASE_URL" -X -q -t -A -c "select count(*) from public.trading_allocation_credits where period_id = '${PERIOD_ID}'::uuid;")
LEDGER_ROWS=$(psql "$DATABASE_URL" -X -q -t -A -c "select count(*) from public.ledger where type = 'trading_pnl' and ref_id = '${PERIOD_ID}';")

echo "credit rows for this period: $CREDIT_ROWS (must be 1)"
echo "ledger rows for this period: $LEDGER_ROWS (must be 1)"
if [[ "$CREDIT_ROWS" != "1" || "$LEDGER_ROWS" != "1" ]]; then
  echo "FAIL: concurrent double-post produced duplicate credits/ledger rows"
  exit 1
fi
echo "PASS: concurrent double-post did not duplicate the credit"

echo "--- Test 2: concurrent post (no-op retry) + reverse, same period ---"
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select public.post_trading_pnl_period('${PERIOD_ID}'::uuid);" ) &
PID3=$!
(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claim.sub', '${ADMIN_ID}', false); select public.reverse_trading_pnl_period('${PERIOD_ID}'::uuid, 'concurrency test reversal');" ) &
PID4=$!
wait "$PID3" "$PID4"

FINAL_STATUS=$(psql "$DATABASE_URL" -X -q -t -A -c "select status from public.trading_pnl_periods where id = '${PERIOD_ID}'::uuid;")
echo "final period status: $FINAL_STATUS (must be reversed)"
if [[ "$FINAL_STATUS" != "reversed" ]]; then
  echo "FAIL: unexpected final status after concurrent post+reverse"
  exit 1
fi
echo "PASS: concurrent post+reverse serialized correctly, final status is reversed"

echo "All concurrency tests passed. Clean up this allocation/trade/period manually - this script does not roll back."
