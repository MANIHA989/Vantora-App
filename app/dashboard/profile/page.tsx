import { Notice } from '@/components/AuthShell';
import SubmitButton from '@/components/SubmitButton';
import { requireMember } from '@/lib/auth';
import { updateProfile } from './actions';

export const metadata = { title: 'Profile – Vantora' };

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const { error, saved } = await searchParams;
  const { profile } = await requireMember('/dashboard/profile');

  return (
    <div className="stack-sm" style={{ gap: 22, maxWidth: 620 }}>
      <h1 style={{ fontSize: 32 }}>Profile</h1>
      <form className="form" action={updateProfile}>
        {error && <Notice kind="error">{error}</Notice>}
        {saved === '1' && <Notice kind="ok">Saved.</Notice>}
        {saved === 'wallet' && <Notice kind="ok">Saved. For your security, withdrawals to a new wallet open 48 hours after a change.</Notice>}
        <div className="field">
          <label htmlFor="full_name">Full name</label>
          <input id="full_name" name="full_name" defaultValue={profile.full_name} required maxLength={120} />
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" value={profile.email} readOnly style={{ background: 'rgba(255,255,255,.06)' }} />
        </div>
        <div className="field">
          <label htmlFor="trc20_wallet">USDT wallet address (TRC-20)</label>
          <input id="trc20_wallet" name="trc20_wallet" defaultValue={profile.trc20_wallet ?? ''} placeholder="T…" autoComplete="off" spellCheck={false} />
          <span className="small">Commissions are paid here. Check it carefully: payments to a wrong address can't be recovered.</span>
        </div>
        <SubmitButton className="btn btn-navy" style={{ alignSelf: 'flex-start' }} pendingLabel="Saving…">Save changes</SubmitButton>
      </form>
      <div className="card">
        <b>Referral code</b>
        <span className="small"><b>{profile.referral_code}</b>. Your sponsor is fixed at sign-up and can't be changed.</span>
        <a className="small" href="/forgot-password">Change password</a>
      </div>
    </div>
  );
}
