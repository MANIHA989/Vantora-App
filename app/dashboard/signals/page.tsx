import Link from 'next/link';
import { requireMember } from '@/lib/auth';

export const metadata = { title: 'Signals' };

type SubRow = { ends_at: string; status: string };
type SignalRow = {
  id: number;
  pair: string;
  direction: 'long' | 'short';
  entry: string;
  stop_loss: string;
  target: string;
  notes: string;
  status: 'open' | 'hit_target' | 'stopped_out' | 'closed';
  created_at: string;
};

export default async function SignalsPage() {
  const { supabase, user } = await requireMember('/dashboard/signals');

  const { data: sub } = await supabase
    .from('signal_subscriptions')
    .select('ends_at, status')
    .eq('member_id', user.id)
    .eq('status', 'active')
    .gt('ends_at', new Date().toISOString())
    .order('ends_at', { ascending: false })
    .maybeSingle<SubRow>();

  if (!sub) {
    return (
      <div className="dash-card">
        <h1>Trading signals</h1>
        <p>You don't have an active signals subscription.</p>
        <Link className="btn btn-primary" href="/signals">View signals plans</Link>
      </div>
    );
  }

  const { data: signals } = await supabase
    .from('signals')
    .select('id, pair, direction, entry, stop_loss, target, notes, status, created_at')
    .order('created_at', { ascending: false })
    .limit(100)
    .returns<SignalRow[]>();

  const STATUS_LABEL: Record<string, string> = {
    open: 'Open',
    hit_target: 'Target hit',
    stopped_out: 'Stopped out',
    closed: 'Closed',
  };

  return (
    <div className="dash-card">
      <h1>Trading signals</h1>
      <p className="small" style={{ marginBottom: 20 }}>
        Subscription active until {new Date(sub.ends_at).toLocaleDateString()}. These are trade ideas, not financial advice - trade with your own funds, at your own risk.
      </p>

      {(!signals || signals.length === 0) ? (
        <p className="muted">No signals posted yet - check back soon.</p>
      ) : (
        <div className="signal-list">
          {signals.map((s) => (
            <div key={s.id} className={`signal-card signal-${s.direction}`}>
              <div className="signal-head">
                <span className="signal-pair">{s.pair}</span>
                <span className={`signal-dir signal-dir-${s.direction}`}>{s.direction === 'long' ? 'LONG' : 'SHORT'}</span>
                <span className="signal-status">{STATUS_LABEL[s.status]}</span>
              </div>
              <div className="signal-levels">
                <span><b>Entry</b> {s.entry}</span>
                <span><b>Stop-loss</b> {s.stop_loss}</span>
                <span><b>Target</b> {s.target}</span>
              </div>
              {s.notes && <p className="signal-notes">{s.notes}</p>}
              <span className="small">{new Date(s.created_at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
