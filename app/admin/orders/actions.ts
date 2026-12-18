'use server';

// Server actions for resolving payment-mismatch reviews (migration
// 20261213_12_payment_verification_hardening.sql).
//
// SECURITY: both actions go through the session-bound Supabase client
// from requireAdmin() (same pattern as app/admin/trading/actions.ts),
// never createAdminClient() - admin_recheck_payment_review() and
// admin_reject_payment_review() are granted to `authenticated` only, with
// their own is_admin() check inside, so RLS/auth.uid() is a real, second
// layer under that check. A service-role call would in fact be REJECTED
// at the grant layer (42501), not just redundant.
//
// adminRecheckPaymentReview() does NOT grant anything by itself: it
// re-fetches the payment fresh from NOWPayments right here, then passes
// that fresh data to admin_recheck_payment_review(), which re-runs the
// exact same independent checks confirm_order_payment() always runs. If
// the fresh figures still don't match, this returns the same
// payment_review_required outcome as any other path - there is no way
// for an admin click to force a grant the data doesn't support.

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getPaymentStatus, normalizePaymentId } from '@/lib/nowpayments';

type ActionResult = { ok: true; granted: boolean } | { ok: false; error: string };

function friendlyRpcError(message: string): string {
  if (/JWT|auth\.uid|request\.jwt/i.test(message)) return 'Your session could not be verified. Please refresh and sign in again.';
  if (/42501|permission denied/i.test(message)) return 'You are not authorized for this action.';
  return message;
}

export async function adminRecheckPaymentReview(reviewId: number): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/orders');

  const admin = createAdminClient();
  const { data: review } = await admin
    .from('payment_mismatch_reviews')
    .select('id, order_id, gateway_payment_id, status')
    .eq('id', reviewId)
    .maybeSingle();

  if (!review) return { ok: false, error: 'Review not found.' };
  if (review.status !== 'pending') return { ok: false, error: `This review is already resolved (${review.status}).` };

  // Fresh, authoritative re-fetch from the provider - never trusts stale
  // data from when the mismatch was first logged, and never trusts
  // anything the admin's browser might send.
  let remote;
  try {
    remote = await getPaymentStatus(review.gateway_payment_id);
  } catch {
    return { ok: false, error: 'Could not reach the payment provider. Try again shortly.' };
  }

  const { data, error } = await supabase.rpc('admin_recheck_payment_review', {
    p_review_id: reviewId,
    p_gateway_payment_id: normalizePaymentId(remote.payment_id),
    p_payment_status: remote.payment_status,
    p_actually_paid: remote.actually_paid,
    p_pay_currency: remote.pay_currency,
  });

  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  const result = data as { ok: boolean; error?: string; already_paid?: boolean } | null;

  revalidatePath('/admin/orders');

  if (!result?.ok) {
    // Still mismatched against fresh data - stays in the review queue.
    return { ok: true, granted: false };
  }
  return { ok: true, granted: true };
}

export async function adminRejectPaymentReview(reviewId: number, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/orders');

  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'Enter a reason for rejecting this review.' };

  const { error } = await supabase.rpc('admin_reject_payment_review', {
    p_review_id: reviewId,
    p_reason: clean,
  });

  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/orders');
  return { ok: true, granted: false };
}

// Refund-review decisions (migration 20261218_07_refund_admin_review.sql).
//
// Deliberately goes through the session-bound client from requireAdmin(),
// never createAdminClient() - record_commission_refund_review() has its
// own internal is_admin() check and is granted to `authenticated`, so
// RLS/auth.uid() is a real second layer under that check, same pattern as
// the two actions above. A service-role call would work too (the function
// is granted to service_role as well, for the cron/webhook path if ever
// needed), but routing admin-initiated actions through the user's own
// session is the established convention here.
//
// This action can only ever update a commission_refund_reviews row's own
// review fields (status/decision/reason/reviewed_by/reviewed_at) - it has
// no path to touch commissions, ledger, or any member balance.
export async function recordCommissionRefundReview(
  reviewId: number,
  decision: string,
  reason: string,
): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/orders');

  const cleanDecision = decision.trim();
  const cleanReason = reason.trim();
  if (!cleanDecision) return { ok: false, error: 'Enter a decision.' };
  if (!cleanReason) return { ok: false, error: 'Enter a reason for this decision.' };

  const { data, error } = await supabase.rpc('record_commission_refund_review', {
    p_review_id: reviewId,
    p_decision: cleanDecision,
    p_reason: cleanReason,
  });

  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  const result = data as { ok: boolean; error?: string } | null;
  if (!result?.ok) {
    const messages: Record<string, string> = {
      decision_required: 'Enter a decision.',
      reason_required: 'Enter a reason for this decision.',
      review_not_found: 'This review could not be found.',
      already_reviewed: 'This review has already been recorded.',
    };
    return { ok: false, error: messages[result?.error ?? ''] ?? result?.error ?? 'Could not record this decision.' };
  }

  revalidatePath('/admin/orders');
  return { ok: true, granted: true };
}
