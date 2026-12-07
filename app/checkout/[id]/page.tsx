import { notFound } from 'next/navigation';
import { requireMember } from '@/lib/auth';
import { usd } from '@/lib/auth';
import CopyButton from '@/components/CopyButton';
import CheckoutStatus from '@/components/CheckoutStatus';

type Order = {
  id: string;
  status: 'pending' | 'paid' | 'expired' | 'refunded';
  amount_cents: number;
  pay_address: string | null;
  pay_amount: number | null;
  pay_currency: string | null;
  created_at: string;
  package_id: number | null;
  signal_plan_id: number | null;
};

export default async function CheckoutPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, user } = await requireMember(`/checkout/${id}`);

  const { data: order } = await supabase
    .from('orders')
    .select('id, status, amount_cents, pay_address, pay_amount, pay_currency, created_at, package_id, signal_plan_id')
    .eq('id', id)
    .eq('member_id', user.id)
    .single<Order>();

  if (!order) notFound();

  const isSignals = order.signal_plan_id !== null;
  const { data: item } = await supabase
    .from(isSignals ? 'signal_plans' : 'packages')
    .select('name')
    .eq('id', isSignals ? order.signal_plan_id : order.package_id)
    .single<{ name: string }>();

  const successHref = isSignals ? '/dashboard/signals' : '/dashboard/lessons';
  const successLabel = isSignals ? 'Go to my signals' : 'Go to my lessons';
  const backHref = isSignals ? '/signals' : '/courses';

  return (
    <div className="dash-card" style={{ maxWidth: 560, margin: '0 auto' }}>
      <h1>Checkout</h1>
      <p className="muted">{item?.name ?? (isSignals ? 'Signals plan' : 'Package')} - {usd(order.amount_cents)}</p>

      <CheckoutStatus orderId={order.id} initialStatus={order.status} />

      {order.status === 'pending' && order.pay_address && (
        <div className="checkout-pay">
          <p>Send exactly this amount to the address below. {isSignals ? 'Your subscription activates' : 'Your package unlocks'} automatically once the payment is confirmed on-chain - usually within a few minutes.</p>

          <div className="checkout-field">
            <label>Amount (USDT, TRC-20 network)</label>
            <div className="checkout-value">
              <code>{order.pay_amount}</code>
              <CopyButton text={String(order.pay_amount ?? '')} label="Copy amount" />
            </div>
          </div>

          <div className="checkout-field">
            <label>Wallet address (TRC-20 / TRON network only)</label>
            <div className="checkout-value">
              <code className="checkout-address">{order.pay_address}</code>
              <CopyButton text={order.pay_address} label="Copy address" />
            </div>
          </div>

          <p className="form-error" style={{ marginTop: '1rem' }}>
            Important: only send USDT on the TRC-20 (TRON) network. Sending any other coin or network to this address may result in permanent loss of funds.
          </p>
        </div>
      )}

      {order.status === 'paid' && (
        <div className="checkout-pay">
          <p>Payment confirmed. {isSignals ? 'Your signals subscription is active.' : 'Your package is active - head to your dashboard to start the course.'}</p>
          <a className="btn btn-primary" href={successHref}>{successLabel}</a>
        </div>
      )}

      {(order.status === 'expired' || order.status === 'refunded') && (
        <div className="checkout-pay">
          <p>This order is {order.status}. If you believe this is a mistake, contact support.</p>
          <a className="btn btn-outline" href={backHref}>Back</a>
        </div>
      )}
    </div>
  );
}
