'use server';

// Server actions for the Admin Trading Panel.
//
// SECURITY: every trading read/write in this file goes through the
// session-bound Supabase client returned by requireAdmin() (same one
// lib/supabase/server.ts creates from the admin's own cookies), never
// createAdminClient() (service-role). This matches how the migration's
// grants actually work (REVISION 5): EXECUTE on all nine trading RPCs,
// and SELECT on all five trading_* tables, was intentionally revoked
// from service_role and granted to `authenticated` only - a service-
// role call would be rejected at the grant layer (42501) regardless of
// what the caller's own admin check would have allowed. Using the
// session client here isn't just a style choice, it's required for any
// of this to work at all, and it also means RLS (is_admin()) is a real,
// second layer under the RPCs' own require_trading_admin() check.
//
// The only reads in this file that go through the admin (service-role)
// client are profile lookups - profiles is not one of the five trading
// tables and not one of the nine RPCs, and resolving a member's email
// or referral code to their id is the same incidental lookup the rest
// of the admin area already does with the admin client (see
// app/admin/members/page.tsx).
//
// No accounting logic lives here. Every number (pro-rata split, cap
// clamping, rounding) is computed inside the nine RPCs themselves; this
// file only validates input shape, calls the RPC, and reports back
// whatever error or result Postgres returns.

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

type ActionResult<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

function friendlyRpcError(message: string): string {
  // Postgres RAISE EXCEPTION messages from the RPCs are already written
  // for a human (see the migration), so they're safe to show directly -
  // this just catches the handful of lower-level cases that aren't.
  if (/JWT|auth\.uid|request\.jwt/i.test(message)) return 'Your session could not be verified. Please refresh and sign in again.';
  if (/42501|permission denied/i.test(message)) return 'You are not authorized for this action.';
  return message;
}

async function resolveMemberId(identifier: string): Promise<{ id: string; label: string } | null> {
  const admin = createAdminClient();
  // Strip characters that have special meaning in a PostgREST .or() filter
  // string (commas separate conditions, parens group them) so a stray
  // character in admin input can't be read as filter syntax.
  const value = identifier.trim().replace(/[,()]/g, '');
  if (!value) return null;
  const { data } = await admin
    .from('profiles')
    .select('id, full_name, email, referral_code')
    .or(`email.ilike.${value},referral_code.ilike.${value}`)
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  return { id: data.id, label: data.full_name || data.email };
}

// ---------------------------------------------------------------------
// Allocations
// ---------------------------------------------------------------------

