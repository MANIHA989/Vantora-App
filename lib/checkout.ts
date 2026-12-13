import { createAdminClient } from '@/lib/supabase/admin';
import { createPayment } from '@/lib/nowpayments';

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

// Marks an order paid and grants whatever it paid for: a course package
// entitlement, or a signals subscription - plus the 7-level commission
// split either way. Shared by the NOWPayments webhook and the manual
// "check now" fallback for local testing. Safe to call more than once for
// the same order - it no-ops if the order is already marked paid.
//
// The order-status transition and every downstream grant (entitlement /
// signal subscription / commissions) happen atomically inside a single
// database transaction, via the confirm_order_payment() RPC
// (migration 20261213_07_atomic_payment_confirmation.sql). This closes a
// race between this function's two callers (the webhook and the member-
// facing "check now" action): previously, a read-check-write done here in
// application code let two concurrent calls both see "not yet paid" before
// either committed, and both then run the granting logic - for signal-plan
// orders this created two separate subscription rows (double duration
// granted for one payment). Locking the order row for the whole operation
// closes that window, and a failure partway through now rolls back the
// status transition too, so a failed grant never leaves an order stuck
// "paid" with something missing - it stays retryable.
export async function markOrderPaid(orderId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const admin = createAdminClient();

  const { data, error } = await admin.rpc('confirm_order_payment', { p_order_id: orderId });

  if (error) {
    console.error('confirm_order_payment failed', error);
    return { ok: false, error: 'Could not confirm this payment. Please try again.' };
  }

  const result = data as { ok: boolean; error?: string; already_paid?: boolean } | null;
  if (!result?.ok) {
    return { ok: false, error: result?.error || 'Could not confirm this payment.' };
  }

  return { ok: true };
}
