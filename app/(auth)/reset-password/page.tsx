import AuthShell, { Notice } from '@/components/AuthShell';
import SubmitButton from '@/components/SubmitButton';
import { resetPassword } from '../actions';

export const metadata = { title: 'New password – Vantora' };

// Reached from the reset email (via /auth/confirm, which logs the member in)
export default async function ResetPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <AuthShell eyebrow="Account" title="Choose a new password" lead="Use at least 8 characters.">
      <form className="form" action={resetPassword}>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="field">
          <label htmlFor="password">New password</label>
          <input id="password" name="password" type="password" autoComplete="new-password" minLength={8} required />
        </div>
        <SubmitButton className="btn btn-navy" style={{ alignSelf: 'flex-start' }} pendingLabel="Saving…">Save password</SubmitButton>
      </form>
    </AuthShell>
  );
}
