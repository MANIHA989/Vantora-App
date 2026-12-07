// Password-reset email links land here, then go to the "choose a new password" page.
// Works with both link styles: ?token_hash=...&type=recovery (any browser)
// and ?code=... (only the browser that asked for the reset).
import type { EmailOtpType } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const tokenHash = url.searchParams.get('token_hash');
  const type = (url.searchParams.get('type') || 'recovery') as EmailOtpType;

  const supabase = await createClient();
  let ok = false;
  if (tokenHash) ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  else if (code) ok = !(await supabase.auth.exchangeCodeForSession(code)).error;

  if (ok) return NextResponse.redirect(new URL('/reset-password', url.origin));
  const dest = new URL('/forgot-password', url.origin);
  dest.searchParams.set('error', 'That reset link is invalid or has expired, or was opened in a different browser. Request a new one below.');
  return NextResponse.redirect(dest);
}
