import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMember, usd } from '@/lib/auth';
import { allocationCapInfo, shortRef } from '@/lib/trading';

export const metadata = { title: 'Allocation details' };

type AllocationRow = {
  id: string;
  member_id: string;
  principal_cents: number;
  max_multiple_bp: number;
  total_profit_credited_cents: number;
  total_loss_credited_cents: number;
  status: 'active' | 'paused' | 'capped' | 'closed';
  note: string | null;
  effective_from: string;
  closed_at: string | null;
  created_at: string;
  total_principal_returned_cents: number;
};

type ReturnRow = {
  id: string;
  requested_amount_cents: number;
  status: 'pending_payment' | 'confirmed' | 'cancelled';
  created_at: string;
};

type PaymentRow = {
  id: string;
  return_id: string;
  amount_cents: number;
  confirmed_at: string;
};

type CreditRow = {
  id: number;
  credited_amount_cents: number;
  ledger_id: number | null;
  created_at: string;
  trading_pnl_periods: { id: string; period_start: string; period_end: string; status: string } | null;
};

export default async function MemberAllocationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase } = await requireMember('/dashboard/trading/allocations');

  // RLS ("own trading allocations": member_id = auth.uid() or is_admin())
  // means this query simply returns no row at all if the allocation
  // belongs to someone else - there is no separate ownership check to
  // write here, the database already refuses to hand back another
  // member's allocation no matter what id is requested.
  const { data: allocation } = await supabase
    .from('trading_allocations')
    .select('id, member_id, principal_cents, max_multiple_bp, total_profit_credited_cents, total_loss_credited_cents, total_principal_returned_cents, status, note, effective_from, closed_at, created_at')
    .eq('id', id)
    .maybeSingle<AllocationRow>();

  if (!allocation) notFound();

  // RLS on trading_principal_returns / trading_principal_return_payments is
  // "own-or-admin", same pattern as trading_allocations - a member can only
  // ever read their own records here, never another member's, and never the
  // admin-only trading_principal_return_corrections table (not queried on
  // this page at all, by design: corrections are a privileged admin detail).
  const { data: returnRows } = await supabase
    .from('trading_principal_returns')
    .select('id, requested_amount_cents, status, created_at')
    .eq('allocation_id', allocation.id)
    .order('created_at', { ascending: false })
    .returns<ReturnRow[]>();
  const returns = returnRows ?? [];

  const returnIds = returns.map((r) => r.id);
  const { data: paymentRows } = returnIds.length
    ? await supabase
        .from('trading_principal_return_payments')
        .select('id, return_id, amount_cents, confirmed_at')
        .in('return_id', returnIds)
        .order('confirmed_at', { ascending: false })
        .returns<PaymentRow[]>()
    : { data: [] as PaymentRow[] };
  const payments = paymentRows ?? [];

  const { data: readinessData } = await supabase.rpc('trading_allocation_settlement_readiness', {
    p_allocation_id: allocation.id,
  });
  const readiness = readinessData as { ready: boolean; blockers?: string[] } | null;

  const outstandingPrincipalCents = allocation.principal_cents - allocation.total_principal_returned_cents;
  const approvedPendingCents = returns
    .filter((r) => r.status === 'pending_payment')
    .reduce((s, r) => s + r.requested_amount_cents - payments.filter((p) => p.return_id === r.id).reduce((s2, p) => s2 + p.amount_cents, 0), 0);
  const confirmedReturnedCents = allocation.total_principal_returned_cents;

  const { data: creditRows } = await supabase
    .from('trading_allocation_credits')
    .select('id, credited_amount_cents, ledger_id, created_at, trading_pnl_periods!inner(id, period_start, period_end, status)')
    .eq('allocation_id', allocation.id)
    .eq('trading_pnl_periods.status', 'posted')
    .order('created_at', { ascending: false })
    .returns<CreditRow[]>();
  const credits = creditRows ?? [];

  const { maxProfitCents, remainingCapCents, usedPct, capCents } = allocationCapInfo(
    allocation.principal_cents,
    allocation.max_multiple_bp,
    allocation.total_profit_credited_cents,
  );

  return (
    <>
      <p className="small" style={{ marginBottom: 10 }}>
        <Link href="/dashboard/trading/allocations">&larr; Back to my allocations</Link>
      </p>
      <h1>Allocation <code>{shortRef(allocation.id)}</code></h1>
      {/* Newly discovered defect (this audit round): closed_at is also stamped by
          pause_trading_allocation() on first pause (not just by closure), so gating
          on closed_at alone misreported a merely-paused allocation as "closed". */}
      <p className="trading-sub">Opened {new Date(allocation.effective_from).toLocaleDateString()}{allocation.status === 'closed' && allocation.closed_at ? ` · closed ${new Date(allocation.closed_at).toLocaleDateString()}` : ''}</p>

      <div className="trading-stats">
        <div className="trading-stat">
          <span className="label">Principal</span>
          <span className="value">{usd(allocation.principal_cents)}</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Profit credited so far</span>
          <span className="value">{usd(allocation.total_profit_credited_cents)}</span>
          {allocation.total_loss_credited_cents > 0 && <span className="sub">{usd(allocation.total_loss_credited_cents)} lifetime losses recorded</span>}
        </div>
        <div className="trading-stat light">
          <span className="label">Remaining payout cap</span>
          <span className="value">{usd(remainingCapCents)}</span>
          <span className="sub">of {usd(maxProfitCents)} profit headroom</span>
        </div>
        <div className="trading-stat">
          <span className="label">Status</span>
          <span className="value" style={{ fontSize: 20 }}><span className={`badge badge-${allocation.status}`}>{allocation.status}</span></span>
        </div>
      </div>

      <div style={{ maxWidth: 420, marginBottom: 24 }}>
        <span className="small">{usedPct}% of lifetime payout cap used (total lifetime cap: {usd(capCents)} = 2.5&times; principal)</span>
        <div className="cap-bar"><span style={{ width: `${usedPct}%` }} /></div>
      </div>

      {allocation.note && (
        <p className="small" style={{ marginBottom: 24 }}><b>Note:</b> {allocation.note}</p>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Principal return</h2>
      <div className="trading-stats" style={{ marginBottom: 14 }}>
        <div className="trading-stat light">
          <span className="label">Original principal</span>
          <span className="value">{usd(allocation.principal_cents)}</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Approved, pending payment</span>
          <span className="value">{usd(approvedPendingCents)}</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Paid and confirmed</span>
          <span className="value">{usd(confirmedReturnedCents)}</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Outstanding principal</span>
          <span className="value">{usd(outstandingPrincipalCents)}</span>
        </div>
      </div>

      {readiness && (
        <p className="small" style={{ marginBottom: 20 }}>
          <b>Settlement progress:</b>{' '}
          {readiness.ready
            ? 'This allocation is settlement-ready.'
            : 'Not yet settlement-ready.'}
          {!readiness.ready && readiness.blockers && readiness.blockers.length > 0 && (
            <> {readiness.blockers.join('; ')}.</>
          )}
        </p>
      )}

      {returns.length > 0 && (
        <div className="scroll" style={{ marginBottom: 28 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Requested</th>
                <th scope="col">Amount</th>
                <th scope="col">Paid so far</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {returns.map((r) => {
                const paid = payments.filter((p) => p.return_id === r.id).reduce((s, p) => s + p.amount_cents, 0);
                return (
                  <tr key={r.id}>
                    <td data-l="Requested">{new Date(r.created_at).toLocaleDateString()}</td>
                    <td data-l="Amount" className="num">{usd(r.requested_amount_cents)}</td>
                    <td data-l="Paid so far" className="num">{usd(paid)}</td>
                    <td data-l="Status"><span className={`badge badge-${r.status}`}>{r.status.replace('_', ' ')}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Profit history for this allocation</h2>
      {credits.length === 0 ? (
        <div className="trading-empty">No profit has been credited to this allocation yet.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Credited</th>
                <th scope="col">Reference</th>
              </tr>
            </thead>
            <tbody>
              {credits.map((c) => (
                <tr key={c.id}>
                  <td data-l="Period">
                    {c.trading_pnl_periods ? `${new Date(c.trading_pnl_periods.period_start).toLocaleDateString()} – ${new Date(c.trading_pnl_periods.period_end).toLocaleDateString()}` : '-'}
                  </td>
                  <td data-l="Credited" className="num" style={{ color: c.credited_amount_cents < 0 ? '#A11D1D' : '#2E7D4F' }}>
                    {c.credited_amount_cents < 0 ? '-' : '+'}{usd(Math.abs(c.credited_amount_cents))}
                  </td>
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