export async function createAllocation(formData: FormData): Promise<ActionResult<{ id: string }>> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');

  const memberIdentifier = String(formData.get('member') || '').trim();
  const principalUsdRaw = String(formData.get('principal_usd') || '').trim();
  const note = String(formData.get('note') || '').trim() || null;
  const effectiveFrom = String(formData.get('effective_from') || '').trim();

  if (!memberIdentifier) return { ok: false, error: 'Enter the member’s email or referral code.' };

  const principalUsd = Number(principalUsdRaw);
  if (!principalUsdRaw || !Number.isFinite(principalUsd) || principalUsd <= 0) {
    return { ok: false, error: 'Enter a principal amount greater than zero.' };
  }
  const principalCents = Math.round(principalUsd * 100);
  if (principalCents <= 0) return { ok: false, error: 'Enter a principal amount greater than zero.' };

  const member = await resolveMemberId(memberIdentifier);
  if (!member) return { ok: false, error: 'No member found with that email or referral code.' };

  const effectiveFromIso = effectiveFrom ? new Date(effectiveFrom).toISOString() : undefined;
  if (effectiveFrom && Number.isNaN(new Date(effectiveFrom).getTime())) {
    return { ok: false, error: 'Effective-from date is not valid.' };
  }

  const { data, error } = await supabase.rpc('create_trading_allocation', {
    p_member_id: member.id,
    p_principal_cents: principalCents,
    p_note: note,
    ...(effectiveFromIso ? { p_effective_from: effectiveFromIso } : {}),
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/trading/allocations');
  revalidatePath('/admin/trading');
  return { ok: true, data: { id: data as string } };
}

// ---------------------------------------------------------------------
// Trades
// ---------------------------------------------------------------------

export async function recordTrade(formData: FormData): Promise<ActionResult<{ id: string }>> {
  const { supabase } = await requireAdmin('/admin/trading/trades');

  const symbol = String(formData.get('symbol') || '').trim().toUpperCase();
  const side = String(formData.get('side') || '');
  const openedAt = String(formData.get('opened_at') || '').trim();
  const closedAt = String(formData.get('closed_at') || '').trim();
  const pnlUsdRaw = String(formData.get('realized_pnl_usd') || '').trim();
  const notes = String(formData.get('notes') || '').trim() || null;

  if (!symbol) return { ok: false, error: 'Enter a symbol (e.g. BTC/USDT).' };
  if (side !== 'long' && side !== 'short') return { ok: false, error: 'Choose a side (long or short).' };
  if (!openedAt || Number.isNaN(new Date(openedAt).getTime())) return { ok: false, error: 'Enter a valid opened-at time.' };
  if (closedAt && Number.isNaN(new Date(closedAt).getTime())) return { ok: false, error: 'Closed-at time is not valid.' };

  const pnlUsd = Number(pnlUsdRaw);
  if (pnlUsdRaw === '' || !Number.isFinite(pnlUsd)) return { ok: false, error: 'Enter the realized P&L (negative for a loss).' };
  const pnlCents = Math.round(pnlUsd * 100);

  const { data, error } = await supabase.rpc('record_trading_trade', {
    p_symbol: symbol,
    p_side: side,
    p_opened_at: new Date(openedAt).toISOString(),
    p_closed_at: closedAt ? new Date(closedAt).toISOString() : null,
    p_realized_pnl_cents: pnlCents,
    p_notes: notes,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/trading/trades');
  revalidatePath('/admin/trading');
  return { ok: true, data: { id: data as string } };
}

export async function submitTradeEvidence(tradeId: string, source: string, reference: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/trades');

  if (!tradeId) return { ok: false, error: 'Missing trade.' };
  if (!['manual', 'exchange_api', 'csv_import'].includes(source)) return { ok: false, error: 'Choose a valid evidence source.' };
  const ref = reference.trim();
  if (!ref) return { ok: false, error: 'Enter a reference (an exchange trade ID or statement line).' };

  const { error } = await supabase.rpc('submit_trade_evidence', {
    p_trade_id: tradeId,
    p_source: source,
    p_reference: ref,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/trading/trades');
  return { ok: true };
}

export async function verifyTrade(tradeId: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/trades');
  if (!tradeId) return { ok: false, error: 'Missing trade.' };

  const { error } = await supabase.rpc('verify_trading_trade', { p_trade_id: tradeId });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/trading/trades');
  revalidatePath('/admin/trading');
  return { ok: true };
}

export async function rejectTrade(tradeId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/trades');
  if (!tradeId) return { ok: false, error: 'Missing trade.' };
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required to reject a trade.' };

  const { error } = await supabase.rpc('reject_trading_trade', { p_trade_id: tradeId, p_reason: clean });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/trading/trades');
  revalidatePath('/admin/trading');
  return { ok: true };
}

// ---------------------------------------------------------------------
// P&L periods
// ---------------------------------------------------------------------

export async function openPeriod(formData: FormData): Promise<ActionResult<{ id: string }>> {
  const { supabase } = await requireAdmin('/admin/trading/pnl');

  const periodStart = String(formData.get('period_start') || '').trim();
  const periodEnd = String(formData.get('period_end') || '').trim();

  if (!periodStart || !periodEnd) return { ok: false, error: 'Enter both a start and end date/time.' };
  const start = new Date(periodStart);
  const end = new Date(periodEnd);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return { ok: false, error: 'Dates are not valid.' };
  if (end <= start) return { ok: false, error: 'The end must be after the start.' };

  const { data, error } = await supabase.rpc('open_trading_pnl_period', {
    p_period_start: start.toISOString(),
    p_period_end: end.toISOString(),
  });
  if (error) {
    const msg = /exclusion_violation|overlap/i.test(error.message)
      ? 'This range overlaps an existing draft or posted period.'
      : friendlyRpcError(error.message);
    return { ok: false, error: msg };
  }

  revalidatePath('/admin/trading/pnl');
  revalidatePath('/admin/trading');
  return { ok: true, data: { id: data as string } };
}

export async function postPeriod(periodId: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/pnl');
  if (!periodId) return { ok: false, error: 'Missing period.' };

  const { error } = await supabase.rpc('post_trading_pnl_period', { p_period_id: periodId });
  if (error) {
    const msg = /no eligible allocations/i.test(error.message)
      ? 'This period has no eligible allocations in its window - nothing was posted.'
      : friendlyRpcError(error.message);
    return { ok: false, error: msg };
  }

  revalidatePath('/admin/trading/pnl');
  revalidatePath('/admin/trading/allocations');
  revalidatePath('/admin/trading');
  return { ok: true };
}

export async function reversePeriod(periodId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/pnl');
  if (!periodId) return { ok: false, error: 'Missing period.' };
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required to reverse a posted period.' };

  const { error } = await supabase.rpc('reverse_trading_pnl_period', { p_period_id: periodId, p_reason: clean });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };

  revalidatePath('/admin/trading/pnl');
  revalidatePath('/admin/trading/allocations');
  revalidatePath('/admin/trading');
  return { ok: true };
}

// ---------------------------------------------------------------------
// Preview helper for P&L Management - a read-only estimate of a draft
// period's pro-rata split, computed from the same tables the real RPC
// reads, so the admin can sanity-check before posting. This duplicates
// no accounting rule the RPC doesn't already enforce: it is a display
// estimate only, clearly labeled as such in the UI, and the real
// numbers always come from post_trading_pnl_period() itself.
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// Principal-return lifecycle (migration 11) - pause/resume, settlement
// readiness, approval/payment/correction, and normal/force closure.
//
// Every one of these calls an RPC that itself enforces
// require_trading_admin() in the database (see migration 11) - the
// requireAdmin() check here is a UX convenience (keeps a non-admin from
// ever reaching this code path at all), never the actual security
// boundary. If the RPC's own check were ever bypassed, the database
// grant layer (EXECUTE revoked from anon/service_role, granted to
// authenticated only) is still a second, independent layer under that.
//
// As with the original nine RPCs, no accounting arithmetic is
// duplicated here - amounts are passed straight through in cents, and
// every number shown to the admin on the resulting page comes back
// from a fresh read of the database afterward (via revalidatePath),
// never from client-side computation.
// ---------------------------------------------------------------------

export async function pauseAllocation(allocationId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!allocationId) return { ok: false, error: 'Missing allocation.' };

  const { data, error } = await supabase.rpc('pause_trading_allocation', {
    p_allocation_id: allocationId,
    p_reason: reason.trim() || null,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) return { ok: false, error: data.error ?? 'Could not pause this allocation.' };

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  revalidatePath('/admin/trading/allocations');
  return { ok: true };
}

export async function resumeAllocation(allocationId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!allocationId) return { ok: false, error: 'Missing allocation.' };

  const { data, error } = await supabase.rpc('resume_trading_allocation', {
    p_allocation_id: allocationId,
    p_reason: reason.trim() || null,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) return { ok: false, error: data.error ?? 'Could not resume this allocation.' };

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  revalidatePath('/admin/trading/allocations');
  return { ok: true };
}

export async function getSettlementReadiness(allocationId: string): Promise<ActionResult<any>> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!allocationId) return { ok: false, error: 'Missing allocation.' };

  const { data, error } = await supabase.rpc('trading_allocation_settlement_readiness', {
    p_allocation_id: allocationId,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  return { ok: true, data };
}

export async function approvePrincipalReturn(
  allocationId: string,
  amountUsd: string,
  reason: string,
  idempotencyKey?: string,
): Promise<ActionResult<{ id: string }>> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!allocationId) return { ok: false, error: 'Missing allocation.' };

  const amount = Number(amountUsd);
  if (!amountUsd || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Enter an amount greater than zero.' };
  }
  const amountCents = Math.round(amount * 100);
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required to approve a principal return.' };

  const { data, error } = await supabase.rpc('approve_principal_return', {
    p_allocation_id: allocationId,
    p_amount_cents: amountCents,
    p_reason: clean,
    p_idempotency_key: idempotencyKey || null,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) {
    const msg =
      data.error === 'not_settled' ? 'This allocation is not yet settlement-ready - check the blockers below.'
      : data.error === 'return_already_pending' ? 'A principal-return approval is already pending payment for this allocation.'
      : data.error === 'exceeds_outstanding_principal' ? `That amount exceeds the outstanding principal (${usdFromCents(data.outstanding_principal_cents)}).`
      : (data.error ?? 'Could not approve this principal return.');
    return { ok: false, error: msg };
  }

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  return { ok: true, data: { id: data.return_id ?? data.id } };
}

export async function cancelPrincipalReturn(returnId: string, allocationId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!returnId) return { ok: false, error: 'Missing return.' };
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required to cancel a pending return.' };

  const { data, error } = await supabase.rpc('cancel_principal_return', { p_return_id: returnId, p_reason: clean });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) return { ok: false, error: data.error ?? 'Could not cancel this return.' };

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  return { ok: true };
}

export async function confirmPrincipalReturnPayment(
  returnId: string,
  allocationId: string,
  amountUsd: string,
  currency: string,
  reference: string,
  idempotencyKey?: string,
): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!returnId) return { ok: false, error: 'Missing return.' };

  const amount = Number(amountUsd);
  if (!amountUsd || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Enter a payment amount greater than zero.' };
  }
  const amountCents = Math.round(amount * 100);
  const ref = reference.trim();
  if (!ref) return { ok: false, error: 'Enter the external transfer reference (tx hash or statement line) after verifying the transfer yourself.' };
  const cur = (currency.trim() || 'USDT').toUpperCase();

  const { data, error } = await supabase.rpc('confirm_principal_return_payment', {
    p_return_id: returnId,
    p_amount_cents: amountCents,
    p_currency: cur,
    p_reference: ref,
    p_idempotency_key: idempotencyKey || null,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) {
    const msg =
      data.error === 'exceeds_approved_amount' ? 'That payment would exceed the approved amount for this return.'
      : data.error === 'exceeds_outstanding_principal' ? 'That payment would exceed this allocation’s outstanding principal.'
      // F-14 (audit finding): a cancelled return never reaches this branch -
      // confirm_principal_return_payment() RAISE EXCEPTIONs for that case
      // (migration 20261213_11, line ~38), so it's reported via the `error`
      // branch above (friendlyRpcError), not via `data.error`. That message
      // is already human-readable, so nothing was silently hidden; this was
      // dead code, removed rather than left to imply a path that can't run.
      : (data.error ?? 'Could not confirm this payment.');
    return { ok: false, error: msg };
  }

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  return { ok: true };
}

