import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { verifyIpnSignature, isPaymentFinished, isPaymentRefunded, normalizePaymentId } from '@/lib/nowpayments';
import { markOrderPaid } from '@/lib/checkout';
import { checkRateLimit, clientIpFromHeaders, createAnonClientForRateLimit } from '@/lib/rate-limit';
import { logSystemEvent } from '@/lib/system-events';

// NOWPayments calls this URL whenever a payment's status changes.
// Only 'finished' ever grants benefits - 'confirmed' is an on-chain
// confirmation milestone, not settlement, and previously being treated as
// equivalent to 'finished' here was a real gap: everything else (waiting,
// confirming, sending, partially_paid, failed, expired, refunded) is
// acknowledged without granting anything.
//
// Even for 'finished', this route no longer just calls markOrderPaid(orderId)
// and trusts the result - it passes the webhook's own signed
// payment_id/payment_status/actually_paid/pay_currency fields through, and
// confirm_order_payment() independently re-verifies all of them against the
// order's stored values before granting anything (see migration
// 20261213_12_payment_verification_hardening.sql).

export async function POST(request: NextRequest) {
  // Audit finding F-1: a generous, IP-keyed cap purely to blunt a flood/DoS
  // against this endpoint - NEVER a substitute for signature verification
  // or payment re-verification below, both of which are completely
  // unchanged. The limit (120/minute per IP) is deliberately high: it must
  // never plausibly reject a legitimate NOWPayments retry (their own retry
  // schedule is spaced minutes apart, not dozens of requests per minute
  // from the same source), while still capping how much work a flood of
  // requests from one IP can force this route to do. Checked before JSON
  // parsing / signature verification so a flood of garbage requests is
  // dropped as cheaply as possible.
  const ip = clientIpFromHeaders(request.headers);
  const rl = await checkRateLimit(createAnonClientForRateLimit(), `nowpayments_webhook:${ip}`, 120, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  const raw = await request.text();
  let body: {
    payment_id: string | number;
    payment_status: string;
    order_id: string;
    actually_paid?: number;
    pay_currency?: string;
    pay_amount?: number;
  };
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const signature = request.headers.get('x-nowpayments-sig');
  const sigOk = await verifyIpnSignature(body, signature);
  if (!sigOk) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  const admin = createAdminClient();
  const gatewayPaymentId = normalizePaymentId(body.payment_id);

  // Idempotency, with a reliability fix: previously, ANY unique-constraint
  // hit on (gateway, gateway_payment_id, status) was treated as "already
  // fully handled, skip" - even if the prior attempt's markOrderPaid() call
  // had actually failed (e.g. a transient DB error). That permanently
  // swallowed the event: a retry of the identical webhook would always hit
  // this same "duplicate, skip" branch and the order would never get
  // confirmed. webhook_events.processed_at (already present, previously
  // unused) now distinguishes "logged" from "actually processed": we only
  // short-circuit when the existing row's processed_at is set, and we only
  // set it once markOrderPaid() actually succeeds.
  let eventRow: { id: number; processed_at: string | null } | null = null;

  const { data: inserted, error: insertError } = await admin
    .from('webhook_events')
    .insert({
      gateway: 'nowpayments',
      gateway_payment_id: gatewayPaymentId,
      status: body.payment_status,
      payload: body,
      signature_ok: true,
    })
    .select('id, processed_at')
    .single();

  if (insertError) {
    if (/duplicate key|unique constraint/i.test(insertError.message)) {
      const { data: existing, error: selectError } = await admin
        .from('webhook_events')
        .select('id, processed_at')
        .eq('gateway', 'nowpayments')
        .eq('gateway_payment_id', gatewayPaymentId)
        .eq('status', body.payment_status)
        .maybeSingle();

      if (selectError || !existing) {
        // Should not happen (we just hit a uniqueness conflict on this
        // exact key) - but fail safe: acknowledge rather than make
        // NOWPayments hammer retries over a logging inconsistency. The
        // payment itself is not confirmed by this branch, so nothing is
        // granted; a later, successful webhook retry (or the member's
        // "check now") still goes through the full verification path.
        console.error('webhook_events duplicate-key but re-select failed', selectError);
        return NextResponse.json({ ok: true });
      }
      eventRow = existing;
    } else {
      // Non-duplicate insert error: log and continue processing as if this
      // were a fresh event (same behavior as before this change) - we don't
      // want a logging failure alone to block a real payment confirmation.
      console.error('webhook_events insert failed', insertError);
    }
  } else {
    eventRow = inserted;
  }

  if (eventRow?.processed_at) {
    return NextResponse.json({ ok: true, duplicate: true });
  }

  if (!isPaymentFinished(body.payment_status)) {
    if (isPaymentRefunded(body.payment_status)) {
      // Reverses any still-pending (unreleased) commissions tied to this
      // order and sets orders.status = 'refunded' (which the existing
      // notifications trigger turns into a member-facing notice on its
      // own). See process_order_refund() for exactly what this does and
      // does not cover. Idempotent: a repeated 'refunded' IPN for an
      // already-refunded order is a safe no-op, not an error.
      const { data: refundResult, error: refundError } = await admin.rpc('process_order_refund', {
        p_order_id: body.order_id,
      });

      if (refundError) {
        console.error('webhook: process_order_refund RPC failed', refundError, { orderId: body.order_id });
        await logSystemEvent(admin, 'payment_webhook_failure', 'process_order_refund() RPC call failed', {
          context: { order_id: body.order_id, error: refundError.message },
        });
        // Transient/RPC-level failure - leave processed_at unset so a
        // retried identical webhook gets another chance to reverse the
        // commissions rather than silently never doing so.
        return NextResponse.json({ error: 'refund processing failed' }, { status: 500 });
      }

      const refund = refundResult as
        | { ok: boolean; error?: string; reversed_count?: number; already_released_count?: number }
        | null;

      if (!refund?.ok) {
        // Definitive, non-retryable outcome (order not found, or not in a
        // refundable 'paid' state) - mark processed so NOWPayments stops
        // retrying a webhook that can never change this conclusion.
        console.error('webhook: process_order_refund did not grant', refund?.error, { orderId: body.order_id });
      } else if ((refund.already_released_count ?? 0) > 0) {
        // Flag for manual review: some of this order's commissions were
        // already released (available, or possibly already withdrawn)
        // before the refund landed. This function deliberately does not
        // claw those back - see the migration's comment for why.
        await logSystemEvent(admin, 'payment_webhook_failure', 'Refunded order had already-released commissions', {
          severity: 'warning',
          context: { order_id: body.order_id, already_released_count: refund.already_released_count },
        });
      }

      if (eventRow) {
        await admin
          .from('webhook_events')
          .update({ processed_at: new Date().toISOString() })
          .eq('id', eventRow.id);
      }
      return NextResponse.json({ ok: true, status: body.payment_status, refund });
    }

    if (eventRow) {
      await admin
        .from('webhook_events')
        .update({ processed_at: new Date().toISOString() })
        .eq('id', eventRow.id);
    }
    return NextResponse.json({ ok: true, status: body.payment_status });
  }

  if (body.actually_paid == null || !body.pay_currency) {
    // A 'finished' IPN with no actually_paid/pay_currency would be
    // malformed per NOWPayments' documented payload shape - fail closed
    // rather than pass nulls through to the RPC (which rejects them too,
    // but this gives a clearer log line and leaves processed_at unset so a
    // corrected retry is still possible).
    console.error('webhook: finished payment missing actually_paid/pay_currency', {
      orderId: body.order_id,
      paymentId: gatewayPaymentId,
    });
    return NextResponse.json({ error: 'Malformed finished-payment payload' }, { status: 400 });
  }

  const result = await markOrderPaid(body.order_id, {
    gatewayPaymentId,
    paymentStatus: body.payment_status,
    actuallyPaid: body.actually_paid,
    payCurrency: body.pay_currency,
    source: 'webhook',
  });

  if (!result.ok) {
    console.error('webhook: markOrderPaid did not grant', result.error, { reviewId: result.reviewId });

    // A definitive outcome from confirm_order_payment() itself (identifier
    // mismatch, wrong status, or routed to the admin review queue) is not a
    // transient failure - retrying the identical webhook will reach the
    // exact same conclusion every time (confirm_order_payment() is
    // idempotent: a repeat mismatch updates, not duplicates, the existing
    // review - verified in isolated testing). Mark it processed so
    // NOWPayments stops retrying a webhook that can never change outcome,
    // and acknowledge with 200. Only a genuine RPC/transport error (no
    // `result.error` from confirm_order_payment() at all, i.e. the .rpc()
    // call itself failed) is left retryable.
    const isDefinitiveOutcome = [
      'order_not_found',
      'payment_identifier_mismatch',
      'not_finished',
      'payment_review_required',
    ].includes(result.error);

    if (isDefinitiveOutcome) {
      if (eventRow) {
        await admin
          .from('webhook_events')
          .update({ processed_at: new Date().toISOString() })
          .eq('id', eventRow.id);
      }
      return NextResponse.json({ ok: true, granted: false, reason: result.error, reviewId: result.reviewId });
    }

    // Transient failure (RPC/transport error) - leave processed_at unset so
    // a retry of this same webhook is reprocessed rather than swallowed.
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  if (eventRow) {
    await admin
      .from('webhook_events')
      .update({ processed_at: new Date().toISOString() })
      .eq('id', eventRow.id);
  }

  return NextResponse.json({ ok: true });
}
