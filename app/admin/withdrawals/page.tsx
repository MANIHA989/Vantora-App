import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';
import WithdrawalRow from '@/components/admin/WithdrawalRow';

export const metadata = { title: 'Admin - Withdrawals' };

type Row = {
  id: string;
  amount_cents: number;
  wallet: string;
  status: 'requested' | 'approved' | 'sent' | 'rejected';
  tx_hash: string | null;
  reason: string | null;
  created_at: string;
  profiles: { email: string; full_name: string } | null;
};

export default async function AdminWithdrawalsPage() {
  await requireAdmin('/admin/withdrawals');
  const admin = createAdminClient();

  const { data: withdrawals } = await admin
    .from('withdrawals')
    .select('id, amount_cents, wallet, status, tx_hash, reason, created_at, profiles(email, full_name)')
    .order('created_at', { ascending: false })
    .limit(200)
    .returns<Row[]>();

  const pending = (withdrawals ?? []).filter((w) => w.status === 'requested' || w.status === 'approved');
  const done = (withdrawals ?? []).filter((w) => w.status === 'sent' || w.status === 'rejected');

  return (
    <div className="dash-card">
      <h1>Withdrawals</h1>

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Needs action</h2>
      {pending.length === 0 ? (
        <p className="muted">Nothing pending.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Member</th>
                <th scope="col">Amount</th>
                <th scope="col">Wallet</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {pending.map((w) => (
                <tr key={w.id}>
                  <td data-l="Date">{new Date(w.created_at).toLocaleDateString()}</td>
                  <td data-l="Member">{w.profiles?.full_name || w.profiles?.email || '-'}</td>
                  <td data-l="Amount">{usd(w.amount_cents)}</td>
                  <td data-l="Wallet"><code style={{ fontSize: 12 }}>{w.wallet}</code></td>
                  <td data-l="Status"><span className={`badge badge-${w.status}`}>{w.status}</span></td>
                  <td data-l="Action"><WithdrawalRow id={w.id} status={w.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, margin: '28px 0 10px' }}>History</h2>
      {done.length === 0 ? (
        <p className="muted">Nothing here yet.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Member</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {done.map((w) => (
                <tr key={w.id}>
                  <td data-l="Date">{new Date(w.created_at).toLocaleDateString()}</td>
                  <td data-l="Member">{w.profiles?.full_name || w.profiles?.email || '-'}</td>
                  <td data-l="Amount">{usd(w.amount_cents)}</td>
                  <td data-l="Status"><span className={`badge badge-${w.status}`}>{w.status}</span></td>
                  <td data-l="Details" style={{ fontSize: 12 }}>{w.status === 'sent' ? w.tx_hash : w.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
