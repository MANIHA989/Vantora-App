'use server';

import { revalidatePath } from 'next/cache';
import { requireMember } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function requestWithdrawal() {
  const { profile } = await requireMember('/dashboard/withdrawals');
  const admin = createAdminClient();

  if (!profile.trc20_wallet) {
    return { ok: false, error: 'Add a TRC-20 wallet address on your Profile page first.' };
  }

  // A wallet that just changed is held for a window (wallet_hold_hours) so a
  // compromised account can't redirect a payout to an attacker's address.
  const { data: settingsRows } = await admin
    .from('settings')
    .select('key, value')
    .in('key', ['min_withdrawal_cents', 'wallet_hold_hours']);
  const settings = Object.fromEntries((settingsRows ?? []).map((r) => [r.key, r.value]));
  const minCents = Number(settings.min_withdrawal_cents ?? 5000);
  const holdHours = Number(settings.wallet_hold_hours ?? 48);

  if (profile.wallet_updated_at) {
    const unlocksAt = new Date(profile.wallet_updated_at).getTime() + holdHours * 3600 * 1000;
    if (Date.now() < unlocksAt) {
      const hrs = Math.ceil((unlocksAt - Date.now()) / 3600000);
      return { ok: false, error: `Your wallet address was changed recently. For security, withdrawals are held for ${holdHours} hours after a wallet change - about ${hrs}h left.` };
    }
  }

  // Admin client bypasses RLS, so this sums the member's full ledger directly.
  const { data: rows } = await admin.from('ledger').select('amount_cents').eq('member_id', profile.id);
  const availableCents = (rows ?? []).reduce((sum, r) => sum + r.amount_cents, 0);

  if (availableCents < minCents) {
    return { ok: false, error: `Minimum withdrawal is ${(minCents / 100).toFixed(2)} USDT. Your available balance is ${(availableCents / 100).toFixed(2)} USDT.` };
  }

  const { data: pending } = await admin
    .from('withdrawals')
    .select('id')
    .eq('member_id', profile.id)
    .eq('status', 'requested')
    .maybeSingle();
  if (pending) {
    return { ok: false, error: 'You already have a withdrawal request pending review.' };
  }

  // Reserve the full available balance: insert a negative ledger entry now
  // (so the balance can't be withdrawn twice) and create the request.
  const { data: ledgerRow, error: ledgerError } = await admin
    .from('ledger')
    .insert({ member_id: profile.id, type: 'withdrawal', amount_cents: -availableCents, note: 'Withdrawal requested' })
    .select('id')
    .single();
  if (ledgerError || !ledgerRow) return { ok: false, error: 'Could not reserve your balance. Please try again.' };

  const { error: wError } = await admin.from('withdrawals').insert({
    member_id: profile.id,
    amount_cents: availableCents,
    wallet: profile.trc20_wallet,
    status: 'requested',
    ledger_id: ledgerRow.id,
  });
  if (wError) {
    // Roll back the reservation if the withdrawal row failed to insert.
    await admin.from('ledger').delete().eq('id', ledgerRow.id);
    return { ok: false, error: 'Could not submit your request. Please try again.' };
  }

  revalidatePath('/dashboard/withdrawals');
  revalidatePath('/dashboard');
  return { ok: true };
}
