import { requireMember, usd } from '@/lib/auth';
import { shortRef } from '@/lib/trading';

export const metadata = { title: 'Profit history' };

type CreditRow = {
  id: number;
  allocation_id: string;
  credited_amount_cents: number;
  ledger_id: number | null;
  created_at: string;
  trading_pnl_periods: { period_start: string; period_end: string; status: string } | null;
};

export default async function MemberProfitHistoryPage() {
  const { supabase } = await requireMember('/dashboard/trading/profit');

  // RLS ("own trading credits": is_admin() or the credit's allocation
  // belongs to the signed-in member) already scopes this to the
  // member's own allocations - no explicit member filter is added, same
  // as the rest of this file's queries. Only currently-posted periods
  // are shown; a credit from a period an administrator later reversed
  // is no longer a live figure (the reversal already unwound it in
  // total_profit_credited_cents), so showing it here would be
  // confusing rather than informative.
  const { data: creditRows, error } = await supabase
    .from('trading_allocation_credits')
    .select('id, allocation_id, credited_amount_cents, ledger_id, created_at, trading_pnl_periods!inner(period_start, period_end, status)')
    .eq('trading_pnl_periods.status', 'posted')
    .order('created_at', { ascending: false })
    .returns<CreditRow[]>();
  const credits = creditRows ?? [];

  const netTotal = credits.reduce((s, c) => s + c.credited_amount_cents, 0);

  return (
    <>
      <h1>Profit history</h1>
      <p className="trading-sub">Every profit or loss share credited to your allocations, from each posted P&amp;L period.</p>

      {credits.length > 0 && (
        <div className="trading-stats" style={{ marginBottom: 20 }}>
          <div className="trading-stat">
            <span className="label">Net credited across all periods</span>
            <span className="value">{usd(netTotal)}</span>
            <span className="sub">{credits.length} credit{credits.length === 1 ? '' : 's'}</span>
          </div>
        </div>
      )}

      {error && <p className="form-error">Could not load your profit history: {error.message}</p>}

      {credits.length === 0 ? (
        <div className="trading-empty">No profit has been credited yet. Check back after your first P&amp;L period is posted.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Allocation</th>
                <th scope="col">Credited</th>
                <th scope="col">Date</th>
                <th scope="col">Reference</th>
              </tr>
            </thead>
            <tbody>
              {credits.map((c) => (
                <tr key={c.id}>
                  <td data-l="Period">
                    {c.trading_pnl_periods ? `${new Date(c.trading_pnl_periods.period_start).toLocaleDateString()} – ${new Date(c.trading_pnl_periods.period_end).toLocaleDateString()}` : '-'}
                  </td>
                  <td data-l="Allocation"><a href={`/dashboard/trading/allocations/${c.allocation_id}`}><code>{shortRef(c.allocation_id)}</code></a></td>
                  <td data-l="Credited" className="num" style={{ color: c.credited_amount_cents < 0 ? '#A11D1D' : '#2E7D4F' }}>
                    {c.credited_amount_cents < 0 ? '-' : '+'}{usd(Math.abs(c.credited_amount_cents))}
                  </td>
                  <td data-l="Date">{new Date(c.created_at).toLocaleDateString()}</td>
                  <td data-l="Reference" className="small">{c.ledger_id ? `#${c.ledger_id}` : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
