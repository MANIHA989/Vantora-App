-- ROLLBACK for 20261214_16_system_events.sql (F-9)
--
-- Drops exactly what the forward migration created, nothing else.
-- Safe: no other object depends on system_events or log_system_event (the
-- only caller, lib/system-events.ts, already catches and swallows any RPC
-- error, so dropping the function leaves the app running exactly as it
-- does today, pre-F-9 - no application code change required to roll back).

begin;

drop function if exists public.log_system_event(text, text, text, jsonb, text);
drop table if exists public.system_events;

commit;
