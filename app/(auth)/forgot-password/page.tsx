import AuthShell, { Notice } from '@/components/AuthShell';
import SubmitButton from '@/components/SubmitButton';
import { forgotPassword } from '../actions';

export const metadata = { title: 'Forgot password – Vantora' };

export default async function ForgotPage({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string }> }) {
  const { error, sent } = await searchParams;
  return (
    <AuthShell eyebrow="Account" title="Reset your password" lead="Enter your email and we'll send you a reset link.">
      <form className="form" action={forgotPassword}>
        {error && <Notice kind="error">{error}</Notice>}
        {sent && <Notice kind="ok">If an account exists for that email, a reset link is on its way.</Notice>}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <SubmitButton className="btn btn-navy" style={{ alignSelf: 'flex-start' }} pendingLabel="Sending…">Send reset link</SubmitButton>
        <a className="small" href="/login">Back to log in</a>
      </form>
    </AuthShell>
  );
}
