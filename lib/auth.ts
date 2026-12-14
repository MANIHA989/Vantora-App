import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

export type Profile = {
  id: string;
  full_name: string;
  email: string;
  referral_code: string;
  sponsor_id: string | null;
  trc20_wallet: string | null;
  wallet_updated_at: string | null;
  role: 'member' | 'admin';
  created_at: string;
};

// Use at the top of any member page: returns the logged-in member or sends them to /login
export async function requireMember(nextPath = '/dashboard') {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(nextPath)}`);

  const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).single<Profile>();
  if (!profile) redirect('/login?error=' + encodeURIComponent('Your profile could not be loaded. Please contact support.'));

  // F-8 (audit finding): commission release used to run here, on every
  // page load, with a silently-swallowed error. It now runs on a schedule
  // instead - see app/api/cron/release-commissions/route.ts - so a matured
  // commission may take up to that schedule's interval to appear, rather
  // than appearing on the member's very next click. Not reverted without
  // deliberately reintroducing the reliability/visibility problem this was
  // meant to fix.

  return { supabase, user, profile };
}

// Use at the top of any admin page: returns the logged-in admin, or sends a
// non-admin member back to their dashboard (never reveals the page exists).
export async function requireAdmin(nextPath = '/admin') {
  const result = await requireMember(nextPath);
  if (result.profile.role !== 'admin') redirect('/dashboard');
  return result;
}

export function usd(cents: number | null | undefined) {
  return `$${((cents ?? 0) / 100).toFixed(2)}`;
}
