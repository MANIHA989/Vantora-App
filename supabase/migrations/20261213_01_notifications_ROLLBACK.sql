-- Rollback script for supabase/migrations/20261213_01_notifications.sql
--
-- NOT executed as part of any migration - kept as a separate, clearly
-- named file so it is never accidentally picked up and applied by a
-- migration runner. Run manually, in full, only if the notifications
-- feature needs to be fully removed from a database it was applied to.
--
-- Order matters: triggers must be dropped before the functions they
-- reference (a function can't be dropped while a trigger still points
-- at it), and the event triggers (attached to orders/withdrawals/
-- profiles/etc.) must be dropped before the notifications table itself,
-- since they are separate objects living on OTHER tables and are not
-- removed by dropping that table. Nothing here touches any row of
-- orders, withdrawals, commissions, entitlements, profiles, or any
-- trading_* table - only the notification plumbing is removed.

begin;

-- 1. Drop every event trigger from the tables they were attached to.
drop trigger if exists notify_allocation_credit_reversed_upd on public.trading_allocation_credits;
drop trigger if exists notify_signal_subscription_ins on public.signal_subscriptions;
drop trigger if exists notify_period_reversed_upd on public.trading_pnl_periods;
drop trigger if exists notify_trade_ins on public.trading_trades;
drop trigger if exists notify_allocation_credit_ins on public.trading_allocation_credits;
drop trigger if exists notify_allocation_iu on public.trading_allocations;
drop trigger if exists notify_entitlement_iu on public.entitlements;
drop trigger if exists notify_commission_ins on public.commissions;
drop trigger if exists notify_withdrawal_upd on public.withdrawals;
drop trigger if exists notify_withdrawal_ins on public.withdrawals;
drop trigger if exists notify_order_upd on public.orders;
drop trigger if exists notify_order_ins on public.orders;
drop trigger if exists notify_wallet_upd on public.profiles;
drop trigger if exists notify_new_member_ins on public.profiles;

-- 2. Drop the notifications table's own trigger (table drop in step 4
--    would cascade this anyway, but dropping it explicitly here keeps
--    the ordering fully explicit and makes the script safe to run even
--    if step 4 is ever changed to not cascade).
drop trigger if exists notifications_guard_upd on public.notifications;

-- 3. Drop every function this migration created, now that nothing
--    references them. Signatures must match exactly for a function drop.
drop function if exists public.trg_notify_allocation_credit_reversed();
drop function if exists public.trg_notify_signal_subscription_ins();
drop function if exists public.trg_notify_period_reversed();
drop function if exists public.trg_notify_trade_ins();
drop function if exists public.trg_notify_allocation_credit_ins();
drop function if exists public.trg_notify_allocation_iu();
drop function if exists public.trg_notify_entitlement_upsert();
drop function if exists public.trg_notify_commission_insert();
drop function if exists public.trg_notify_withdrawal_update();
drop function if exists public.trg_notify_withdrawal_insert();
drop function if exists public.trg_notify_order_update();
drop function if exists public.trg_notify_order_insert();
drop function if exists public.trg_notify_wallet_update();
drop function if exists public.trg_notify_new_member();
drop function if exists public.notify_all_admins(text, text, text, text);
drop function if exists public.notify_user(uuid, text, text, text, text, text);
drop function if exists public.guard_notifications_update();

-- 4. Drop the table itself (cascades its own indexes and RLS policies).
drop table if exists public.notifications cascade;

commit;
