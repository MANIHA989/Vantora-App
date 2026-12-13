import { requireAdmin, usd } from '@/lib/auth';
import TradeForm from '@/components/admin/TradeForm';
import TradeRowActions from '@/components/admin/TradeRowActions';

export const metadata = { title: 'Admin - Trading trades' };

type TradeRow = {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  opened_at: string;
  closed_at: string | null;
  realized_pnl_cents: number;
  status: 'unverified' | 'verified' | 'rejected';
  counted_in_period_id: string | null;
  notes: string | null;
  created_at: string;
};

export default async function TradingTradesPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { supabase } = await requireAdmin('/admin/trading/trades');
  const { status } = await searchParams;

  let query = supabase
    .from('trading_trades')
    .select('id, symbol, side, opened_at, closed_at, realized_pnl_cents, status, counted_in_period_id, notes, created_at')
    .order('created_at', { ascending: false })
    .limit(300);
  if (status === 'verified' || status === 'unverified' || status === 'rejected') query = query.eq('status', status);

  const { data: tradeRows, error } = await query.returns<TradeRow[]>();
  const trades = tradeRows ?? [];

  const tradeIds = trades.map((t) => t.id);
  const { data: evidenceRows } = tradeIds.length
    ? await supabase.from('trading_trade_evidence').select('trade_id').in('trade_id', tradeIds)
    : { data: [] as { trade_id: string }[] };
  const tradesWithEvidence = new Set((evidenceRows ?? []).map((e) => e.trade_id));

  const FILTERS: { key: string; label: string }[] = [
    { key: '', label: 'All' },
    { key: 'unverified', label: 'Unverified' },
    { key: 'verified', label: 'Verified' },
    { key: 'rejected', label: 'Rejected' },
  ];

  return (
    <>
      <h1>Trades</h1>
      <p className="trading-sub">Pool-level record of closed trades. A &quot;verified&quot; trade means an admin reviewed submitted evidence and attests it.</p>

      <TradeForm />

      <nav aria-label="Filter by status" style={{ display: 'flex', gap: 8, marginBottom: 18, flexWrap: 'wrap' }}>
        {FILTERS.map((f) => (
          <a
            key={f.key}
            href={f.key ? `/admin/trading/trades?status=${f.key}` : '/admin/trading/trades'}
            className="btn btn-line"
            style={{ minHeight: 36, padding: '6px 14px', fontSize: 13, ...((status ?? '') === f.key ? { background: 'var(--navy)', color: 'var(--white)' } : {}) }}
          >
            {f.label}
          </a>
        ))}
      </nav>

      {error && <p className="form-error">Could not load trades: {error.message}</p>}

      {trades.length === 0 ? (
        <div className="trading-empty">No trades match this filter.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Side</th>
                <th scope="col">Opened</th>
                <th scope="col">Closed</th>
                <th scope="col">Realized P&amp;L</th>
                <th scope="col">Status</th>
                <th scope="col">Period</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => (
                <tr key={t.id}>
                  <td data-l="Symbol">{t.symbol}</td>
                  <td data-l="Side" style={{ textTransform: 'capitalize' }}>{t.side}</td>
                  <td data-l="Opened">{new Date(t.opened_at).toLocaleString()}</td>
                  <td data-l="Closed">{t.closed_at ? new Date(t.closed_at).toLocaleString() : '-'}</td>
                  <td data-l="Realized P&L" className="num" style={{ color: t.realized_pnl_cents < 0 ? '#A11D1D' : '#2E7D4F' }}>{usd(t.realized_pnl_cents)}</td>
                  <td data-l="Status"><span className={`badge badge-${t.status}`}>{t.status}</span></td>
                  <td data-l="Period" className="small">{t.counted_in_period_id ? 'Claimed' : 'Unclaimed'}</td>
                  <td data-l="Action">
                    <TradeRowActions tradeId={t.id} status={t.status} hasEvidence={tradesWithEvidence.has(t.id)} />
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
