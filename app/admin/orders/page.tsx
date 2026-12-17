import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';
import PaymentReviewRow from '@/components/admin/PaymentReviewRow';

export const metadata = { title: 'Admin - Orders' };

type Row = {
  id: string;
  status: string;
  amount_cents: number;
  created_at: string;
  paid_at: string | null;
  profiles: { email: string } | null;
  packages: { name: string } | null;
};

type ReviewRow = {
  id: number;
  order_id: string;
  kind: string;
  expected_pay_amount: number | null;
  expected_pay_currency: string | null;
  observed_actually_paid: number;
  observed_pay_currency: string;
  provider_payment_status: string;
  created_at: string;
  orders: { profiles: { email: string } | null } | null;
};

export default async function AdminOrdersPage() {
  await requireAdmin('/admin/orders');
  const admin = createAdminClient();

  const { data: reviews } = await admin
    .from('payment_mismatch_reviews')
    .select(
      'id, order_id, kind, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, provider_payment_status, created_at, orders(profiles(email))',
    )
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .returns<ReviewRow[]>();

  const { data: orders } = await admin
    .from('orders')
    .select('id, status, amount_cents, created_at, paid_at, profiles(email), packages(name)')
    .order('created_at', { ascending: false })
    .limit(200)
    .returns<Row[]>();

  return (
    <div className="dash-card">
      <h1>Orders</h1>

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Payment reviews needing action</h2>
      {!reviews || reviews.length === 0 ? (
        <p className="muted">Nothing pending.</p>
      ) : (
        <div className="scroll" style={{ marginBottom: 28 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Member</th>
                <th scope="col">Issue</th>
                <th scope="col">Expected</th>
                <th scope="col">Observed</th>
                <th scope="col">Provider status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {reviews.map((r) => (
                <tr key={r.id}>
                  <td data-l="Date">{new Date(r.created_at).toLocaleDateString()}</td>
                  <td data-l="Member">{r.orders?.profiles?.email ?? '-'}</td>
                  <td data-l="Issue" style={{ textTransform: 'capitalize' }}>{r.kind.replace('_', ' ')}</td>
                  <td data-l="Expected">{r.expected_pay_amount ?? '-'} {r.expected_pay_currency ?? ''}</td>
                  <td data-l="Observed">{r.observed_actually_paid} {r.observed_pay_currency}</td>
                  <td data-l="Provider status">{r.provider_payment_status}</td>
                  <td data-l="Action"><PaymentReviewRow id={r.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>All orders</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Member</th>
              <th scope="col">Package</th>
              <th scope="col">Amount</th>
              <th scope="col">Status</th>
              <th scope="col">Paid</th>
            </tr>
          </thead>
          <tbody>
            {(orders ?? []).map((o) => (
              <tr key={o.id}>
                <td data-l="Date">{new Date(o.created_at).toLocaleDateString()}</td>
                <td data-l="Member">{o.profiles?.email ?? '-'}</td>
                <td data-l="Package">{o.packages?.name ?? '-'}</td>
                <td data-l="Amount">{usd(o.amount_cents)}</td>
                <td data-l="Status"><span className={`badge badge-${o.status}`}>{o.status.replace('_', ' ')}</span></td>
                <td data-l="Paid">{o.paid_at ? new Date(o.paid_at).toLocaleDateString() : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(!orders || orders.length === 0) && <p className="muted">No orders yet.</p>}
    </div>
  );
}
