import { requireMember, usd } from '@/lib/auth';
import { shortRef } from '@/lib/trading';

export const metadata = { title: 'Trading history' };

type TradeRow = {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  opened_at: string;
  closed_at: string | null;
  realized_pnl_cents: number;
  status: 'unverified' | 'verified' | 'rejected';
  created_at: string;
};

export default async function MemberTradingHistoryPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { supabase } = await requireMember('/dashboard/trading/history');
  const { status } = await searchParams;

  // trading_trades is pool-level, not per-member (its RLS policy is
  // "auth.role() = 'authenticated' or is_admin()", not scoped to
  // member_id) - every signed-in member sees the whole pool's trade
  // history, same as the rest of the platform's trading desk track
  // record, which is why this page is explicitly framed as such below.
  // trading_trade_evidence is never queried here - its RLS policy is
  // admin-only, and this page has no reason to need it: evidence
  // references are an internal verification detail, not member-facing.
  let query = supabase
    .from('trading_trades')
    .select('id, symbol, side, opened_at, closed_at, realized_pnl_cents, status, created_at')
    .order('created_at', { ascending: false })
    .limit(200);
  if (status === 'verified' || status === 'unverified' || status === 'rejected') query = query.eq('status', status);

  const { data: tradeRows, error } = await query.returns<TradeRow[]>();
  const trades = tradeRows ?? [];

  const FILTERS: { key: string; label: string }[] = [
    { key: '', label: 'All' },
    { key: 'verified', label: 'Verified' },
    { key: 'unverified', label: 'Unverified' },
    { key: 'rejected', label: 'Rejected' },
  ];

  return (
    <>
      <h1>Trading history</h1>
      <p className="trading-sub">
        This is the shared trading-pool history across all members&apos; pooled capital, not only your own allocation - your
        individual share of any profit appears under <a href="/dashboard/trading/profit">Profit history</a> instead. A
        &quot;verified&quot; trade means an administrator reviewed the supporting evidence and attests to it.
      </p>

      <nav aria-label="Filter by status" style={{ display: 'flex', gap: 8, marginBottom: 18, flexWrap: 'wrap' }}>
        {FILTERS.map((f) => (
          <a
            key={f.key}
            href={f.key ? `/dashboard/trading/history?status=${f.key}` : '/dashboard/trading/history'}
            className="btn btn-line"
            style={{ minHeight: 36, padding: '6px 14px', fontSize: 13, ...((status ?? '') === f.key ? { background: 'var(--navy)', color: 'var(--white)' } : {}) }}
          >
            {f.label}
          </a>
        ))}
      </nav>

      {error && <p className="form-error">Could not load trading history: {error.message}</p>}

      {trades.length === 0 ? (
        <div className="trading-empty">No trades match this filter.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Pair</th>
                <th scope="col">Side</th>
                <th scope="col">Entry</th>
                <th scope="col">Exit</th>
                <th scope="col">Profit/loss</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => (
                <tr key={t.id}>
                  <td data-l="Reference"><code>{shortRef(t.id)}</code></td>
                  <td data-l="Pair">{t.symbol}</td>
                  <td data-l="Side" style={{ textTransform: 'capitalize' }}>{t.side}</td>
                  <td data-l="Entry">{new Date(t.opened_at).toLocaleString()}</td>
                  <td data-l="Exit">{t.closed_at ? new Date(t.closed_at).toLocaleString() : 'Open'}</td>
                  <td data-l="Profit/loss" className="num" style={{ color: t.realized_pnl_cents < 0 ? '#FF8A8A' : '#6FCF97' }}>
                    {t.realized_pnl_cents < 0 ? '-' : '+'}{usd(Math.abs(t.realized_pnl_cents))}
                  </td>
                  <td data-l="Status"><span className={`badge badge-${t.status}`}>{t.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
