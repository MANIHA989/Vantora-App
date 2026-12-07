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
export async function markOrderPaid(orderId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const admin = createAdminClient();

  const { data: order } = await admin
    .from('orders')
    .select('id, member_id, package_id, signal_plan_id, status')
    .eq('id', orderId)
    .maybeSingle();

  if (!order) return { ok: false, error: 'Order not found.' };
  if (order.status === 'paid') return { ok: true };

  await admin
    .from('orders')
    .update({ status: 'paid', paid_at: new Date().toISOString() })
    .eq('id', order.id);

  if (order.package_id) {
    const { data: pkg } = await admin.from('packages').select('tier').eq('id', order.package_id).single<{ tier: number }>();
    if (!pkg) return { ok: false, error: 'Package not found for this order.' };

    // Grant or upgrade the entitlement. Never downgrade a member who already
    // has a higher tier than what this order paid for.
    const { data: existing } = await admin
      .from('entitlements')
      .select('tier')
      .eq('member_id', order.member_id)
      .maybeSingle<{ tier: number }>();

    if (!existing || pkg.tier > existing.tier) {
      await admin.from('entitlements').upsert(
        { member_id: order.member_id, tier: pkg.tier, order_id: order.id, updated_at: new Date().toISOString() },
        { onConflict: 'member_id' },
      );
    }
  } else if (order.signal_plan_id) {
    const { error: grantError } = await admin.rpc('grant_signal_subscription', { p_order_id: order.id });
    if (grantError) {
      console.error('grant_signal_subscription failed', grantError);
      return { ok: false, error: 'Could not activate the signals subscription.' };
    }
  }

  const { error: commissionError } = await admin.rpc('credit_commissions_for_order', { p_order_id: order.id });
  if (commissionError) console.error('credit_commissions_for_order failed', commissionError);

  return { ok: true };
}
