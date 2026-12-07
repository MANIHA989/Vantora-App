import AuthShell, { Notice } from '@/components/AuthShell';
import SubmitButton from '@/components/SubmitButton';
import { login } from '../actions';

export const metadata = { title: 'Log in – Vantora' };

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ error?: string; next?: string; msg?: string }>;
}) {
  const { error, next, msg } = await searchParams;
  return (
    <AuthShell eyebrow="Members" title="Log in" lead="Access your lessons, referral link and earnings.">
      <form className="form" action={login}>
        {error && <Notice kind="error">{error}</Notice>}
        {msg === 'confirmed' && <Notice kind="ok">Your email is confirmed. Log in to continue.</Notice>}
        <input type="hidden" name="next" value={next || '/dashboard'} />
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <SubmitButton className="btn btn-navy" style={{ alignSelf: 'flex-start' }} pendingLabel="Logging in…">Log in</SubmitButton>
        <a className="small" href="/forgot-password">Forgot password?</a>
        <p className="small">New here? <a href="/signup">Create an account</a></p>
      </form>
    </AuthShell>
  );
}
