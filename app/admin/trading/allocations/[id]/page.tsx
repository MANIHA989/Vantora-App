import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAdmin, usd } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { allocationCapInfo, shortRef } from '@/lib/trading';
import AllocationLifecyclePanel from '@/components/admin/AllocationLifecyclePanel';

export const metadata = { title: 'Admin - Allocation detail' };

type AllocationRow = {
  id: string;
  member_id: string;
  principal_cents: number;
  max_multiple_bp: number;
  total_profit_credited_cents: number;
  total_loss_credited_cents: number;
  total_principal_returned_cents: number;
  status: 'active' | 'paused' | 'capped' | 'closed';
  note: string | null;
  effective_from: string;
  closed_at: string | null;
  created_at: string;
};

type ReturnRow = {
  id: string;
  allocation_id: string;
  requested_amount_cents: number;
  status: 'pending_payment' | 'confirmed' | 'cancelled';
  reason: string;
  approved_by: string | null;
  approved_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancelled_reason: string | null;
  created_at: string;
};

type PaymentRow = {
  id: string;
  return_id: string;
  amount_cents: number;
  currency: string;
  reference: string;
  confirmed_by: string | null;
  confirmed_at: string;
};

type CorrectionRow = {
  id: string;
  payment_id: string;
  allocation_id: string;
  correction_amount_cents: number;
  reason: string;
  actor_id: string | null;
  created_at: string;
};

type PauseLogRow = {
  id: string;
  allocation_id: string;
  action: 'paused' | 'resumed';
  reason: string | null;
  actor_id: string | null;
  created_at: string;
};

type ClosureRow = {
  id: string;
  allocation_id: string;
  closure_type: 'normal' | 'force';
  reason: string;
  actor_id: string | null;
  snapshot: Record<string, unknown>;
  created_at: string;
};

