import Link from 'next/link';
import { requireMember, usd } from '@/lib/auth';
import { allocationCapInfo, shortRef } from '@/lib/trading';

export const metadata = { title: 'My trading allocations' };

type AllocationRow = {
  id: string;
  principal_cents: number;
  max_multiple_bp: number;
  total_profit_credited_cents: number;
  total_loss_credited_cents: number;
  status: 'active' | 'paused' | 'capped' | 'closed';
  effective_from: string;
  closed_at: string | null;
};

export default async function MemberAllocationsPage() {
  const { supabase } = await requireMember('/dashboard/trading/allocations');

  // RLS-scoped to the signed-in member automatically (see page.tsx note).
  const { data: allocRows, error } = await supabase
    .from('trading_allocations')
    .select('id, principal_cents, max_multiple_bp, total_profit_credited_cents, total_loss_credited_cents, status, effective_from, closed_at')
    .order('effective_from', { ascending: false })
    .returns<AllocationRow[]>();
  const allocations = allocRows ?? [];

  return (
    <>
      <h1>My allocations</h1>
      <p className="trading-sub">
        Each allocation is your own recorded trading principal, with its own lifetime 2.5&times;-payout limit (principal plus
        profit). Click an allocation to see its full profit history.
      </p>

      {error && <p className="form-error">Could not load your allocations: {error.message}</p>}

      {allocations.length === 0 ? (
        <div className="trading-empty">No allocations yet.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Principal</th>
                <th scope="col">Profit credited</th>
                <th scope="col">Payout-cap usage</th>
                <th scope="col">Status</th>
                <th scope="col">Opened</th>
              </tr>
            </thead>
            <tbody>
              {allocations.map((a) => {
                const { maxProfitCents, remainingCapCents, usedPct } = allocationCapInfo(
                  a.principal_cents,
                  a.max_multiple_bp,
                  a.total_profit_credited_cents,
                );
                return (
                  <tr key={a.id}>
                    <td data-l="Reference">
                      <Link href={`/dashboard/trading/allocations/${a.id}`}><code>{shortRef(a.id)}</code></Link>
                    </td>
                    <td data-l="Principal" className="num">{usd(a.principal_cents)}</td>
                    <td data-l="Profit credited" className="num">
                      {usd(a.total_profit_credited_cents)}
                      {a.total_loss_credited_cents > 0 && <div className="small">{usd(a.total_loss_credited_cents)} losses recorded</div>}
                    </td>
                    <td data-l="Payout-cap usage" style={{ minWidth: 130 }}>
                      <span className="small">{usedPct}% used &middot; {usd(remainingCapCents)} remaining of {usd(maxProfitCents)}</span>
                      <div className="cap-bar"><span style={{ width: `${usedPct}%` }} /></div>
                    </td>
                    <td data-l="Status"><span className={`badge badge-${a.status}`}>{a.status}</span></td>
                    <td data-l="Opened">{new Date(a.effective_from).toLocaleDateString()}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="confirm-box" style={{ maxWidth: 640, marginTop: 24 }}>
        <p>
          <b>About the 2.5x cap:</b> &quot;Payout-cap usage&quot; shows how much of your allocation&apos;s total lifetime payout
          limit (principal + profit, capped at 2.5&times; your principal) has been used by credited profit so far. It never
          drops when a loss is recorded - only lifetime profit counts against it, and it is restored only if a period is
          formally reversed by an administrator.
        </p>
      </div>
    </>
  );
}
