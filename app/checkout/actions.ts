'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { beginCheckout, markOrderPaid } from '@/lib/checkout';
import { getPaymentStatus, isPaymentFinished, normalizePaymentId } from '@/lib/nowpayments';

export async function startCheckout(product: 'course' | 'signals', slug: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const queryKey = product === 'course' ? 'package' : 'signal_plan';
  const landingPage = product === 'course' ? '/courses' : '/signals';
  if (!user) redirect(`/login?next=${encodeURIComponent(`/checkout/start?${queryKey}=${slug}`)}`);

  const result = await beginCheckout(user.id, product, slug);
  if ('error' in result) redirect(`${landingPage}?error=${encodeURIComponent(result.error)}`);
  redirect(`/checkout/${result.orderId}`);
}

// Member-facing "check now" fallback, for when NOWPayments' webhook can't
// reach the app (e.g. local development) or simply hasn't landed yet. Does
// the same order-paid + entitlement-grant + commission work the webhook
// does, via the shared markOrderPaid() - using the SAME verification rule
// as the webhook (only payment_status === 'finished' - see
// lib/nowpayments.ts:isPaymentFinished()), so this path cannot grant
// anything the webhook path wouldn't.
//
// The `.eq('member_id', user.id)` filter below is the existing, unchanged
// protection against a member checking or confirming another member's
// order - preserved exactly as it was.
export async function checkPaymentStatus(orderId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const admin = createAdminClient();
  const { data: order } = await admin
    .from('orders')
    .select('id, status, gateway_payment_id')
    .eq('id', orderId)
    .eq('member_id', user.id)
    .maybeSingle();

  if (!order) return { ok: false, error: 'Order not found.' };
  if (order.status === 'paid') return { ok: true, status: 'paid' };
  if (order.status === 'payment_review') return { ok: true, status: 'payment_review' };
  if (!order.gateway_payment_id) return { ok: true, status: order.status };

  // A genuine, fresh re-fetch from the provider - never trusts anything
  // the browser/client sent. This is the authoritative data passed through
  // to markOrderPaid() below; nothing from the client request body is used.
  let remote;
  try {
    remote = await getPaymentStatus(order.gateway_payment_id);
  } catch {
    return { ok: false, error: 'Could not reach the payment provider. Try again shortly.' };
  }

  if (!isPaymentFinished(remote.payment_status)) {
    return { ok: true, status: order.status };
  }

  const result = await markOrderPaid(order.id, {
    gatewayPaymentId: normalizePaymentId(remote.payment_id),
    paymentStatus: remote.payment_status,
    actuallyPaid: remote.actually_paid,
    payCurrency: remote.pay_currency,
    source: 'member_check',
  });

  if (!result.ok) {
    if (result.error === 'payment_review_required') {
      revalidatePath(`/checkout/${orderId}`);
      return { ok: true, status: 'payment_review' };
    }
    return { ok: false, error: result.error };
  }

  revalidatePath(`/checkout/${orderId}`);
  return { ok: true, status: 'paid' };
}
