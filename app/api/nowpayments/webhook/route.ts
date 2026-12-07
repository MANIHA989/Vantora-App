import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { verifyIpnSignature } from '@/lib/nowpayments';
import { markOrderPaid } from '@/lib/checkout';

// NOWPayments calls this URL whenever a payment's status changes.
// We only act on "finished" / "confirmed" (fully paid) - everything else
// (waiting, confirming, partially_paid) just gets acknowledged.
const PAID_STATUSES = new Set(['finished', 'confirmed']);

export async function POST(request: NextRequest) {
  const raw = await request.text();
  let body: {
    payment_id: string;
    payment_status: string;
    order_id: string;
  };
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const signature = request.headers.get('x-nowpayments-sig');
  const ok = await verifyIpnSignature(body, signature);
  if (!ok) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  const admin = createAdminClient();

  // Idempotency: log every event we get, keyed by gateway + payment id + status.
  // If we've already processed this exact event, just acknowledge it.
  const { error: logError } = await admin.from('webhook_events').insert({
    gateway: 'nowpayments',
    gateway_payment_id: body.payment_id,
    status: body.payment_status,
    payload: body,
    signature_ok: true,
  });
  if (logError && !/duplicate key|unique constraint/i.test(logError.message)) {
    // Non-duplicate insert error: log and still 200 so NOWPayments doesn't
    // hammer retries over something that isn't the payment's fault.
    console.error('webhook_events insert failed', logError);
  } else if (logError) {
    // Duplicate = we've already handled this event.
    return NextResponse.json({ ok: true, duplicate: true });
  }

  if (!PAID_STATUSES.has(body.payment_status)) {
    return NextResponse.json({ ok: true, status: body.payment_status });
  }

  const result = await markOrderPaid(body.order_id);
  if (!result.ok) {
    console.error('webhook: markOrderPaid failed', result.error);
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
