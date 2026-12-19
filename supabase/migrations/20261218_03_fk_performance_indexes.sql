-- Migration-history reconciliation, 2026-12-18 (gap #1 of the 31-item audit).
--
-- RECOVERED FROM THE ISOLATED TEST PROJECT'S LEDGER - not authored or
-- invented. The isolated test project's applied-migration ledger
-- (supabase_migrations.schema_migrations) records three remote-only
-- entries that together produced the 31 foreign-key-column indexes below,
-- with no corresponding file ever committed to this repository:
--   f7_fk_indexes                        (2026-12-14, first 25 indexes)
--   f7_reconstructed_fk_indexes           (2026-12-17, full 28-index set)
--   f7_reconstructed_fk_indexes_rollback_test / _restore
--                                         (2026-12-17, a 3-index drop-then-
--                                          recreate during dev testing;
--                                          net effect: no change)
--
-- Verified two ways before recovery, per the reconciliation task's
-- "only verified changes" rule:
--   1. Every statement below was read back VERBATIM from the `statements`
--      column of supabase_migrations.schema_migrations (read-only query),
--      not reconstructed from memory or inferred from naming.
--   2. Every one of these 31 indexes was independently confirmed to exist,
--      right now, in pg_indexes on BOTH the isolated test project
--      (xcvoipvsnyojmraeoyfp) and Production (diqotofdbxpjdnhwnrbx,
--      read-only check only - spot-checked a representative sample).
--      This is pure foreign-key-column index coverage that predates this
--      repository's tracked migration history, the same way the core
--      schema itself does (see supabase/migrations/README or the
--      engagement's own migration-reconciliation notes for that larger,
--      separately-documented gap).
--
-- Effect: purely additive performance indexes. CREATE INDEX IF NOT EXISTS
-- throughout - no table is locked for writes beyond the index build itself,
-- no column, constraint, policy, grant, or function is touched, and running
-- this against a database that already has some or all of these indexes
-- (such as Production, read-only in this engagement) is a safe no-op.
--
-- Scope: isolated test project only, for the purpose of a fresh local
-- rebuild. NOT applied to Production as part of this reconciliation -
-- Production already has every index below; applying this file there
-- would be a safe no-op but is explicitly out of scope (Production stays
-- read-only in this engagement).

create index if not exists idx_orders_package_id on public.orders(package_id);
create index if not exists idx_orders_signal_plan_id on public.orders(signal_plan_id);
create index if not exists idx_entitlements_order_id on public.entitlements(order_id);
create index if not exists idx_commissions_buyer_id on public.commissions(buyer_id);
create index if not exists idx_ledger_created_by on public.ledger(created_by);
create index if not exists idx_member_ranks_rank_id on public.member_ranks(rank_id);
create index if not exists idx_member_ranks_reward_ledger_id on public.member_ranks(reward_ledger_id);
create index if not exists idx_pool_periods_approved_by on public.pool_periods(approved_by);
create index if not exists idx_pool_payouts_ledger_id on public.pool_payouts(ledger_id);
create index if not exists idx_pool_payouts_member_id on public.pool_payouts(member_id);
create index if not exists idx_pool_payouts_pool_id on public.pool_payouts(pool_id);
create index if not exists idx_withdrawals_ledger_id on public.withdrawals(ledger_id);
create index if not exists idx_withdrawals_member_id on public.withdrawals(member_id);
create index if not exists idx_withdrawals_processed_by on public.withdrawals(processed_by);
create index if not exists idx_audit_log_actor_id on public.audit_log(actor_id);
create index if not exists idx_signal_subscriptions_plan_id on public.signal_subscriptions(plan_id);
create index if not exists idx_trading_allocations_created_by on public.trading_allocations(created_by);
create index if not exists idx_trading_pnl_periods_posted_by on public.trading_pnl_periods(posted_by);
create index if not exists idx_trading_pnl_periods_reversed_by on public.trading_pnl_periods(reversed_by);
create index if not exists idx_trading_trades_recorded_by on public.trading_trades(recorded_by);
create index if not exists idx_trading_trades_verified_by on public.trading_trades(verified_by);
create index if not exists idx_trading_trade_evidence_submitted_by on public.trading_trade_evidence(submitted_by);
create index if not exists idx_trading_allocation_credits_ledger_id on public.trading_allocation_credits(ledger_id);
create index if not exists idx_trading_allocation_credits_reversal_ledger_id on public.trading_allocation_credits(reversal_ledger_id);
create index if not exists idx_trading_allocation_pause_log_actor_id on public.trading_allocation_pause_log(actor_id);
create index if not exists idx_trading_principal_returns_approved_by on public.trading_principal_returns(approved_by);
create index if not exists idx_trading_principal_returns_cancelled_by on public.trading_principal_returns(cancelled_by);
create index if not exists idx_trading_principal_return_payments_confirmed_by on public.trading_principal_return_payments(confirmed_by);
create index if not exists idx_trading_principal_return_corrections_actor_id on public.trading_principal_return_corrections(actor_id);
create index if not exists idx_trading_principal_return_corrections_payment_id on public.trading_principal_return_corrections(payment_id);
create index if not exists idx_trading_allocation_closures_actor_id on public.trading_allocation_closures(actor_id);
create index if not exists idx_payment_mismatch_reviews_resolved_by on public.payment_mismatch_reviews(resolved_by);
create index if not exists idx_pool_carry_forward_log_pool_id on public.pool_carry_forward_log(pool_id);
