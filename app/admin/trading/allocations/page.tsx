import Link from 'next/link';
import { requireAdmin, usd } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import AllocationForm from '@/components/admin/AllocationForm';

export const metadata = { title: 'Admin - Trading allocations' };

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

export default async function TradingAllocationsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  const { q } = await searchParams;

  // Trading table read: session-bound client (RLS/is_admin()), never
  // the service-role client - required by the migration's own grants.
  const { data: allocRows, error } = await supabase
    .from('trading_allocations')
    .select('id, member_id, principal_cents, max_multiple_bp, total_profit_credited_cents, total_loss_credited_cents, status, note, effective_from, closed_at, created_at, total_principal_returned_cents')
    .order('created_at', { ascending: false })
    .limit(300)
    .returns<AllocationRow[]>();

  let allocations = allocRows ?? [];

  // Member search/filter: profiles is not a trading table, so this
  // incidental name/email lookup uses the service-role client, the same
  // as app/admin/members/page.tsx does for the same kind of lookup.
  const admin = createAdminClient();
  const memberIds = [...new Set(allocations.map((a) => a.member_id))];
  const { data: profileRows } = memberIds.length
    ? await admin.from('profiles').select('id, full_name, email').in('id', memberIds)
    : { data: [] as { id: string; full_name: string; email: string }[] };
  const profileById = new Map((profileRows ?? []).map((p) => [p.id, p]));

  if (q) {
    const needle = q.toLowerCase();
    allocations = allocations.filter((a) => {
      const p = profileById.get(a.member_id);
      return p && (p.full_name?.toLowerCase().includes(needle) || p.email?.toLowerCase().includes(needle));
    });
  }

  return (
    <>
      <h1>Allocations</h1>
      <p className="trading-sub">Each allocation is a member&apos;s recorded trading principal, with its own lifetime 2.5x total-payout cap.</p>

      <AllocationForm />

      <form style={{ marginBottom: 18 }}>
        <input name="q" placeholder="Search by member name or email" defaultValue={q} style={{ maxWidth: 360 }} />
      </form>

      {error && <p className="form-error">Could not load allocations: {error.message}</p>}

      {allocations.length === 0 ? (
        <div className="trading-empty">{q ? 'No allocations match that search.' : 'No allocations yet. Create one above.'}</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Member</th>
                <th scope="col">Principal</th>
                <th scope="col">Credited profit</th>
                <th scope="col">Cap used</th>
                <th scope="col">Outstanding principal</th>
                <th scope="col">Status</th>
                <th scope="col">Opened</th>
                <th scope="col">Note</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              {allocations.map((a) => {
                const member = profileById.get(a.member_id);
                const capCents = Math.round((a.principal_cents * a.max_multiple_bp) / 10000);
                const maxProfitCents = capCents - a.principal_cents;
                const pct = maxProfitCents > 0 ? Math.min(100, Math.round((a.total_profit_credited_cents / maxProfitCents) * 100)) : 0;
                const outstandingPrincipalCents = a.principal_cents - a.total_principal_returned_cents;
                return (
                  <tr key={a.id}>
                    <td data-l="Member">{member?.full_name || member?.email || a.member_id.slice(0, 8) + '…'}</td>
                    <td data-l="Principal" className="num">{usd(a.principal_cents)}</td>
                    <td data-l="Credited profit" className="num">
                      {usd(a.total_profit_credited_cents)}
                      {a.total_loss_credited_cents > 0 && <div className="small">{usd(a.total_loss_credited_cents)} lifetime losses</div>}
                    </td>
                    <td data-l="Cap used" style={{ minWidth: 120 }}>
                      <span className="small">{pct}% of {usd(maxProfitCents)} headroom</span>
                      <div className="cap-bar"><span style={{ width: `${pct}%` }} /></div>
                    </td>
                    <td data-l="Outstanding principal" className="num" style={outstandingPrincipalCents > 0 ? { color: '#FF8A8A', fontWeight: 600 } : undefined}>
                      {usd(outstandingPrincipalCents)}
                      {outstandingPrincipalCents > 0 && a.status === 'closed' && (
                        <div className="small" style={{ color: '#FF8A8A' }}>unresolved liability on closed allocation</div>
                      )}
                    </td>
                    <td data-l="Status"><span className={`badge badge-${a.status}`}>{a.status}</span></td>
                    <td data-l="Opened">{new Date(a.effective_from).toLocaleDateString()}</td>
                    <td data-l="Note" className="small">{a.note || '-'}</td>
                    <td data-l="">
                      <Link className="small" href={`/admin/trading/allocations/${a.id}`}>Manage &rarr;</Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
