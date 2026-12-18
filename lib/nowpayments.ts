// Thin client for the NOWPayments API (sandbox or live - picked by env vars).
// SERVER CODE ONLY: uses the secret API key.

import { timingSafeEqual } from 'node:crypto';

// HMAC-SHA512 hex-encoded is always exactly 128 lowercase/uppercase hex chars
// (64 bytes). Validating this BEFORE any comparison does two things: it lets
// us build two equal-length Buffers for timingSafeEqual (which throws on a
// length mismatch), and it safely short-circuits malformed/wrong-length
// signatures without ever reaching the crypto comparison.
const HEX_SHA512_SIG_RE = /^[0-9a-f]{128}$/i;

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

// The subset of NOWPayments' payment-object fields this app treats as
// authoritative for verifying a payment. Deliberately excludes
// outcome_amount/outcome_currency: those describe what lands in the
// merchant's configured payout ("Outcome Wallet") currency after
// NOWPayments' own conversion and fees - a separate, unconfigured concern
// here. pay_amount/pay_currency/actually_paid describe what the customer
// was asked to send and what they actually sent, in the same currency,
// which is what order verification needs (see migration
// 20261213_12_payment_verification_hardening.sql for the full rationale).
export type AuthoritativePaymentStatus = {
  payment_id: string | number;
  payment_status: string;
  pay_amount: number;
  pay_currency: string;
  actually_paid: number;
  order_id?: string;
};

// Normalizes a payment_id to the string form the orders table (and every
// RPC parameter below) expects. NOWPayments' JSON sometimes represents
// this as a bare number (e.g. `"payment_id":5077125051`); comparing a
// number to our stored text column with `!==`/`<>` would never match.
export function normalizePaymentId(id: string | number): string {
  return String(id);
}

// The single, shared rule for whether a payment may ever grant benefits:
// only an exact 'finished' status. Used identically by the webhook path
// and the member "check status" path so neither can drift from the other
// (see lib/checkout.ts / app/api/nowpayments/webhook/route.ts /
// app/checkout/actions.ts). This is a pure read of the field - it does
// NOT itself verify amount, currency or payment identity; those are
// re-verified independently, inside the database, by
// confirm_order_payment().
export function isPaymentFinished(status: string): boolean {
  return status === 'finished';
}

// NOWPayments' own terminal status for a payment it has refunded. Used by
// the webhook route to trigger process_order_refund() (migration
// 20261218_06_order_refund_commission_reversal.sql) - this is the only
// source of truth for a refund in this app; nothing here initiates refunds.
export function isPaymentRefunded(status: string): boolean {
  return status === 'refunded';
}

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

export async function getPaymentStatus(paymentId: string): Promise<AuthoritativePaymentStatus> {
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

  // Reject anything that isn't a well-formed 128-char hex string up front -
  // safely handles missing/empty/malformed/wrong-length signatures before
  // any buffer is built for comparison (audit finding F-4: this used to be
  // implicitly "handled" only because `===` would just be false; now it's
  // an explicit, fail-closed check required by timingSafeEqual below).
  if (!HEX_SHA512_SIG_RE.test(signature)) return false;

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
  const expectedHex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  // Audit finding F-4 fix: constant-time comparison instead of `===`. Both
  // buffers are guaranteed exactly 64 bytes here - expectedHex is always a
  // 128-char hex string (SHA-512 output), and `signature` already matched
  // HEX_SHA512_SIG_RE above - so timingSafeEqual never throws.
  return timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(signature, 'hex'));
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
