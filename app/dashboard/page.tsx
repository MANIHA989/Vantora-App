import CopyButton from '@/components/CopyButton';
import { requireMember, usd } from '@/lib/auth';

export const metadata = { title: 'Dashboard – Vantora' };
const TIERS = ['No package yet', 'Beginner', 'Intermediate', 'Advanced'];

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const { supabase, profile } = await requireMember();

  const [{ data: bal }, { data: team }, { data: ent }, { data: rankRows }] = await Promise.all([
    supabase.rpc('my_balance').single<{ available_cents: number; pending_cents: number }>(),
    supabase.rpc('my_team'),
    supabase.from('entitlements').select('tier').eq('member_id', profile.id).maybeSingle<{ tier: number }>(),
    supabase.rpc('my_rank'),
  ]);
  const rank = Array.isArray(rankRows) && rankRows.length > 0 ? (rankRows[0] as { name: string }) : null;

  const site = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
  const link = `${site}/?ref=${profile.referral_code}`;
  const teamSize = Array.isArray(team) ? team.length : 0;
  const tier = ent?.tier ?? 0;
  const first = (profile.full_name || '').split(' ')[0] || 'there';

  return (
    <div className="stack-sm" style={{ gap: 22 }}>
      {msg === 'password' && <div className="status show" role="status">Your new password is saved.</div>}
      <div>
        <h1 style={{ fontSize: 32 }}>Welcome, {first}</h1>
        <p className="small">Member since {new Date(profile.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div className="card"><span className="small">Package</span><b className="stat">{TIERS[tier]}</b>{tier < 3 && <a className="small" href="/courses">{tier === 0 ? 'Choose a package' : 'Upgrade'}</a>}</div>
        <div className="card"><span className="small">Team members</span><b className="stat">{teamSize}</b><span className="small">across 7 levels</span></div>
        <div className="card navy" style={{ background: 'rgba(255,255,255,.07)', borderColor: 'rgba(242,183,5,.4)' }}><span className="small">Available balance</span><b className="stat flash-in">{usd(bal?.available_cents)} <small style={{ color: '#F2C94C', fontSize: 15 }}>USDT</small></b><span className="small">Pending: {usd(bal?.pending_cents)}</span></div>
        <div className="card"><span className="small">Current rank</span><b className="stat">{rank?.name ?? 'Unranked'}</b><span className="small">Based on monthly team sales</span></div>
      </div>

      <div className="card" style={{ gap: 12 }}>
        <label htmlFor="reflink" style={{ fontWeight: 700 }}>Your referral link</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <input id="reflink" readOnly value={link} style={{ flex: '1 1 300px', background: 'rgba(255,255,255,.06)' }} />
          <CopyButton text={link} />
        </div>
        <span className="small">Your code: <b>{profile.referral_code}</b>. People who sign up through this link join your team.</span>
      </div>

      <p className="small">Earnings are not guaranteed and depend on course sales. Trading education only, not financial advice.</p>
    </div>
  );
}
