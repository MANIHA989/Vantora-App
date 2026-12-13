import { requireAdmin, usd } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export const metadata = { title: 'Admin - Trading overview' };

type ActivityRow = {
  id: number;
  action: string;
  target: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
};

const ACTIVITY_LABEL: Record<string, string> = {
  trading_allocation_created: 'Allocation created',
  trading_trade_recorded: 'Trade recorded',
  trading_trade_evidence_submitted: 'Evidence submitted',
  trading_trade_verified: 'Trade verified',
  trading_trade_rejected: 'Trade rejected',
  trading_period_opened: 'Period opened',
  trading_period_posted: 'Period posted',
  trading_period_reversed: 'Period reversed',
};

export default async function TradingOverviewPage() {
  const { supabase } = await requireAdmin('/admin/trading');

  // All five reads below go through the session-bound client (RLS,
  // is_admin()-backed), exactly as the trading grants require - never
  // the service-role admin client. audit_log is a different, general
  // table (not one of the five trading_* tables the migration's grants
  // govern), so it's read the same way the rest of this admin area
  // already reads it: via the service-role client.
  const [
    { data: allocRows },
    { count: tradeCount },
    { count: verifiedCount },
    { count: unverifiedCount },
    { data: postedTrades },
    { data: credits },
  ] = await Promise.all([
    supabase.from('trading_allocations').select('principal_cents, status, total_principal_returned_cents'),
    supabase.from('trading_trades').select('id', { count: 'exact', head: true }),
    supabase.from('trading_trades').select('id', { count: 'exact', head: true }).eq('status', 'verified'),
    supabase.from('trading_trades').select('id', { count: 'exact', head: true }).eq('status', 'unverified'),
    supabase
      .from('trading_trades')
      .select('realized_pnl_cents, trading_pnl_periods!inner(status)')
      .eq('trading_pnl_periods.status', 'posted'),
    supabase
      .from('trading_allocation_credits')
      .select('credited_amount_cents, trading_pnl_periods!inner(status)')
      .eq('trading_pnl_periods.status', 'posted'),
  ]);

  const allocations = (allocRows ?? []) as { principal_cents: number; status: string; total_principal_returned_cents: number }[];
  // Includes 'paused' - a paused allocation is still live (mid-settlement,
  // not yet returned or closed) and must not disappear from "deployed
  // capital" just because it isn't earning further profit right now.
  const activeAllocations = allocations.filter((a) => a.status === 'active' || a.status === 'capped' || a.status === 'paused');
  const pausedAllocations = allocations.filter((a) => a.status === 'paused');
  const totalAllocatedCents = activeAllocations.reduce((s, a) => s + a.principal_cents, 0);

  // Outstanding principal across EVERY allocation, closed ones included -
  // a force-closed allocation can still carry an unresolved liability
  // (see force_close_trading_allocation: it never zeroes principal_cents
  // or total_principal_returned_cents to make the gap disappear), so this
  // sum must not be scoped to "active" allocations only, or a force-closed
  // liability would vanish from this overview entirely.
  const totalOutstandingPrincipalCents = allocations.reduce(
    (s, a) => s + Math.max(a.principal_cents - a.total_principal_returned_cents, 0),
    0,
  );

  const totalPostedPnlCents = (postedTrades ?? []).reduce((s, t: { realized_pnl_cents: number }) => s + t.realized_pnl_cents, 0);
  const totalCreditedCents = (credits ?? []).reduce(
    (s, c: { credited_amount_cents: number }) => s + Math.max(c.credited_amount_cents, 0),
    0,
  );

  const admin = createAdminClient();
  const { data: activity } = await admin
    .from('audit_log')
    .select('id, action, target, details, created_at')
    .like('action', 'trading_%')
    .order('created_at', { ascending: false })
    .limit(15)
    .returns<ActivityRow[]>();

  return (
    <>
      <h1>Trading overview</h1>
      <p className="trading-sub">Live figures from the trading ledger. All numbers come from the trading RPCs and tables directly - nothing here is estimated.</p>

      <div className="trading-stats">
        <div className="trading-stat">
          <span className="label">Total allocated capital</span>
          <span className="value">{usd(totalAllocatedCents)}</span>
          <span className="sub">across {activeAllocations.length} active allocation{activeAllocations.length === 1 ? '' : 's'}</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Active allocations</span>
          <span className="value">{activeAllocations.length}</span>
          <span className="sub">
            of {allocations.length} total ({allocations.length - activeAllocations.length} closed{pausedAllocations.length > 0 ? `, ${pausedAllocations.length} paused` : ''})
          </span>
        </div>
        <div className="trading-stat light">
          <span className="label">Outstanding principal</span>
          <span className="value" style={{ color: totalOutstandingPrincipalCents > 0 ? '#A11D1D' : undefined }}>
            {usd(totalOutstandingPrincipalCents)}
          </span>
          <span className="sub">across every allocation, including closed ones - never written off by force-close</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Recorded trades</span>
          <span className="value">{tradeCount ?? 0}</span>
          <span className="sub">{verifiedCount ?? 0} verified · {unverifiedCount ?? 0} unverified</span>
        </div>
        <div className="trading-stat">
          <span className="label">Total posted P&amp;L</span>
          <span className="value">{usd(totalPostedPnlCents)}</span>
          <span className="sub">sum of verified trades in posted periods</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Profit credited to members</span>
          <span className="value">{usd(totalCreditedCents)}</span>
          <span className="sub">from currently-posted periods, after the 2.5x cap</span>
        </div>
      </div>

      <h2 style={{ fontSize: 18, marginBottom: 12 }}>Recent trading activity</h2>
      {activity && activity.length > 0 ? (
        <ul className="trading-recent">
          {activity.map((a) => (
            <li key={a.id}>
              <span>{ACTIVITY_LABEL[a.action] ?? a.action}{a.target ? ` — ${a.target.slice(0, 8)}…` : ''}</span>
              <time dateTime={a.created_at}>{new Date(a.created_at).toLocaleString()}</time>
            </li>
          ))}
        </ul>
      ) : (
        <div className="trading-empty">No trading activity yet. Create an allocation to get started.</div>
      )}
    </>
  );
}
