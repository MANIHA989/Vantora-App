'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function approveWithdrawal(id: string) {
  const { profile } = await requireAdmin('/admin/withdrawals');
  const admin = createAdminClient();
  await admin.from('withdrawals').update({ status: 'approved', processed_by: profile.id }).eq('id', id).eq('status', 'requested');
  revalidatePath('/admin/withdrawals');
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
export async function rejectWithdrawal(id: string, reason: string) {
  const { profile } = await requireAdmin('/admin/withdrawals');
  const admin = createAdminClient();

  const { data: w } = await admin
    .from('withdrawals')
    .select('id, member_id, amount_cents, status')
    .eq('id', id)
    .maybeSingle();
  if (!w) return { ok: false, error: 'Request not found.' };
  if (w.status === 'rejected' || w.status === 'sent') return { ok: false, error: 'This request has already been finalized.' };

  await admin.from('ledger').insert({
    member_id: w.member_id,
    type: 'reversal',
    amount_cents: w.amount_cents,
    ref_id: w.id,
    note: 'Withdrawal rejected: refunded',
    created_by: profile.id,
  });
  await admin.from('withdrawals').update({ status: 'rejected', reason: reason || 'Not specified', processed_by: profile.id }).eq('id', id);

  revalidatePath('/admin/withdrawals');
  return { ok: true };
}
