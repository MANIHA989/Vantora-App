import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';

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

export default async function AdminOrdersPage() {
  await requireAdmin('/admin/orders');
  const admin = createAdminClient();

  const { data: orders } = await admin
    .from('orders')
    .select('id, status, amount_cents, created_at, paid_at, profiles(email), packages(name)')
    .order('created_at', { ascending: false })
    .limit(200)
    .returns<Row[]>();

  return (
    <div className="dash-card">
      <h1>Orders</h1>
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
                <td data-l="Status" style={{ textTransform: 'capitalize' }}>{o.status}</td>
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
