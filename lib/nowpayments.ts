// Thin client for the NOWPayments API (sandbox or live - picked by env vars).
// SERVER CODE ONLY: uses the secret API key.

const SANDBOX_BASE = 'https://api-sandbox.nowpayments.io/v1';
const LIVE_BASE = 'https://api.nowpayments.io/v1';

function base() {
  return process.env.NOWPAYMENTS_SANDBOX === 'true' ? SANDBOX_BASE : LIVE_BASE;
}

function apiKey() {
  const key = process.env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error('Missing NOWPAYMENTS_API_KEY in .env.local');
  return key;
}

export type CreatePaymentResult = {
  payment_id: string;
  pay_address: string;
  pay_amount: number;
  pay_currency: string;
  payment_status: string;
};

// Creates a payment request for an order. priceUsd is the package price in
// whole US dollars (e.g. 49 for $49). orderId is our own orders.id (uuid),
// sent to NOWPayments as order_id so the webhook can match it back up.
export async function createPayment(opts: {
  orderId: string;
  priceUsd: number;
  description: string;
  ipnCallbackUrl: string;
}): Promise<CreatePaymentResult> {
  const res = await fetch(`${base()}/payment`, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      price_amount: opts.priceUsd,
      price_currency: 'usd',
      pay_currency: 'usdttrc20',
      order_id: opts.orderId,
      order_description: opts.description,
      ipn_callback_url: opts.ipnCallbackUrl,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`NOWPayments create payment failed (${res.status}): ${text}`);
  }
  return res.json();
}

export async function getPaymentStatus(paymentId: string) {
  const res = await fetch(`${base()}/payment/${paymentId}`, {
    headers: { 'x-api-key': apiKey() },
  });
  if (!res.ok) throw new Error(`NOWPayments get payment failed (${res.status})`);
  return res.json();
}

// Verifies the HMAC-SHA512 signature NOWPayments sends on IPN webhooks,
// in the `x-nowpayments-sig` header. The body must be re-serialized with
// sorted keys (NOWPayments' documented quirk) before hashing.
export async function verifyIpnSignature(rawBody: unknown, signature: string | null): Promise<boolean> {
  const secret = process.env.NOWPAYMENTS_IPN_SECRET;
  if (!secret || !signature) return false;

  const sorted = sortKeysDeep(rawBody);
  const payload = JSON.stringify(sorted);

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex === signature;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce((acc, k) => {
        acc[k] = sortKeysDeep((value as Record<string, unknown>)[k]);
        return acc;
      }, {} as Record<string, unknown>);
  }
  return value;
}
