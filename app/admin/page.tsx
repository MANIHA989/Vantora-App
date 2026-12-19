import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';

export const metadata = { title: 'Admin overview' };

export default async function AdminOverview() {
  await requireAdmin();
  const admin = createAdminClient();

  const [
    { count: memberCount },
    { count: paidOrders },
    { data: revenueRows },
    { count: pendingWithdrawals },
    { data: pendingAmountRows },
  ] = await Promise.all([
    admin.from('profiles').select('id', { count: 'exact', head: true }),
    admin.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'paid'),
    admin.from('orders').select('amount_cents').eq('status', 'paid'),
    admin.from('withdrawals').select('id', { count: 'exact', head: true }).eq('status', 'requested'),
    admin.from('withdrawals').select('amount_cents').eq('status', 'requested'),
  ]);

  const revenueCents = (revenueRows ?? []).reduce((s, r) => s + r.amount_cents, 0);
  const pendingWithdrawalCents = (pendingAmountRows ?? []).reduce((s, r) => s + r.amount_cents, 0);

  return (
    <div className="dash-card">
      <h1>Overview</h1>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div className="card"><span className="small">Members</span><b className="stat">{memberCount ?? 0}</b></div>
        <div className="card"><span className="small">Paid orders</span><b className="stat">{paidOrders ?? 0}</b></div>
        <div className="card navy" style={{ background: 'rgba(255,255,255,.07)', borderColor: 'rgba(242,183,5,.4)' }}><span className="small">Total revenue</span><b className="stat">{usd(revenueCents)}</b></div>
        <div className="card"><span className="small">Pending withdrawals</span><b className="stat">{pendingWithdrawals ?? 0}</b><span className="small">{usd(pendingWithdrawalCents)} requested</span></div>
      </div>
      <p className="small" style={{ marginTop: 24 }}>
        Use the menu to review members, orders, approve withdrawals, and run monthly rank/pool payouts.
      </p>
    </div>
  );
}
