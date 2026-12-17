-- =============================================================================
-- Vantora — application-level rate limiting (audit finding F-1)
-- =============================================================================
--
-- PROBLEM
-- -------
-- No rate limiting exists anywhere in the app: login, registration,
-- password-reset requests, withdrawal-request submissions and the
-- NOWPayments webhook are all unthrottled at the application layer.
--
-- MECHANISM CHOICE
-- ----------------
-- Vantora runs on Vercel (serverless, multi-instance, no sticky sessions),
-- so an in-process counter (a plain JS Map, local middleware state, etc.)
-- would be silently per-instance and give no real protection - a request
-- hitting a different lambda instance resets the count to zero. The two
-- usual shared-store choices are a managed Redis-compatible service (e.g.
-- Upstash) or the database the app already has. This migration uses
-- Postgres - the project's own Supabase database, already the single
-- source of truth every request can reach - rather than adding a new paid
-- third-party dependency. Cost: zero additional services, a handful of
-- cheap single-row UPSERTs per guarded request. Trade-off: adds a small
-- amount of database load under attack traffic, which is actually the
-- traffic we want to be cheap to drop - the RPC below does no expensive
-- work and fails in the attacker's disfavor (see "fail safe" below).
--
-- DESIGN
-- ------
-- Fixed-window counter, one row per (bucket key, which already encodes the
-- action + identity + window-rounding). A single atomic
-- `INSERT ... ON CONFLICT ... DO UPDATE` statement both reads and writes the
-- counter, so concurrent requests for the same key cannot race past the
-- limit (no separate read-then-write round trip). Returns the decision and
-- a retry-after estimate as jsonb so callers get a single, simple contract.
--
-- "Fail safe" per the task's explicit requirement: if this RPC itself
-- errors for any reason (e.g. a transient DB hiccup), the caller
-- (lib/rate-limit.ts) treats that as "allow" rather than "deny" - a rate
-- limiter outage must never become an accidental denial-of-service against
-- legitimate members, and the existing database-level guards (withdrawal
-- row lock, hold window, webhook signature+idempotency) remain the real
-- line of defense regardless. This is a documented, deliberate trade-off:
-- "fail open" on an abuse-prevention layer, never "fail open" on the
-- financial-correctness guards underneath it, which are untouched.
--
-- KEYING
-- ------
-- Callers choose the key; this migration does not inspect request
-- internals. The convention used by lib/rate-limit.ts (added alongside
-- this migration) is `<action>:<identity>`, where identity is a normalized
-- client IP for pre-auth actions (login, registration, password reset) and
-- the authenticated member's UUID for the withdrawal-request action - never
-- an email address or password, so this table never stores anything that
-- could itself be used to guess account existence or credentials.
--
-- GRANTS
-- ------
-- The table itself is locked down (no direct SELECT/INSERT/UPDATE for
-- anon/authenticated/service_role) - the RPC is the only way in, and it
-- runs as SECURITY DEFINER with a pinned search_path, matching every other
-- hardened function in this project. EXECUTE is granted to anon (needed:
-- login/registration/password-reset run before a session exists) and to
-- authenticated (needed: the withdrawal-request action runs as the signed-
-- in member). It is NOT granted to service_role deliberately - nothing in
-- this app should be rate-limiting itself from a privileged, trusted
-- context.
-- =============================================================================

begin;

create table public.rate_limit_buckets (
  bucket_key text primary key,
  window_start timestamptz not null,
  count integer not null default 0,
  updated_at timestamptz not null default now()
);

comment on table public.rate_limit_buckets is
  'Shared, serverless-safe fixed-window rate-limit counters. Written only via public.check_rate_limit(). bucket_key is "<action>:<identity>" - identity is a normalized client IP for pre-auth actions or a member UUID for authenticated ones, never an email, password or payment detail.';

alter table public.rate_limit_buckets enable row level security;
-- No policies are created: RLS with zero policies denies all direct access
-- to anon/authenticated by default, even to the function owner's role at
-- the client-request layer - the only path in is the SECURITY DEFINER RPC
-- below, which (as the table owner) is unaffected by RLS on this table.

revoke all on table public.rate_limit_buckets from public, anon, authenticated, service_role;

create or replace function public.check_rate_limit(
  p_bucket_key text,
  p_max_attempts integer,
  p_window_seconds integer
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_window_start timestamptz;
  v_count integer;
  v_now timestamptz := now();
begin
  if p_bucket_key is null or btrim(p_bucket_key) = '' then
    raise exception 'bucket_key is required';
  end if;
  if p_max_attempts is null or p_max_attempts < 1 then
    raise exception 'max_attempts must be at least 1';
  end if;
  if p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'window_seconds must be at least 1';
  end if;

  -- Atomic upsert: if the key is new, or its window has fully elapsed,
  -- start a fresh window at count 1. Otherwise increment the existing
  -- window's count. This single statement is the entire race-condition
  -- guard - two concurrent callers for the same key serialize on the
  -- row's insert/update lock and one of them always sees the other's
  -- effect.
  insert into public.rate_limit_buckets (bucket_key, window_start, count, updated_at)
  values (p_bucket_key, v_now, 1, v_now)
  on conflict (bucket_key) do update
    set count = case
          when rate_limit_buckets.window_start <= v_now - make_interval(secs => p_window_seconds)
            then 1
          else rate_limit_buckets.count + 1
        end,
        window_start = case
          when rate_limit_buckets.window_start <= v_now - make_interval(secs => p_window_seconds)
            then v_now
          else rate_limit_buckets.window_start
        end,
        updated_at = v_now
  returning window_start, count into v_window_start, v_count;

  -- Opportunistic cleanup, not a cron job: on roughly 1 in 200 calls,
  -- delete buckets whose window closed more than a day ago. Bounds table
  -- growth without needing a scheduled job; cheap because it only touches
  -- long-stale rows and runs rarely.
  if (random() < 0.005) then
    delete from public.rate_limit_buckets
    where window_start < v_now - interval '1 day';
  end if;

  if v_count > p_max_attempts then
    return jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'retry_after_seconds', greatest(0, p_window_seconds - extract(epoch from (v_now - v_window_start))::integer)
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'remaining', greatest(0, p_max_attempts - v_count),
    'retry_after_seconds', 0
  );
end;
$function$;

alter function public.check_rate_limit(text, integer, integer) owner to postgres;

revoke execute on function public.check_rate_limit(text, integer, integer) from public, service_role;
grant execute on function public.check_rate_limit(text, integer, integer) to anon, authenticated;

commit;
