import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';
import PoolPeriodForm from '@/components/admin/PoolPeriodForm';
import RankRunner from '@/components/admin/RankRunner';
import RunPoolButton from '@/components/admin/RunPoolButton';

export const metadata = { title: 'Admin - Ranks & pools' };

type PeriodRow = {
  id: number;
  period_start: string;
  period_end: string;
  net_profit_cents: number;
  status: 'draft' | 'approved';
};

type RankRow = { id: number; name: string; monthly_target_cents: number; reward_cents: number };

export default async function AdminPoolsPage() {
  await requireAdmin('/admin/pools');
  const admin = createAdminClient();

  const [{ data: periods }, { data: ranks }, { data: rankAwards }] = await Promise.all([
    admin.from('pool_periods').select('id, period_start, period_end, net_profit_cents, status').order('period_start', { ascending: false }).returns<PeriodRow[]>(),
    admin.from('ranks').select('id, name, monthly_target_cents, reward_cents').order('monthly_target_cents', { ascending: true }).returns<RankRow[]>(),
    admin.from('member_ranks').select('id', { count: 'exact', head: true }),
  ]);

  return (
    <div className="dash-card">
      <h1>Ranks & pools</h1>
      <p className="small" style={{ marginBottom: 24 }}>
        Sales basis is currently <b>team</b> (a member's own sales plus their whole downline). Rank skipping and earning from
        multiple pools at once are both allowed by default - ask the client to confirm these, I can change either easily.
      </p>

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Ranks</h2>
      <div className="scroll" style={{ marginBottom: 14 }}>
        <table>
          <thead><tr><th scope="col">Rank</th><th scope="col">Monthly target</th><th scope="col">Reward</th></tr></thead>
          <tbody>
            {(ranks ?? []).map((r) => (
              <tr key={r.id}><td data-l="Rank">{r.name}</td><td data-l="Target">{usd(r.monthly_target_cents)}</td><td data-l="Reward">{usd(r.reward_cents)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small" style={{ marginBottom: 10 }}>{rankAwards?.length ?? 0} rank rewards awarded so far.</p>
      <RankRunner />

      <h2 style={{ fontSize: 18, margin: '32px 0 10px' }}>Pool periods</h2>
      <PoolPeriodForm />

      <div className="scroll" style={{ marginTop: 18 }}>
        <table>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">Net profit</th>
              <th scope="col">Status</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {(periods ?? []).map((p) => (
              <tr key={p.id}>
                <td data-l="Period">{p.period_start} to {p.period_end}</td>
                <td data-l="Net profit">{usd(p.net_profit_cents)}</td>
                <td data-l="Status" style={{ textTransform: 'capitalize' }}>{p.status}</td>
                <td data-l="Action">{p.status === 'draft' ? <RunPoolButton periodId={p.id} /> : <span className="small">Done</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(!periods || periods.length === 0) && <p className="muted">No pool periods yet. Create one above.</p>}
    </div>
  );
}
