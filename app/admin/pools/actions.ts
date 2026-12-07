'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function createPoolPeriod(formData: FormData) {
  await requireAdmin('/admin/pools');
  const admin = createAdminClient();

  const periodStart = String(formData.get('period_start') || '');
  const periodEnd = String(formData.get('period_end') || '');
  const netProfitUsd = Number(formData.get('net_profit_usd') || 0);

  if (!periodStart || !periodEnd || !(netProfitUsd >= 0)) {
    return { ok: false, error: 'Fill in both dates and a net profit amount.' };
  }

  const { error } = await admin.from('pool_periods').insert({
    period_start: periodStart,
    period_end: periodEnd,
    net_profit_cents: Math.round(netProfitUsd * 100),
  });
  if (error) return { ok: false, error: /unique/i.test(error.message) ? 'A period with these exact dates already exists.' : 'Could not create the period.' };

  revalidatePath('/admin/pools');
  return { ok: true };
}

export async function runPoolPeriod(periodId: number) {
  await requireAdmin('/admin/pools');
  const admin = createAdminClient();
  const { data, error } = await admin.rpc('run_pool_period', { p_period_id: periodId });
  if (error) return { ok: false, error: error.message };
  revalidatePath('/admin/pools');
  return { ok: true, payouts: data as number };
}

export async function runRankEvaluation(period: string) {
  await requireAdmin('/admin/pools');
  const admin = createAdminClient();
  const { data, error } = await admin.rpc('evaluate_ranks', { p_period: period });
  if (error) return { ok: false, error: error.message };
  revalidatePath('/admin/pools');
  return { ok: true, awarded: data as number };
}
