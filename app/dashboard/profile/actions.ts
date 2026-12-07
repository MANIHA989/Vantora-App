'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMember } from '@/lib/auth';

// TRON addresses: start with T, 34 characters, base58 (no 0, O, I, l)
const TRC20 = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

export async function updateProfile(formData: FormData) {
  const { supabase, profile } = await requireMember('/dashboard/profile');
  const fullName = String(formData.get('full_name') || '').trim().slice(0, 120);
  const wallet = String(formData.get('trc20_wallet') || '').trim();

  if (!fullName) redirect('/dashboard/profile?error=' + encodeURIComponent('Name cannot be empty.'));
  if (wallet && !TRC20.test(wallet)) {
    redirect('/dashboard/profile?error=' + encodeURIComponent('That is not a valid TRC-20 (TRON) address. It starts with T and has 34 characters.'));
  }

  const { error } = await supabase
    .from('profiles')
    .update({ full_name: fullName, trc20_wallet: wallet || null })
    .eq('id', profile.id);
  if (error) redirect('/dashboard/profile?error=' + encodeURIComponent('Could not save. Please try again.'));

  revalidatePath('/dashboard', 'layout');
  const walletChanged = (wallet || null) !== profile.trc20_wallet;
  redirect('/dashboard/profile?saved=' + (walletChanged ? 'wallet' : '1'));
}
