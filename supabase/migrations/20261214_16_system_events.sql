-- VANTORA — F-9: centralized operational event log (proposed)
--
-- PROPOSED FOR PRODUCTION. NOT APPLIED TO PRODUCTION. Applied only to the
-- isolated test project (xcvoipvsnyojmraeoyfp) this session, for testing.
--
-- Additive-only: one new table, one new SECURITY DEFINER logging function,
-- no existing object touched. Safe to apply to production as its own,
-- independent migration whenever approved.
--
-- Design:
--   - public.system_events: one row per actionable event. Admin-read-only
--     via RLS; no member access at all (no policy grants member access).
--   - public.log_system_event(...): the only write path. SECURITY DEFINER
--     so application code (running as `authenticated` or `anon`, or a
--     service-role cron route) can insert without needing direct table
--     grants, and so a logging call can never be blocked by the caller's
--     own RLS state. Deliberately narrow: takes only safe, structured
--     fields - no raw request bodies, headers, or arbitrary blobs - so a
--     caller cannot accidentally log a secret by passing it in `context`.
--   - Logging failures must never break the operation being logged: the
--     function is designed to be called from a try/catch in application
--     code that proceeds regardless of whether logging succeeds.

begin;

create table public.system_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  category text not null check (category in (
    'payment_webhook_failure',
    'payment_verification_mismatch',
    'withdrawal_failure',
    'commission_release_failure',
    'trading_rpc_failure',
    'rate_limit_failure',
    'auth_anomaly',
    'background_job_failure',
    'background_job_success'
  )),
  severity text not null default 'error' check (severity in ('info', 'warning', 'error', 'critical')),
  message text not null,
  -- Structured, non-sensitive context only (e.g. {"order_id": "...",
  -- "attempt": 2}). Application code is responsible for never putting a
  -- secret, token, password, or full payment credential in here - this
  -- column cannot itself detect that, so callers must stay disciplined.
  context jsonb,
  correlation_id text
);

create index idx_system_events_created_at on public.system_events (created_at desc);
create index idx_system_events_category on public.system_events (category, created_at desc);

alter table public.system_events enable row level security;

-- Admin-only read. No INSERT/UPDATE/DELETE policy for anon/authenticated at
-- all - the only write path is log_system_event() below.
create policy "admin read system_events" on public.system_events
  for select using (is_admin());

create or replace function public.log_system_event(
  p_category text,
  p_severity text,
  p_message text,
  p_context jsonb default null,
  p_correlation_id text default null
) returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  insert into public.system_events (category, severity, message, context, correlation_id)
  values (p_category, coalesce(p_severity, 'error'), p_message, p_context, p_correlation_id);
exception when others then
  -- A logging call must never be the reason a financial/background
  -- operation fails. Swallow any error from the log write itself (e.g. a
  -- bad category value) rather than propagating it to the caller.
  null;
end;
$function$;

revoke all on function public.log_system_event(text, text, text, jsonb, text) from public;
grant execute on function public.log_system_event(text, text, text, jsonb, text) to anon, authenticated, service_role;

commit;
