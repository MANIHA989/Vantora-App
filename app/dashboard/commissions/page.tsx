import { requireMember, usd } from '@/lib/auth';

export const metadata = { title: 'Commissions' };

type LedgerRow = {
  id: number;
  type: string;
  amount_cents: number;
  note: string | null;
  created_at: string;
};

type CommissionRow = {
  id: string;
  level: number;
  rate_bp: number;
  amount_cents: number;
  status: 'pending' | 'available' | 'reversed';
  available_at: string;
  created_at: string;
};

export default async function CommissionsPage() {
  const { supabase } = await requireMember('/dashboard/commissions');

  const [{ data: bal }, { data: ledger }, { data: commissions }] = await Promise.all([
    supabase.rpc('my_balance').single<{ available_cents: number; pending_cents: number }>(),
    supabase
      .from('ledger')
      .select('id, type, amount_cents, note, created_at')
      .order('created_at', { ascending: false })
      .limit(50)
      .returns<LedgerRow[]>(),
    supabase
      .from('commissions')
      .select('id, level, rate_bp, amount_cents, status, available_at, created_at')
      .order('created_at', { ascending: false })
      .limit(50)
      .returns<CommissionRow[]>(),
  ]);

  return (
    <div className="dash-card">
      <h1>Commissions</h1>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', marginBottom: 28 }}>
        <div className="card navy" style={{ background: '#0B1B3A', borderColor: '#0B1B3A' }}>
          <span className="small">Available balance</span>
          <b className="stat">{usd(bal?.available_cents)} <small style={{ color: '#E8C766', fontSize: 15 }}>USDT</small></b>
          <span className="small">Ready to withdraw</span>
        </div>
        <div className="card">
          <span className="small">Pending (in hold)</span>
          <b className="stat">{usd(bal?.pending_cents)}</b>
          <span className="small">Released after the refund window</span>
        </div>
      </div>

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Commission breakdown</h2>
      {!commissions || commissions.length === 0 ? (
        <p className="muted">No commissions yet. You'll earn a share whenever someone in your team (up to 7 levels deep) buys a package.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Level</th>
                <th scope="col">Rate</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {commissions.map((c) => (
                <tr key={c.id}>
                  <td data-l="Date">{new Date(c.created_at).toLocaleDateString()}</td>
                  <td data-l="Level">L{c.level}</td>
                  <td data-l="Rate">{(c.rate_bp / 100).toFixed(2)}%</td>
                  <td data-l="Amount">{usd(c.amount_cents)}</td>
                  <td data-l="Status">
                    {c.status === 'pending' ? (
                      <span>Holding until {new Date(c.available_at).toLocaleDateString()}</span>
                    ) : c.status === 'available' ? (
                      <span style={{ color: '#2E7D4F', fontWeight: 600 }}>Available</span>
                    ) : (
                      <span className="muted">Reversed</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, margin: '28px 0 10px' }}>Balance history</h2>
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
                  <td data-l="Type" style={{ textTransform: 'capitalize' }}>{l.type.replace('_', ' ')}</td>
                  <td data-l="Note">{l.note ?? '-'}</td>
                  <td data-l="Amount" style={{ color: l.amount_cents < 0 ? '#A11D1D' : '#2E7D4F' }}>
                    {l.amount_cents < 0 ? '-' : '+'}{usd(Math.abs(l.amount_cents))}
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
