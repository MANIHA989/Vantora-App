-- =============================================================================
-- Vantora — pin rate-limit policy server-side, stop trusting caller params
-- (correction found during the F-1 pre-production security review)
-- =============================================================================
--
-- DEFECT FOUND
-- ------------
-- public.check_rate_limit(p_bucket_key, p_max_attempts, p_window_seconds)
-- (migration 20261213_14) trusted p_max_attempts/p_window_seconds verbatim
-- from the caller on EVERY call, including calls against an
-- already-existing bucket_key. EXECUTE on this RPC is granted to anon and
-- authenticated (required: login/signup/forgot-password run before a
-- session exists), which means any caller holding only the public,
-- client-bundled anon key can invoke this RPC directly via PostgREST -
-- bypassing the Next.js app entirely - with a bucket_key matching the
-- app's own convention (e.g. "login:<victim-or-own-ip>"), a self-chosen
-- tiny p_window_seconds, and a huge p_max_attempts.
--
-- The atomic UPSERT's own "has this window elapsed?" check
-- (`window_start <= now() - make_interval(secs => p_window_seconds)`) then
-- sees the caller's artificially short window as already elapsed and
-- resets count to 1, window_start to now() - silently clearing an
-- already-exhausted bucket. Verified exploitable in isolated testing
-- (project xcvoipvsnyojmraeoyfp, 2026-12-13): a bucket exhausted under
-- the app's real login policy (10/300s) was fully reset by a single
-- direct `anon`-role call of `check_rate_limit('login:<ip>', 999999999,
-- 1)`, after which the app's own next check (same key, its real fixed
-- params 10/300) was again ALLOWED. This defeats the login, signup,
-- forgot-password, withdrawal-request and webhook rate limits entirely
-- for anyone willing to call the RPC directly instead of using the app's
-- UI/forms.
--
-- FIX
-- ---
-- The five bucket-key prefixes this app actually uses now have a fixed,
-- hardcoded policy enforced inside the function itself, derived from the
-- bucket_key's prefix (the text before the first ':'). The caller-supplied
-- p_max_attempts/p_window_seconds parameters are accepted (so the
-- function's signature, and therefore every existing call site in
-- lib/rate-limit.ts, app/(auth)/actions.ts, app/dashboard/withdrawals/
-- actions.ts and app/api/nowpayments/webhook/route.ts, is UNCHANGED - no
-- TypeScript file needs to change) but are now IGNORED for these five
-- prefixes: the server-side policy always wins. A bucket_key whose prefix
-- is not one of the five known ones is rejected outright (raise
-- exception) rather than silently falling back to the caller-supplied
-- values - adding a new rate-limited action must go through a deliberate
-- migration to this policy table, not just a new call site with its own
-- numbers.
--
-- This closes the demonstrated attack completely for the five keys the
-- app relies on: no value of p_max_attempts/p_window_seconds a direct
-- caller supplies can change the enforced limit or window for
-- "login:*", "signup:*", "forgot_password:*", "withdrawal_request:*" or
-- "nowpayments_webhook:*" buckets, because those numbers are no longer
-- read from the parameters at all for those prefixes.
--
-- RESIDUAL RISK (disclosed, not fixed by this migration)
-- -------------------------------------------------------
-- This does not add authentication or ownership to a bucket_key itself:
-- an anon caller can still create/increment a bucket for *any* identity
-- string of their own choosing that happens to share a known prefix
-- (e.g. "login:1.2.3.4" for an IP they do not own), which was already
-- true before this fix and is inherent to an IP-keyed, anon-writable
-- rate limiter. What this migration removes is the ability to change the
-- *policy* (limit/window) applied to an existing key - the limit itself
-- is now fixed and un-overridable.
--
-- SCOPE
-- -----
-- Only public.check_rate_limit() is modified (CREATE OR REPLACE - same
-- OID, owner, grants, and search_path pinning as migration 20261213_14).
-- No table, trigger, policy, or other function is touched. No application
-- (TypeScript) file needs to change.
-- =============================================================================

begin;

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
  v_prefix text;
  v_max_attempts integer;
  v_window_seconds integer;
begin
  if p_bucket_key is null or btrim(p_bucket_key) = '' then
    raise exception 'bucket_key is required';
  end if;

  v_prefix := split_part(p_bucket_key, ':', 1);

  -- Server-side policy table. The caller's p_max_attempts/p_window_seconds
  -- arguments are intentionally NOT used for these recognized prefixes -
  -- see header comment above for why.
  case v_prefix
    when 'login' then
      v_max_attempts := 10; v_window_seconds := 300;
    when 'signup' then
      v_max_attempts := 5; v_window_seconds := 900;
    when 'forgot_password' then
      v_max_attempts := 5; v_window_seconds := 900;
    when 'withdrawal_request' then
      v_max_attempts := 5; v_window_seconds := 600;
    when 'nowpayments_webhook' then
      v_max_attempts := 120; v_window_seconds := 60;
    else
      raise exception 'check_rate_limit: unrecognized bucket_key prefix "%" - add it to this function''s policy table before using it', v_prefix;
  end case;

  -- Atomic upsert, unchanged in structure from migration 20261213_14 -
  -- only the source of max_attempts/window_seconds changed, from
  -- parameters to the fixed policy above.
  insert into public.rate_limit_buckets (bucket_key, window_start, count, updated_at)
  values (p_bucket_key, v_now, 1, v_now)
  on conflict (bucket_key) do update
    set count = case
          when rate_limit_buckets.window_start <= v_now - make_interval(secs => v_window_seconds)
            then 1
          else rate_limit_buckets.count + 1
        end,
        window_start = case
          when rate_limit_buckets.window_start <= v_now - make_interval(secs => v_window_seconds)
            then v_now
          else rate_limit_buckets.window_start
        end,
        updated_at = v_now
  returning window_start, count into v_window_start, v_count;

  if (random() < 0.005) then
    delete from public.rate_limit_buckets
    where window_start < v_now - interval '1 day';
  end if;

  if v_count > v_max_attempts then
    return jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'retry_after_seconds', greatest(0, v_window_seconds - extract(epoch from (v_now - v_window_start))::integer)
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'remaining', greatest(0, v_max_attempts - v_count),
    'retry_after_seconds', 0
  );
end;
$function$;

-- Ownership, grants and search_path pinning are already correct from
-- migration 20261213_14 and are preserved by CREATE OR REPLACE (same
-- OID) - re-stated here only for explicitness/idempotency, not because
-- anything needs to change.
alter function public.check_rate_limit(text, integer, integer) owner to postgres;
revoke execute on function public.check_rate_limit(text, integer, integer) from public, service_role;
grant execute on function public.check_rate_limit(text, integer, integer) to anon, authenticated;

commit;
