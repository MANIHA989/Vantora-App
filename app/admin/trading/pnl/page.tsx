import { requireAdmin, usd } from '@/lib/auth';
import PnlPeriodForm from '@/components/admin/PnlPeriodForm';
import { DraftPeriodActions, PostedPeriodActions } from '@/components/admin/PnlPeriodActions';

export const metadata = { title: 'Admin - P&L periods' };

type PeriodRow = {
  id: string;
  period_start: string;
  period_end: string;
  status: 'draft' | 'posted' | 'reversed';
  posted_at: string | null;
  reversed_at: string | null;
  reversed_reason: string | null;
  created_at: string;
};

export default async function TradingPnlPage() {
  const { supabase } = await requireAdmin('/admin/trading/pnl');

  const { data: periodRows, error } = await supabase
    .from('trading_pnl_periods')
    .select('id, period_start, period_end, status, posted_at, reversed_at, reversed_reason, created_at')
    .order('period_start', { ascending: false })
    .limit(200)
    .returns<PeriodRow[]>();
  const periods = periodRows ?? [];

  // Credited totals per period, to show alongside posted/reversed rows -
  // this is the real, already-computed figure from the posting RPC, not
  // a re-derivation of it.
  const periodIds = periods.map((p) => p.id);
  const { data: creditRows } = periodIds.length
    ? await supabase.from('trading_allocation_credits').select('period_id, credited_amount_cents').in('period_id', periodIds)
    : { data: [] as { period_id: string; credited_amount_cents: number }[] };
  const creditedByPeriod = new Map<string, number>();
  for (const c of creditRows ?? []) creditedByPeriod.set(c.period_id, (creditedByPeriod.get(c.period_id) ?? 0) + c.credited_amount_cents);

  return (
    <>
      <h1>P&amp;L periods</h1>
      <p className="trading-sub">A period claims every verified, unclaimed trade inside its window and splits the net result pro-rata across eligible allocations, subject to each allocation&apos;s 2.5x cap. Posting and reversing are sensitive, confirmed operations.</p>

      <PnlPeriodForm />

      {error && <p className="form-error">Could not load periods: {error.message}</p>}

      {periods.length === 0 ? (
        <div className="trading-empty">No P&amp;L periods yet. Open one above.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Window</th>
                <th scope="col">Status</th>
                <th scope="col">Net credited</th>
                <th scope="col">History</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {periods.map((p) => (
                <tr key={p.id}>
                  <td data-l="Window">{new Date(p.period_start).toLocaleString()}<br />to {new Date(p.period_end).toLocaleString()}</td>
                  <td data-l="Status"><span className={`badge badge-${p.status}`}>{p.status}</span></td>
                  <td data-l="Net credited" className="num">{p.status === 'draft' ? '-' : usd(creditedByPeriod.get(p.id) ?? 0)}</td>
                  <td data-l="History" className="small">
                    {p.posted_at && <div>Posted {new Date(p.posted_at).toLocaleString()}</div>}
                    {p.reversed_at && <div>Reversed {new Date(p.reversed_at).toLocaleString()}{p.reversed_reason ? `: ${p.reversed_reason}` : ''}</div>}
                    {!p.posted_at && !p.reversed_at && '-'}
                  </td>
                  <td data-l="Action">
                    {p.status === 'draft' && <DraftPeriodActions periodId={p.id} />}
                    {p.status === 'posted' && <PostedPeriodActions periodId={p.id} />}
                    {p.status === 'reversed' && <span className="small">Done</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
