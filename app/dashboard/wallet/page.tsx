import Link from 'next/link';
import { requireMember, usd } from '@/lib/auth';
import WithdrawButton from '@/components/WithdrawButton';

export const metadata = { title: 'Wallet' };

type LedgerRow = {
  id: number;
  type: string;
  amount_cents: number;
  note: string | null;
  created_at: string;
};

type OrderRow = {
  id: string;
  amount_cents: number;
  status: 'pending' | 'paid' | 'expired' | 'refunded' | 'payment_review';
  gateway: string | null;
  pay_currency: string | null;
  tx_hash: string | null;
  created_at: string;
  paid_at: string | null;
  packages: { name: string } | null;
  signal_plans: { name: string } | null;
};

type WithdrawalRow = {
  id: string;
  amount_cents: number;
  wallet: string;
  status: 'requested' | 'approved' | 'sent' | 'rejected';
  tx_hash: string | null;
  reason: string | null;
  created_at: string;
};

const LEDGER_LABEL: Record<string, string> = {
  commission: 'Commission',
  rank_reward: 'Rank reward',
  pool_share: 'Pool share',
  withdrawal: 'Withdrawal',
  reversal: 'Reversal',
  adjustment: 'Adjustment',
  trading_pnl: 'Trading P&L',
};

export default async function WalletPage() {
  const { supabase, profile } = await requireMember('/dashboard/wallet');

  const [{ data: bal }, { data: ledger }, { data: orders }, { data: withdrawals }] = await Promise.all([
    supabase.rpc('my_balance').single<{ available_cents: number; pending_cents: number }>(),
    supabase
      .from('ledger')
      .select('id, type, amount_cents, note, created_at')
      .order('created_at', { ascending: false })
      .limit(100)
      .returns<LedgerRow[]>(),
    supabase
      .from('orders')
      .select('id, amount_cents, status, gateway, pay_currency, tx_hash, created_at, paid_at, packages(name), signal_plans(name)')
      .order('created_at', { ascending: false })
      .limit(50)
      .returns<OrderRow[]>(),
    supabase
      .from('withdrawals')
      .select('id, amount_cents, wallet, status, tx_hash, reason, created_at')
      .order('created_at', { ascending: false })
      .limit(50)
      .returns<WithdrawalRow[]>(),
  ]);

  const hasPendingWithdrawal = (withdrawals ?? []).some((w) => w.status === 'requested');
  const lifetimePaidCents = (orders ?? [])
    .filter((o) => o.status === 'paid')
    .reduce((s, o) => s + o.amount_cents, 0);
  const lifetimeWithdrawnCents = (withdrawals ?? [])
    .filter((w) => w.status === 'sent')
    .reduce((s, w) => s + w.amount_cents, 0);

  return (
    <div className="stack-sm" style={{ gap: 28 }}>
      <div>
        <h1>Wallet</h1>
        <p className="small" style={{ marginTop: 4 }}>Your balance, deposits, withdrawals and account activity in one place.</p>
      </div>

      <div className="trading-stats">
        <div className="trading-stat">
          <span className="label">Available balance</span>
          <span className="value flash-in">{usd(bal?.available_cents)}</span>
          <span className="sub">Ready to withdraw</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Pending</span>
          <span className="value">{usd(bal?.pending_cents)}</span>
          <span className="sub">Commissions still in their hold window</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Lifetime deposited</span>
          <span className="value">{usd(lifetimePaidCents)}</span>
          <span className="sub">Across {orders?.filter((o) => o.status === 'paid').length ?? 0} paid order{orders?.filter((o) => o.status === 'paid').length === 1 ? '' : 's'}</span>
        </div>
        <div className="trading-stat">
          <span className="label">Lifetime withdrawn</span>
          <span className="value">{usd(lifetimeWithdrawnCents)}</span>
          <span className="sub">Sent to your wallet</span>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        <div className="card">
          <h3 style={{ fontSize: 16 }}>Deposit</h3>
          <p className="small" style={{ margin: '6px 0 14px' }}>
            Vantora balance is earned (commissions, rank rewards, trading P&amp;L) rather than topped up directly.
            To add funds, pay for a package or signal plan with USDT &mdash; course access and future commission
            earnings both start there.
          </p>
          <Link className="btn btn-gold" href="/courses">Browse packages</Link>
        </div>
        <div className="card">
          <h3 style={{ fontSize: 16 }}>Withdraw</h3>
          {!profile.trc20_wallet ? (
            <p className="small" style={{ margin: '6px 0 14px' }}>
              Add a TRC-20 wallet address on your <Link href="/dashboard/profile">Profile page</Link> before requesting a withdrawal.
            </p>
          ) : (
            <>
              <p className="small" style={{ margin: '6px 0 14px' }}>
                Paid to <code>{profile.trc20_wallet}</code> on the TRC-20 (TRON) network, reviewed by an admin and sent manually &mdash; not instant.
              </p>
              <WithdrawButton disabled={hasPendingWithdrawal || !bal || bal.available_cents <= 0} />
            </>
          )}
        </div>
      </div>

      <div>
        <h2 style={{ fontSize: 18, marginBottom: 10 }}>Transaction history</h2>
        <p className="small" style={{ marginBottom: 12 }}>Every movement of your available balance &mdash; commissions, rank rewards, pool shares, trading P&amp;L, withdrawals and admin adjustments.</p>
        {!ledger || ledger.length === 0 ? (
          <p className="muted">Nothing here yet.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Type</th>
                  <th scope="col">Note</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((l) => (
                  <tr key={l.id}>
                    <td data-l="Date">{new Date(l.created_at).toLocaleDateString()}</td>
                    <td data-l="Type">{LEDGER_LABEL[l.type] ?? l.type}</td>
                    <td data-l="Note">{l.note ?? '-'}</td>
                    <td data-l="Amount" style={{ color: l.amount_cents < 0 ? '#FF8A8A' : '#6FCF97' }}>
                      {l.amount_cents < 0 ? '-' : '+'}{usd(Math.abs(l.amount_cents))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h2 style={{ fontSize: 18, marginBottom: 10 }}>Deposits</h2>
        {!orders || orders.length === 0 ? (
          <p className="muted">No orders yet.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Item</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Paid in</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td data-l="Date">{new Date(o.created_at).toLocaleDateString()}</td>
                    <td data-l="Item">{o.packages?.name ?? o.signal_plans?.name ?? '-'}</td>
                    <td data-l="Amount">{usd(o.amount_cents)}</td>
                    <td data-l="Paid in">{o.pay_currency ?? '-'}</td>
                    <td data-l="Status"><span className={`badge badge-${o.status}`}>{o.status.replace('_', ' ')}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h2 style={{ fontSize: 18, marginBottom: 10 }}>Withdrawals</h2>
        {!withdrawals || withdrawals.length === 0 ? (
          <p className="muted">No withdrawal requests yet.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Wallet</th>
                  <th scope="col">Status</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {withdrawals.map((w) => (
                  <tr key={w.id}>
                    <td data-l="Date">{new Date(w.created_at).toLocaleDateString()}</td>
                    <td data-l="Amount">{usd(w.amount_cents)}</td>
                    <td data-l="Wallet"><span style={{ fontSize: 12 }}>{w.wallet}</span></td>
                    <td data-l="Status"><span className={`badge badge-${w.status}`}>{w.status}</span></td>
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
    </div>
  );
}
