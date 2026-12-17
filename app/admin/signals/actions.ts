'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function postSignal(formData: FormData) {
  const { profile } = await requireAdmin('/admin/signals');
  const admin = createAdminClient();

  const pair = String(formData.get('pair') || '').trim().toUpperCase();
  const direction = String(formData.get('direction') || '');
  const entry = String(formData.get('entry') || '').trim();
  const stopLoss = String(formData.get('stop_loss') || '').trim();
  const target = String(formData.get('target') || '').trim();
  const notes = String(formData.get('notes') || '').trim();

  if (!pair || !entry || !stopLoss || !target || !['long', 'short'].includes(direction)) {
    return { ok: false, error: 'Fill in pair, direction, entry, stop-loss and target.' };
  }

  const { error } = await admin.from('signals').insert({
    pair, direction, entry, stop_loss: stopLoss, target, notes, posted_by: profile.id,
  });
  if (error) return { ok: false, error: 'Could not post the signal.' };

  revalidatePath('/admin/signals');
  return { ok: true };
}

export async function updateSignalStatus(id: number, status: string) {
  await requireAdmin('/admin/signals');
  const admin = createAdminClient();
  const { error } = await admin.from('signals').update({ status }).eq('id', id);
  if (error) return { ok: false, error: 'Could not update status. Please try again.' };

  revalidatePath('/admin/signals');
  return { ok: true };
}
