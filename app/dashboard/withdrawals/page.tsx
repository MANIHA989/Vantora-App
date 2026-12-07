import Link from 'next/link';
import { requireMember, usd } from '@/lib/auth';
import WithdrawButton from '@/components/WithdrawButton';

export const metadata = { title: 'Withdrawals' };

type WithdrawalRow = {
  id: string;
  amount_cents: number;
  wallet: string;
  status: 'requested' | 'approved' | 'sent' | 'rejected';
  tx_hash: string | null;
  reason: string | null;
  created_at: string;
};

export default async function WithdrawalsPage() {
  const { supabase, profile } = await requireMember('/dashboard/withdrawals');

  const [{ data: bal }, { data: withdrawals }] = await Promise.all([
    supabase.rpc('my_balance').single<{ available_cents: number; pending_cents: number }>(),
    supabase
      .from('withdrawals')
      .select('id, amount_cents, wallet, status, tx_hash, reason, created_at')
      .order('created_at', { ascending: false })
      .returns<WithdrawalRow[]>(),
  ]);

  const hasPending = (withdrawals ?? []).some((w) => w.status === 'requested');

  return (
    <div className="dash-card">
      <h1>Withdrawals</h1>

      <div className="card navy" style={{ background: '#0B1B3A', borderColor: '#0B1B3A', marginBottom: 20, maxWidth: 320 }}>
        <span className="small">Available balance</span>
        <b className="stat">{usd(bal?.available_cents)} <small style={{ color: '#E8C766', fontSize: 15 }}>USDT</small></b>
      </div>

      {!profile.trc20_wallet ? (
        <p>
          Add a TRC-20 wallet address on your <Link href="/dashboard/profile">Profile page</Link> before requesting a withdrawal.
        </p>
      ) : (
        <div style={{ marginBottom: 28 }}>
          <p className="small" style={{ marginBottom: 10 }}>
            Withdrawals are paid to <code>{profile.trc20_wallet}</code> on the TRC-20 (TRON) network, reviewed by an admin, and sent manually. This is not instant.
          </p>
          <WithdrawButton disabled={hasPending || !bal || bal.available_cents <= 0} />
        </div>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Your requests</h2>
      {!withdrawals || withdrawals.length === 0 ? (
        <p className="muted">No withdrawal requests yet.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {withdrawals.map((w) => (
                <tr key={w.id}>
                  <td data-l="Date">{new Date(w.created_at).toLocaleDateString()}</td>
                  <td data-l="Amount">{usd(w.amount_cents)}</td>
                  <td data-l="Status" style={{ textTransform: 'capitalize' }}>
                    {w.status === 'rejected' ? <span style={{ color: '#A11D1D' }}>Rejected</span> : w.status === 'sent' ? <span style={{ color: '#2E7D4F', fontWeight: 600 }}>Sent</span> : w.status}
                  </td>
                  <td data-l="Details">
                    {w.status === 'sent' && w.tx_hash ? <span style={{ fontSize: 12 }}>{w.tx_hash}</span> : w.status === 'rejected' && w.reason ? w.reason : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