export default async function AdminAllocationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase } = await requireAdmin('/admin/trading/allocations');

  const { data: allocation } = await supabase
    .from('trading_allocations')
    .select(
      'id, member_id, principal_cents, max_multiple_bp, total_profit_credited_cents, total_loss_credited_cents, total_principal_returned_cents, status, note, effective_from, closed_at, created_at',
    )
    .eq('id', id)
    .maybeSingle<AllocationRow>();

  if (!allocation) notFound();

  const admin = createAdminClient();
  const { data: memberProfile } = await admin
    .from('profiles')
    .select('id, full_name, email')
    .eq('id', allocation.member_id)
    .maybeSingle();

  const [{ data: returnRows }, { data: pauseLogRows }, { data: closureRows }] = await Promise.all([
    supabase
      .from('trading_principal_returns')
      .select('id, allocation_id, requested_amount_cents, status, reason, approved_by, approved_at, cancelled_by, cancelled_at, cancelled_reason, created_at')
      .eq('allocation_id', allocation.id)
      .order('created_at', { ascending: false })
      .returns<ReturnRow[]>(),
    supabase
      .from('trading_allocation_pause_log')
      .select('id, allocation_id, action, reason, actor_id, created_at')
      .eq('allocation_id', allocation.id)
      .order('created_at', { ascending: false })
      .returns<PauseLogRow[]>(),
    supabase
      .from('trading_allocation_closures')
      .select('id, allocation_id, closure_type, reason, actor_id, snapshot, created_at')
      .eq('allocation_id', allocation.id)
      .order('created_at', { ascending: false })
      .returns<ClosureRow[]>(),
  ]);

  const returns = returnRows ?? [];
  const returnIds = returns.map((r) => r.id);
  const { data: paymentRows } = returnIds.length
    ? await supabase
        .from('trading_principal_return_payments')
        .select('id, return_id, amount_cents, currency, reference, confirmed_by, confirmed_at')
        .in('return_id', returnIds)
        .order('confirmed_at', { ascending: false })
        .returns<PaymentRow[]>()
    : { data: [] as PaymentRow[] };
  const payments = paymentRows ?? [];

  const paymentIds = payments.map((p) => p.id);
  const { data: correctionRows } = paymentIds.length
    ? await supabase
        .from('trading_principal_return_corrections')
        .select('id, payment_id, allocation_id, correction_amount_cents, reason, actor_id, created_at')
        .in('payment_id', paymentIds)
        .order('created_at', { ascending: false })
        .returns<CorrectionRow[]>()
    : { data: [] as CorrectionRow[] };
  const corrections = correctionRows ?? [];

  const actorIds = [
    ...new Set(
      [
        ...returns.flatMap((r) => [r.approved_by, r.cancelled_by]),
        ...payments.map((p) => p.confirmed_by),
        ...pauseLogRows?.map((p) => p.actor_id) ?? [],
        ...closureRows?.map((c) => c.actor_id) ?? [],
        ...corrections.map((c) => c.actor_id),
      ].filter((x): x is string => !!x),
    ),
  ];
  const { data: actorRows } = actorIds.length
    ? await admin.from('profiles').select('id, full_name, email').in('id', actorIds)
    : { data: [] as { id: string; full_name: string; email: string }[] };
  const actorById = new Map((actorRows ?? []).map((a) => [a.id, a.full_name || a.email]));

  const { maxProfitCents, remainingCapCents, usedPct, capCents } = allocationCapInfo(
    allocation.principal_cents,
    allocation.max_multiple_bp,
    allocation.total_profit_credited_cents,
  );

  const outstandingPrincipalCents = allocation.principal_cents - allocation.total_principal_returned_cents;
  const openReturn = returns.find((r) => r.status === 'pending_payment') ?? null;

  const memberLabel = memberProfile?.full_name || memberProfile?.email || allocation.member_id.slice(0, 8) + '…';

  return (
    <>
      <p className="small" style={{ marginBottom: 10 }}>
        <Link href="/admin/trading/allocations">&larr; Back to allocations</Link>
      </p>
      <h1>
        Allocation <code>{shortRef(allocation.id)}</code> &middot; {memberLabel}
      </h1>
      <p className="trading-sub">
        Opened {new Date(allocation.effective_from).toLocaleDateString()}
        {/* Newly discovered defect (this audit round): closed_at is also stamped by
            pause_trading_allocation() on first pause, not only by closure - gate on
            status too so a paused allocation isn't shown as "closed". */}
        {allocation.status === 'closed' && allocation.closed_at ? ` · closed ${new Date(allocation.closed_at).toLocaleDateString()}` : ''}
      </p>

      <div className="trading-stats">
        <div className="trading-stat">
          <span className="label">Principal</span>
          <span className="value">{usd(allocation.principal_cents)}</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Profit credited (lifetime)</span>
          <span className="value">{usd(allocation.total_profit_credited_cents)}</span>
          {allocation.total_loss_credited_cents > 0 && (
            <span className="sub">{usd(allocation.total_loss_credited_cents)} lifetime losses recorded</span>
          )}
        </div>
        <div className="trading-stat light">
          <span className="label">Principal returned (confirmed)</span>
          <span className="value">{usd(allocation.total_principal_returned_cents)}</span>
          <span className="sub">{usd(outstandingPrincipalCents)} outstanding</span>
        </div>
        <div className="trading-stat light">
          <span className="label">Remaining profit headroom</span>
          <span className="value">{usd(remainingCapCents)}</span>
          <span className="sub">of {usd(maxProfitCents)} total profit cap</span>
        </div>
        <div className="trading-stat">
          <span className="label">Status</span>
          <span className="value" style={{ fontSize: 20 }}>
            <span className={`badge badge-${allocation.status}`}>{allocation.status}</span>
          </span>
        </div>
      </div>

      <div style={{ maxWidth: 420, marginBottom: 24 }}>
        <span className="small">
          {usedPct}% of lifetime payout cap used (total lifetime cap: {usd(capCents)} = 2.5&times; principal; principal-return
          headroom is reserved separately and is unaffected by profit/loss posting)
        </span>
        <div className="cap-bar">
          <span style={{ width: `${usedPct}%` }} />
        </div>
      </div>

      {allocation.note && (
        <p className="small" style={{ marginBottom: 24 }}>
          <b>Note:</b> {allocation.note}
        </p>
      )}

      <AllocationLifecyclePanel
        allocationId={allocation.id}
        status={allocation.status}
        outstandingPrincipalCents={outstandingPrincipalCents}
        openReturn={
          openReturn
            ? { id: openReturn.id, requestedAmountCents: openReturn.requested_amount_cents }
            : null
        }
      />

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 10 }}>Principal-return approvals</h2>
      {returns.length === 0 ? (
        <div className="trading-empty">No principal-return approvals for this allocation yet.</div>
      ) : (
        <div className="scroll" style={{ marginBottom: 28 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Approved</th>
                <th scope="col">Amount</th>
                <th scope="col">Paid so far</th>
                <th scope="col">Status</th>
                <th scope="col">Reason</th>
                <th scope="col">Administrator</th>
              </tr>
            </thead>
            <tbody>
              {returns.map((r) => {
                const paid = payments.filter((p) => p.return_id === r.id).reduce((s, p) => s + p.amount_cents, 0);
                return (
                  <tr key={r.id}>
                    <td data-l="Approved">{new Date(r.created_at).toLocaleString()}</td>
                    <td data-l="Amount" className="num">{usd(r.requested_amount_cents)}</td>
                    <td data-l="Paid so far" className="num">{usd(paid)}</td>
                    <td data-l="Status"><span className={`badge badge-${r.status}`}>{r.status.replace('_', ' ')}</span></td>
                    <td data-l="Reason" className="small">
                      {r.reason}
                      {r.status === 'cancelled' && r.cancelled_reason && (
                        <div className="small" style={{ color: '#FF8A8A' }}>Cancelled: {r.cancelled_reason}</div>
                      )}
                    </td>
                    <td data-l="Administrator" className="small">
                      {r.approved_by ? actorById.get(r.approved_by) ?? r.approved_by.slice(0, 8) + '…' : '-'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Confirmed payments</h2>
      {payments.length === 0 ? (
        <div className="trading-empty">No confirmed payments recorded yet.</div>
      ) : (
        <div className="scroll" style={{ marginBottom: 28 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Confirmed</th>
                <th scope="col">Amount</th>
                <th scope="col">Currency</th>
                <th scope="col">Reference</th>
                <th scope="col">Administrator</th>
                <th scope="col">Corrections</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => {
                const paymentCorrections = corrections.filter((c) => c.payment_id === p.id);
                const netCorrection = paymentCorrections.reduce((s, c) => s + c.correction_amount_cents, 0);
                return (
                  <tr key={p.id}>
                    <td data-l="Confirmed">{new Date(p.confirmed_at).toLocaleString()}</td>
                    <td data-l="Amount" className="num">{usd(p.amount_cents)}</td>
                    <td data-l="Currency">{p.currency}</td>
                    <td data-l="Reference" className="small">{p.reference}</td>
                    <td data-l="Administrator" className="small">
                      {p.confirmed_by ? actorById.get(p.confirmed_by) ?? p.confirmed_by.slice(0, 8) + '…' : '-'}
                    </td>
                    <td data-l="Corrections" className="small">
                      {paymentCorrections.length === 0 ? (
                        '-'
                      ) : (
                        <>
                          net {netCorrection >= 0 ? '+' : ''}
                          {usd(netCorrection)} ({paymentCorrections.length})
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Pause / resume history</h2>
      {!pauseLogRows || pauseLogRows.length === 0 ? (
        <div className="trading-empty">No pause/resume actions recorded yet.</div>
      ) : (
        <ul className="trading-recent" style={{ marginBottom: 28 }}>
          {pauseLogRows.map((p) => (
            <li key={p.id}>
              <span>
                <b>{p.action}</b>
                {p.reason ? ` — ${p.reason}` : ''} ({p.actor_id ? actorById.get(p.actor_id) ?? p.actor_id.slice(0, 8) + '…' : '-'})
              </span>
              <time>{new Date(p.created_at).toLocaleString()}</time>
            </li>
          ))}
        </ul>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Closure</h2>
      {!closureRows || closureRows.length === 0 ? (
        <div className="trading-empty">This allocation has not been closed.</div>
      ) : (
        closureRows.map((c) => (
          <div key={c.id} className={`confirm-box${c.closure_type === 'force' ? ' danger' : ''}`} style={{ marginBottom: 16 }}>
            <p>
              <span className={`badge badge-${c.closure_type}`}>{c.closure_type === 'force' ? 'Exceptional force-close' : 'Normal closure'}</span>{' '}
              on {new Date(c.created_at).toLocaleString()} by {c.actor_id ? actorById.get(c.actor_id) ?? c.actor_id.slice(0, 8) + '…' : '-'}
            </p>
            <p className="small"><b>Reason:</b> {c.reason}</p>
            {typeof c.snapshot?.outstanding_principal_cents === 'number' && (c.snapshot.outstanding_principal_cents as number) > 0 && (
              <p className="small" style={{ color: '#FF8A8A' }}>
                <b>Recorded outstanding liability at closure:</b> {usd(c.snapshot.outstanding_principal_cents as number)} — this was never written off; it remains a permanent part of this closure&apos;s audit record.
              </p>
            )}
          </div>
        ))
      )}
    </>
  );
}
