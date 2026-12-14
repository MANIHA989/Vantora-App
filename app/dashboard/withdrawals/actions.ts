'use server';

import { revalidatePath } from 'next/cache';
import { requireMember } from '@/lib/auth';
import { checkRateLimit } from '@/lib/rate-limit';

// Audit finding F-1 fix: the full check-then-reserve sequence (wallet set?
// wallet-hold window? available balance vs minimum? already a pending
// request?  then reserve + insert) now runs inside one SECURITY DEFINER
// Postgres function, request_withdrawal() (see
// supabase/migrations/20261213_02_withdrawal_request_lock.sql), called here
// through the session-bound client requireMember() returns - never the
// service-role client - so auth.uid() inside the function resolves to the
// real caller and a member can only ever request a withdrawal for their
// own account. The function takes a row lock on the caller's own profiles
// row before doing anything else, which serializes concurrent calls from
// the same member (a double-click or two tabs can no longer both reserve
// the same balance) without blocking any other member's request.
export async function requestWithdrawal() {
  const { supabase, user } = await requireMember('/dashboard/withdrawals');

  // Audit finding F-1: an additional abuse-prevention layer only - keyed by
  // the authenticated member's own id (never their IP or wallet), so it
  // cannot be used to probe anything about other accounts. This does NOT
  // replace or loosen request_withdrawal()'s own database-level guards
  // (row lock, wallet-change hold window, single-pending-request
  // constraint, balance checks) below - those still run unchanged and are
  // still the actual source of truth for whether a withdrawal is valid.
  // A generous limit: legitimate members essentially never submit this
  // form many times in a few minutes (the single-pending-request guard
  // already stops them succeeding more than once anyway); this mainly
  // blunts a compromised-session script hammering the endpoint.
  const rl = await checkRateLimit(supabase, `withdrawal_request:${user.id}`, 5, 600);
  if (!rl.allowed) {
    const waitMin = Math.max(1, Math.ceil(rl.retryAfterSeconds / 60));
    return { ok: false, error: `Too many requests. Please wait about ${waitMin} minute${waitMin === 1 ? '' : 's'} and try again.` };
  }

  const { data, error } = await supabase.rpc('request_withdrawal').single<{
    ok: boolean;
    error: string | null;
    withdrawal_id: string | null;
    amount_cents: number | null;
  }>();

  if (error) {
    // Postgres/PostgREST-level failure (session expired, RPC not found,
    // unexpected exception) - not one of the function's own ok:false
    // business-rule responses, which are returned as normal data instead.
    return { ok: false, error: 'Could not submit your request. Please try again.' };
  }
  if (!data || !data.ok) {
    return { ok: false, error: data?.error || 'Could not submit your request. Please try again.' };
  }

  revalidatePath('/dashboard/withdrawals');
  revalidatePath('/dashboard');
  return { ok: true };
}
