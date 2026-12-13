import { requireMember, usd } from '@/lib/auth';
import { allocationCapInfo } from '@/lib/trading';

export const metadata = { title: 'Trading overview' };

type AllocationRow = {
  id: string;
  principal_cents: number;
  max_multiple_bp: number;
  total_profit_credited_cents: number;
  total_loss_credited_cents: number;
  total_principal_returned_cents: number;
  status: 'active' | 'paused' | 'capped' | 'closed';
};

export default async function MemberTradingOverviewPage() {
  const { supabase } = await requireMember('/dashboard/trading');

  // RLS ("own trading allocations": member_id = auth.uid() or is_admin())
  // already scopes this to the signed-in member - no explicit member_id
  // filter is added here, the same way the rest of this dashboard (e.g.
  // app/dashboard/commissions) trusts RLS rather than re-filtering.
  const { data: allocRows, error } = await supabase
    .from('trading_allocations')
    .select('id, principal_cents, max_multiple_bp, total_profit_credited_cents, total_loss_credited_cents, total_principal_returned_cents, status')
    .returns<AllocationRow[]>();

  const allocations = allocRows ?? [];
  // Includes 'paused' - a paused allocation is still yours and still
  // deployed; it has not been returned or closed, so it must not drop out
  // of "active" totals just because it is mid-settlement.
  const activeAllocations = allocations.filter((a) => a.status === 'active' || a.status === 'capped' || a.status === 'paused');
  const totalOutstandingPrincipalCents = allocations.reduce(
    (s, a) => s + Math.max(a.principal_cents - a.total_principal_returned_cents, 0),
    0,
  );

  const totalAllocatedCents = activeAllocations.reduce((s, a) => s + a.principal_cents, 0);
  // These two lifetime counters are maintained exclusively by the RPCs
  // (post_trading_pnl_period / reverse_trading_pnl_period) and already
  // reflect any reversal - they are not re-derived here.
  const totalProfitCreditedCents = allocations.reduce((s, a) => s + a.total_profit_credited_cents, 0);
  const totalLossCents = allocations.reduce((s, a) => s + a.total_loss_credited_cents, 0);
  const netPosted = totalProfitCreditedCents - totalLossCents;

  const remainingCapacityCents = activeAllocations.reduce((s, a) => {
    const { remainingCapCents } = allocationCapInfo(a.principal_cents, a.max_multiple_bp, a.total_profit_credited_cents);
    return s + remainingCapCents;
  }, 0);

  let overallStatus = 'No allocations yet';
  if (allocations.length > 0) {
    if (activeAllocations.length === 0) overallStatus = 'All allocations closed';
    else if (activeAllocations.every((a) => a.status === 'capped')) overallStatus = 'Capped (at lifetime payout limit)';
    else overallStatus = 'Active';
  }

  return (
    <>
      <h1>Trading overview</h1>
      <p className="trading-sub">
        A summary of your trading-pool allocations. Every figure here comes directly from your account&apos;s own records - nothing is estimated.
      </p>

      {error && <p className="form-error">Could not load your trading data: {error.message}</p>}

      {allocations.length === 0 ? (
        <div className="trading-empty">
          You don&apos;t have a trading allocation yet. An administrator sets one up once your principal is confirmed.
        </div>
      ) : (
        <>
          <div className="trading-stats">
            <div className="trading-stat">
              <span className="label">Total allocated capital</span>
              <span className="value">{usd(totalAllocatedCents)}</span>
              <span className="sub">across {activeAllocations.length} active allocation{activeAllocations.length === 1 ? '' : 's'}</span>
            </div>
            <div className="trading-stat light">
              <span className="label">Total profit credited</span>
              <span className="value">{usd(totalProfitCreditedCents)}</span>
              <span className="sub">lifetime, after any reversals</span>
            </div>
            <div className="trading-stat light">
              <span className="label">Net posted P&amp;L</span>
              <span className="value" style={{ color: netPosted < 0 ? '#F2B8B8' : undefined }}>{usd(netPosted)}</span>
              <span className="sub">profit credited minus losses recorded</span>
            </div>
            <div className="trading-stat">
              <span className="label">Remaining payout capacity</span>
              <span className="value">{usd(remainingCapacityCents)}</span>
              <span className="sub">headroom left under your 2.5x cap</span>
            </div>
            <div className="trading-stat light">
              <span className="label">Outstanding principal</span>
              <span className="value">{usd(totalOutstandingPrincipalCents)}</span>
              <span className="sub">principal not yet paid and confirmed back to you, across all allocations</span>
            </div>
            <div className="trading-stat light">
              <span className="label">Trading status</span>
              <span className="value" style={{ fontSize: 20 }}>{overallStatus}</span>
              <span className="sub">{allocations.length} total allocation{allocations.length === 1 ? '' : 's'}</span>
            </div>
          </div>

          <div className="confirm-box" style={{ maxWidth: 640 }}>
            <p>
              <b>What the 2.5x payout cap means:</b> each allocation can pay out a total of up to 2.5&times; its principal over its
              lifetime (your original principal plus profit). Once an allocation&apos;s credited profit reaches that limit it is
              marked &quot;capped&quot; and stops earning further profit credits, though a loss can still be recorded against it.
              See <a href="/dashboard/trading/allocations">My allocations</a> for the exact figures on each one.
            </p>
          </div>
        </>
      )}
    </>
  );
}