export async function correctPrincipalReturn(
  paymentId: string,
  allocationId: string,
  correctionUsd: string,
  reason: string,
): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!paymentId) return { ok: false, error: 'Missing payment.' };

  const correction = Number(correctionUsd);
  if (correctionUsd === '' || !Number.isFinite(correction) || correction === 0) {
    return { ok: false, error: 'Enter a non-zero correction amount (positive to add back, negative to reduce).' };
  }
  const correctionCents = Math.round(correction * 100);
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required for any correction.' };

  const { data, error } = await supabase.rpc('correct_confirmed_principal_return', {
    p_payment_id: paymentId,
    p_correction_amount_cents: correctionCents,
    p_reason: clean,
  });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) return { ok: false, error: data.error ?? 'Could not apply this correction.' };

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  return { ok: true };
}

export async function closeAllocation(allocationId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!allocationId) return { ok: false, error: 'Missing allocation.' };
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required to close an allocation.' };

  const { data, error } = await supabase.rpc('close_trading_allocation', { p_allocation_id: allocationId, p_reason: clean });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) {
    const msg =
      data.error === 'open_return_pending' ? 'A principal-return approval is still pending payment - resolve it before closing.'
      : data.error === 'outstanding_principal_liability' ? `This allocation still has ${usdFromCents(data.outstanding_principal_cents)} of unreturned principal - normal closure requires zero outstanding principal. Use force-close only if you intend to record this as an exceptional closure with an outstanding liability.`
      : data.error === 'not_settled' ? 'This allocation is not yet settlement-ready - check the blockers below.'
      : (data.error ?? 'Could not close this allocation.');
    return { ok: false, error: msg };
  }

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  revalidatePath('/admin/trading/allocations');
  return { ok: true };
}

