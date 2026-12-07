'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { beginCheckout, markOrderPaid } from '@/lib/checkout';
import { getPaymentStatus } from '@/lib/nowpayments';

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

const PAID_STATUSES = new Set(['finished', 'confirmed']);

// Fallback for local testing, where NOWPayments' webhook can't reach
// localhost: lets the member ask "has this been paid yet?" directly, which
// does the same order-paid + entitlement-grant + commission work the
// webhook does (via the shared markOrderPaid()).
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
  if (!order.gateway_payment_id) return { ok: true, status: order.status };

  let remote;
  try {
    remote = await getPaymentStatus(order.gateway_payment_id);
  } catch {
    return { ok: false, error: 'Could not reach the payment provider. Try again shortly.' };
  }

  if (!PAID_STATUSES.has(remote.payment_status)) {
    return { ok: true, status: order.status };
  }

  const result = await markOrderPaid(order.id);
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath(`/checkout/${orderId}`);
  return { ok: true, status: 'paid' };
}
