-- Rollback for 20261213_02_withdrawal_request_lock.sql
-- Drops the new function only. No table, column or constraint was created
-- by the forward migration, so nothing else needs to be reverted.
-- NOT EXECUTED as part of this change - kept in source control for history,
-- exactly like the notifications migration's rollback script.

drop function if exists public.request_withdrawal();