export async function forceCloseAllocation(allocationId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireAdmin('/admin/trading/allocations');
  if (!allocationId) return { ok: false, error: 'Missing allocation.' };
  const clean = reason.trim();
  if (!clean) return { ok: false, error: 'A reason is required for an exceptional force-close.' };

  const { data, error } = await supabase.rpc('force_close_trading_allocation', { p_allocation_id: allocationId, p_reason: clean });
  if (error) return { ok: false, error: friendlyRpcError(error.message) };
  if (data && data.ok === false) return { ok: false, error: data.error ?? 'Could not force-close this allocation.' };

  revalidatePath(`/admin/trading/allocations/${allocationId}`);
  revalidatePath('/admin/trading/allocations');
  return { ok: true };
}

function usdFromCents(cents: number | null | undefined) {
  return `$${((cents ?? 0) / 100).toFixed(2)}`;
}

export async function previewPeriod(periodId: string): Promise<ActionResult<{
  totalPnlCents: number;
  eligibleAllocations: number;
  totalPrincipalCents: number;
  claimableTrades: number;
}>> {
  const { supabase } = await requireAdmin('/admin/trading/pnl');
  if (!periodId) return { ok: false, error: 'Missing period.' };

  const { data: period, error: periodErr } = await supabase
    .from('trading_pnl_periods')
    .select('id, period_start, period_end, status')
    .eq('id', periodId)
    .maybeSingle();
  if (periodErr || !period) return { ok: false, error: 'Period not found.' };
  if (period.status !== 'draft') return { ok: false, error: 'Only a draft period can be previewed.' };

  const { data: eligible, error: eligErr } = await supabase
    .from('trading_allocations')
    .select('principal_cents')
    .in('status', ['active', 'capped'])
    .lte('effective_from', period.period_start)
    .or(`closed_at.is.null,closed_at.gte.${period.period_end}`);
  if (eligErr) return { ok: false, error: 'Could not load eligible allocations.' };

  const { data: trades, error: tradesErr } = await supabase
    .from('trading_trades')
    .select('realized_pnl_cents')
    .eq('status', 'verified')
    .is('counted_in_period_id', null)
    .gte('closed_at', period.period_start)
    .lt('closed_at', period.period_end);
  if (tradesErr) return { ok: false, error: 'Could not load claimable trades.' };

  const totalPrincipalCents = (eligible ?? []).reduce((s, a) => s + a.principal_cents, 0);
  const totalPnlCents = (trades ?? []).reduce((s, t) => s + t.realized_pnl_cents, 0);

  return {
    ok: true,
    data: {
      totalPnlCents,
      eligibleAllocations: (eligible ?? []).length,
      totalPrincipalCents,
      claimableTrades: (trades ?? []).length,
    },
  };
}
