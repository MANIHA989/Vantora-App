-- Rollback for 20261213_07_atomic_payment_confirmation.sql
-- NOT EXECUTED. Restores the pre-migration state: no confirm_order_payment
-- RPC, no unique constraint on signal_subscriptions.order_id.
--
-- Note: this reverts the database objects only. If lib/checkout.ts's
-- markOrderPaid() has already been changed to call confirm_order_payment(),
-- that application change must be reverted FIRST (or at the same time),
-- since markOrderPaid() would otherwise call a function that no longer
-- exists.

drop function if exists public.confirm_order_payment(uuid);

alter table public.signal_subscriptions
  drop constraint if exists signal_subscriptions_order_id_key;
