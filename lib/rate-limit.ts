// Shared, serverless-safe rate limiting (audit finding F-1).
//
// Backed by the Postgres RPC public.check_rate_limit() (see
// supabase/migrations/20261213_14_rate_limiting.sql) rather than an
// in-process counter: Vantora runs on Vercel across multiple stateless
// lambda instances with no sticky sessions, so a plain JS Map or
// middleware-local counter would silently reset per instance and give no
// real protection. The database is the one piece of state every instance
// can already reach, so it is the rate-limit store too - no new paid
// service, no new dependency.
//
// This client is deliberately NOT the service-role admin client: the RPC
// is granted to anon/authenticated only (see the migration), so calls here
// go through the caller's own session-bound or anon-key Supabase client,
// keeping this layer at the same privilege level as the request it is
// protecting - nothing in the app should rate-limit itself from a
// privileged context.
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';

// For contexts with no cookie-bound session (the NOWPayments webhook route
// handler) that still need to call check_rate_limit(). Uses the public
// publishable key only - the same anon-level privilege the RPC is granted
// to, never the service-role secret key (see the migration's own grants:
// EXECUTE is deliberately NOT granted to service_role). No session
// persistence is needed or wanted for this one-off, stateless call.
export function createAnonClientForRateLimit(): SupabaseClient {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

// FAIL OPEN, on purpose: if the rate-limit RPC itself errors (network
// hiccup, RPC temporarily unavailable, etc.), the request is allowed
// through rather than rejected. A rate limiter outage must never become an
// accidental denial-of-service against legitimate members. This does not
// weaken the real financial/security guards underneath (webhook signature
// verification + idempotency, the withdrawal row lock + hold window,
// Supabase Auth's own account handling) - those are untouched and keep
// working exactly as before, with or without this layer.
export async function checkRateLimit(
  supabase: SupabaseClient,
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  try {
    const { data, error } = await supabase.rpc('check_rate_limit', {
      p_bucket_key: bucketKey,
      p_max_attempts: maxAttempts,
      p_window_seconds: windowSeconds,
    });
    if (error || !data) {
      console.error('check_rate_limit RPC failed - failing open', error?.message);
      return { allowed: true, remaining: maxAttempts, retryAfterSeconds: 0 };
    }
    return {
      allowed: Boolean(data.allowed),
      remaining: Number(data.remaining ?? 0),
      retryAfterSeconds: Number(data.retry_after_seconds ?? 0),
    };
  } catch (err) {
    console.error('check_rate_limit threw - failing open', err);
    return { allowed: true, remaining: maxAttempts, retryAfterSeconds: 0 };
  }
}

// Best-effort client IP for a Server Action/Route Handler request, read
// from the headers Vercel's own edge sets on every request that reaches
// this app (x-forwarded-for / x-real-ip). These are NOT re-derivable by an
// end client bypassing Vercel's edge in this deployment, so they are
// trusted here; this app is not deployed behind any other reverse proxy
// that could inject a spoofed value ahead of Vercel's own. Falls back to a
// fixed string (never throws, never null) so a missing header degrades to
// "one shared bucket" rather than disabling the limiter.
export function clientIpFromHeaders(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const real = headers.get('x-real-ip');
  if (real) return real.trim();
  return 'unknown';
}
