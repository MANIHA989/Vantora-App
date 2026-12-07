import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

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

  // Lazily flips any commissions whose refund-window hold has matured into
  // spendable balance. Cheap no-op when nothing has matured yet; there's no
  // real cron on a laptop-hosted site, so this piggybacks on page loads.
  try {
    await createAdminClient().rpc('release_available_commissions');
  } catch {
    // Non-fatal - balance will just catch up on the next page load.
  }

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
