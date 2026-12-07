import { requireMember } from '@/lib/auth';

export const metadata = { title: 'My team – Vantora' };
const TIERS = ['No package', 'Beginner', 'Intermediate', 'Advanced'];

type Row = { level: number; full_name: string; joined_at: string; tier: number };

export default async function TeamPage() {
  const { supabase } = await requireMember('/dashboard/team');
  const { data } = await supabase.rpc('my_team');
  const rows = (data ?? []) as Row[];
  const byLevel = [1, 2, 3, 4, 5, 6, 7].map((lv) => rows.filter((r) => r.level === lv));

  return (
    <div className="stack-sm" style={{ gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 32 }}>My team</h1>
        <p className="small">Everyone who joined through your link (level 1), their links (level 2), and so on to level 7. You only see names, never emails or wallets.</p>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
        {byLevel.map((list, i) => (
          <div key={i} className="card" style={{ padding: 16, gap: 4 }}>
            <span className="small">Level {i + 1}</span><b className="stat">{list.length}</b>
          </div>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="card"><b>No team members yet</b><span className="small">Share your referral link from the dashboard. New members appear here as soon as they sign up.</span></div>
      ) : (
        <div className="scroll">
          <table className="stack">
            <thead><tr><th scope="col">Level</th><th scope="col">Name</th><th scope="col">Joined</th><th scope="col">Package</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td data-l="Level">{r.level}</td>
                  <td data-l="Name">{r.full_name || 'Member'}</td>
                  <td data-l="Joined">{new Date(r.joined_at).toLocaleDateString('en-GB')}</td>
                  <td data-l="Package">{TIERS[r.tier] ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
