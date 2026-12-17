'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function approveWithdrawal(id: string) {
  const { profile } = await requireAdmin('/admin/withdrawals');
  const admin = createAdminClient();
  const { error } = await admin
    .from('withdrawals')
    .update({ status: 'approved', processed_by: profile.id })
    .eq('id', id)
    .eq('status', 'requested');
  if (error) return { ok: false, error: 'Could not approve. Please try again.' };

  revalidatePath('/admin/withdrawals');
  return { ok: true };
}

// Marks a withdrawal as actually sent (after you've manually sent the USDT
// from the client's wallet). Records the on-chain transaction hash.
export async function markWithdrawalSent(id: string, txHash: string) {
  const { profile } = await requireAdmin('/admin/withdrawals');
  const admin = createAdminClient();
  const clean = txHash.trim();
  if (!clean) return { ok: false, error: 'Enter the transaction hash.' };

  const { error } = await admin
    .from('withdrawals')
    .update({ status: 'sent', tx_hash: clean, processed_by: profile.id })
    .eq('id', id)
    .in('status', ['requested', 'approved']);
  if (error) return { ok: false, error: 'Could not update. Please try again.' };

  revalidatePath('/admin/withdrawals');
  return { ok: true };
}

// Rejects a request and refunds the reserved balance back to the member's
// ledger (the amount was subtracted when the request was made).
//
// The claim (status flip) is the atomic gate: the UPDATE only affects a row
// if the withdrawal is still in a rejectable state, and Postgres row-level
// locking means only one of two concurrent reject calls (double-click, a
// retried request, two admin tabs) can win it. The refund is only inserted
// after a successful, exclusive claim, so it can never be duplicated by a
// race between the status check and the write the way a separate
// select-then-act sequence could.
export async function rejectWithdrawal(id: string, reason: string) {
  const { profile } = await requireAdmin('/admin/withdrawals');
  const admin = createAdminClient();

  const { data: claimed, error: claimError } = await admin
    .from('withdrawals')
    .update({ status: 'rejected', reason: reason || 'Not specified', processed_by: profile.id })
    .eq('id', id)
    .not('status', 'in', '("rejected","sent")')
    .select('id, member_id, amount_cents')
    .maybeSingle();

  if (claimError) return { ok: false, error: 'Could not update. Please try again.' };
  if (!claimed) return { ok: false, error: 'This request has already been finalized.' };

  await admin.from('ledger').insert({
    member_id: claimed.member_id,
    type: 'reversal',
    amount_cents: claimed.amount_cents,
    ref_id: claimed.id,
    note: 'Withdrawal rejected: refunded',
    created_by: profile.id,
  });

  revalidatePath('/admin/withdrawals');
  return { ok: true };
}
