-- Rollback for 20261213_15_rate_limit_policy_hardening.sql
--
-- Restores check_rate_limit() to the exact pre-correction body from
-- migration 20261213_14 - once again trusting p_max_attempts/
-- p_window_seconds verbatim from the caller on every call.
--
-- WARNING: this rollback deliberately reintroduces the defect this
-- migration fixed (any anon/authenticated caller invoking the RPC
-- directly can reset or loosen any bucket's effective policy). It exists
-- only so the forward migration can be tested/reverted symmetrically in
-- isolation; it is not a safe state for production. CREATE OR REPLACE
-- again preserves OID/owner/grants.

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
