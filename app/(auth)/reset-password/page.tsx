import AuthShell, { Notice } from '@/components/AuthShell';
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
        <button className="btn btn-navy" type="submit" style={{ alignSelf: 'flex-start' }}>Save password</button>
      </form>
    </AuthShell>
  );
}
