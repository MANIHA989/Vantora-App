import { cookies } from 'next/headers';
import AuthShell, { Notice } from '@/components/AuthShell';
import SubmitButton from '@/components/SubmitButton';
import { signup } from '../actions';

export const metadata = { title: 'Sign up – Vantora' };

export default async function SignupPage({ searchParams }: {
  searchParams: Promise<{ error?: string; sent?: string; name?: string; email?: string; ref?: string; next?: string; package?: string }>;
}) {
  const sp = await searchParams;
  // Referral code: from the form on a retry, else from the ?ref= cookie set by proxy.ts
  const refCode = sp.ref ?? (await cookies()).get('ref')?.value ?? '';
  const next = sp.next && sp.next.startsWith('/') && !sp.next.startsWith('//') ? sp.next : '/dashboard';

  if (sp.sent) {
    return (
      <AuthShell eyebrow="Almost done" title="Check your email" lead="We sent you a link to confirm your account.">
        <div className="form">
          <Notice kind="ok">
            A confirmation link was sent to <b>{sp.sent}</b>. Click it to activate your account, then you will be logged in.
          </Notice>
          <p className="small">No email after a few minutes? Check your spam folder, or <a href="/signup">try again</a>.</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow="Join" title="Create your account" lead={sp.package ? `Sign up to finish buying the ${sp.package} package.` : 'Sign up, then choose a package and pay once with USDT.'}>
      <form className="form" action={signup}>
        {sp.error && <Notice kind="error">{sp.error}</Notice>}
        <input type="hidden" name="next" value={next} />
        <div className="field">
          <label htmlFor="full_name">Full name</label>
          <input id="full_name" name="full_name" autoComplete="name" defaultValue={sp.name} required maxLength={120} />
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" defaultValue={sp.email} required />
        </div>
        <div className="field">
          <label htmlFor="password">Password (at least 8 characters)</label>
          <input id="password" name="password" type="password" autoComplete="new-password" minLength={8} required />
        </div>
        <div className="field">
          <label htmlFor="referral_code">Referral code (optional)</label>
          <input id="referral_code" name="referral_code" autoComplete="off" defaultValue={refCode} maxLength={12} style={{ textTransform: 'uppercase' }} />
          <span className="small">If someone shared a link with you, their code is already filled in. It can't be changed later.</span>
        </div>
        <label className="opt" style={{ fontWeight: 400 }}>
          <input name="agree" type="checkbox" required /> I am 18 or older and agree to the <a href="/legal#terms">terms</a> and <a href="/legal#risk">risk warning</a>.
        </label>
        <SubmitButton className="btn btn-gold" style={{ alignSelf: 'flex-start' }} pendingLabel="Creating account…">Create account</SubmitButton>
        <p className="small">Already a member? <a href="/login">Log in</a></p>
      </form>
    </AuthShell>
  );
}
