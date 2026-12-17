-- Rollback for 20261213_14_rate_limiting.sql
-- Drops the rate-limiting function and table entirely. Safe: nothing else
-- in the schema references either object (no foreign keys point at
-- rate_limit_buckets, no other function calls check_rate_limit()).
-- Application code that calls this RPC (lib/rate-limit.ts) is written to
-- fail open on any RPC error, so removing the function does not break
-- login/registration/password-reset/withdrawal - it simply removes the
-- rate-limiting layer, reverting to the pre-migration (unprotected) state.

begin;

drop function if exists public.check_rate_limit(text, integer, integer);
drop table if exists public.rate_limit_buckets;

commit;
