import { createAdminClient } from '@/lib/supabase/admin';
import { createPayment, normalizePaymentId } from '@/lib/nowpayments';

function siteUrl() {
  return process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
}

type Product = 'course' | 'signals';

// Core checkout logic, shared by the server action (form submit from inside
// the app) and the GET route (plain "Buy" links on static pages). `slug` is
// a packages.slug for a course, or a signal_plans.slug for a signals plan.
// Returns the new order's id, or an error message to show the member.
export async function beginCheckout(
  memberId: string,
  product: Product,
  slug: string,
): Promise<{ orderId: string } | { error: string }> {
  const admin = createAdminClient();

  const table = product === 'course' ? 'packages' : 'signal_plans';
  const { data: item } = await admin
    .from(table)
    .select('id, slug, name, price_cents, active')
    .eq('slug', slug)
    .eq('active', true)
    .single();

  if (!item) return { error: 'That is not available right now.' };

  const { data: order, error: orderError } = await admin
    .from('orders')
    .insert({
      member_id: memberId,
      package_id: product === 'course' ? item.id : null,
      signal_plan_id: product === 'signals' ? item.id : null,
      amount_cents: item.price_cents,
      status: 'pending',
      gateway: 'nowpayments',
    })
    .select('id')
    .single();

  if (orderError || !order) return { error: 'Could not start checkout. Please try again.' };

  try {
    const payment = await createPayment({
      orderId: order.id,
      priceUsd: item.price_cents / 100,
      description: item.name,
      ipnCallbackUrl: `${siteUrl()}/api/nowpayments/webhook`,
    });

    await admin
      .from('orders')
      .update({
        gateway_payment_id: payment.payment_id,
        pay_address: payment.pay_address,
        pay_amount: payment.pay_amount,
        pay_currency: payment.pay_currency,
      })
      .eq('id', order.id);
  } catch (err) {
    console.error('NOWPayments createPayment failed', err);
    await admin.from('orders').update({ status: 'expired' }).eq('id', order.id);
    return { error: 'The payment provider could not be reached. Please try again shortly.' };
  }

  return { orderId: order.id };
}

// What the caller claims about a payment - the webhook's signed IPN body,
// or a fresh getPaymentStatus() re-fetch. markOrderPaid() does NOT trust
// any of this on its own: it is passed straight through to the
// confirm_order_payment() RPC, which independently re-verifies the
// identifier, status, currency and amount against the order's own stored
// values before granting anything (migration
// 20261213_12_payment_verification_hardening.sql). A caller cannot shortcut
// verification by fabricating this object - the database checks it either
// way.
export type PaymentConfirmationInput = {
  gatewayPaymentId: string | number;
  paymentStatus: string;
  actuallyPaid: number;
  payCurrency: string;
  source: 'webhook' | 'member_check' | 'admin_recheck';
};

export type MarkOrderPaidResult =
  | { ok: true; alreadyPaid: boolean }
  | { ok: false; error: string; reviewId?: number };

// Marks an order paid and grants whatever it paid for: a course package
// entitlement, or a signals subscription - plus the 7-level commission
// split either way. Shared by the NOWPayments webhook and the manual
// "check now" fallback. Safe to call more than once for the same order -
// it no-ops if the order is already marked paid.
//
// The order-status transition and every downstream grant (entitlement /
// signal subscription / commissions) happen atomically inside a single
// database transaction, via the confirm_order_payment() RPC
// (migration 20261213_12_payment_verification_hardening.sql, which
// replaced the original migration 07 version). This function no longer
// just tells the database "mark this order paid" - it passes through the
// payment data the caller has (from the signed webhook body, or a fresh
// provider re-fetch), and the RPC independently re-verifies all of it
// (payment identifier binding, payment_status === 'finished' only,
// currency match, and exact amount) before granting anything. A mismatch
// never silently succeeds or silently fails: it routes the order to a
// persistent admin review queue (payment_mismatch_reviews) and this
// function surfaces that as a distinct `payment_review_required` outcome
// rather than a generic failure.
//
// Locking the order row for the whole RPC call also closes a race between
// this function's two callers (the webhook and the member-facing "check
// now" action): a read-check-write done in application code could let two
// concurrent calls both see "not yet paid" before either committed, and
// both then run the granting logic - for signal-plan orders this created
// two separate subscription rows (double duration granted for one
// payment). A failure partway through rolls back the status transition
// too, so a failed grant never leaves an order stuck "paid" with
// something missing - it stays retryable.
export async function markOrderPaid(
  orderId: string,
  payment: PaymentConfirmationInput,
): Promise<MarkOrderPaidResult> {
  const admin = createAdminClient();

  const { data, error } = await admin.rpc('confirm_order_payment', {
    p_order_id: orderId,
    p_gateway_payment_id: normalizePaymentId(payment.gatewayPaymentId),
    p_payment_status: payment.paymentStatus,
    p_actually_paid: payment.actuallyPaid,
    p_pay_currency: payment.payCurrency,
    p_source: payment.source,
  });

  if (error) {
    console.error('confirm_order_payment failed', error);
    return { ok: false, error: 'Could not confirm this payment. Please try again.' };
  }

  const result = data as
    | { ok: true; already_paid: boolean }
    | { ok: false; error: string; review_id?: number; reason?: string; provider_status?: string }
    | null;

  if (!result) {
    return { ok: false, error: 'Could not confirm this payment.' };
  }

  if (!result.ok) {
    return { ok: false, error: result.error, reviewId: result.review_id };
  }

  return { ok: true, alreadyPaid: result.already_paid };
}
