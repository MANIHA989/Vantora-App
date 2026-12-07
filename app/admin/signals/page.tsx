import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin } from '@/lib/auth';
import PostSignalForm from '@/components/admin/PostSignalForm';
import SignalStatusSelect from '@/components/admin/SignalStatusSelect';

export const metadata = { title: 'Admin - Signals' };

type SignalRow = {
  id: number;
  pair: string;
  direction: 'long' | 'short';
  entry: string;
  stop_loss: string;
  target: string;
  notes: string;
  status: string;
  created_at: string;
};

export default async function AdminSignalsPage() {
  await requireAdmin('/admin/signals');
  const admin = createAdminClient();

  const { count: activeSubs } = await admin
    .from('signal_subscriptions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'active')
    .gt('ends_at', new Date().toISOString());

  const { data: signals } = await admin
    .from('signals')
    .select('id, pair, direction, entry, stop_loss, target, notes, status, created_at')
    .order('created_at', { ascending: false })
    .limit(100)
    .returns<SignalRow[]>();

  return (
    <div className="dash-card">
      <h1>Signals</h1>
      <p className="small" style={{ marginBottom: 20 }}>{activeSubs ?? 0} active subscriber{activeSubs === 1 ? '' : 's'}.</p>

      <PostSignalForm />

      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Posted</th>
              <th scope="col">Pair</th>
              <th scope="col">Dir</th>
              <th scope="col">Entry</th>
              <th scope="col">Stop-loss</th>
              <th scope="col">Target</th>
              <th scope="col">Notes</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {(signals ?? []).map((s) => (
              <tr key={s.id}>
                <td>{new Date(s.created_at).toLocaleString()}</td>
                <td>{s.pair}</td>
                <td>{s.direction === 'long' ? 'Long' : 'Short'}</td>
                <td>{s.entry}</td>
                <td>{s.stop_loss}</td>
                <td>{s.target}</td>
                <td>{s.notes}</td>
                <td><SignalStatusSelect id={s.id} status={s.status} /></td>
              </tr>
            ))}
            {(!signals || signals.length === 0) && (
              <tr><td colSpan={8}>No signals posted yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
