// Standalone isolated test harness for audit finding F-4 (NOWPayments webhook
// signature comparison). This project has no JS/TS test runner configured
// (no jest/vitest, no "test" script in package.json) - this script is run
// directly with Node's built-in TypeScript support:
//
//   NOWPAYMENTS_IPN_SECRET=test-secret node --experimental-strip-types scripts/f4_webhook_signature_test.mjs
//
// It imports the REAL lib/nowpayments.ts module (not a reimplementation),
// so these results reflect the actual patched code, not a stand-in.

import { createHmac } from 'node:crypto';

process.env.NOWPAYMENTS_IPN_SECRET = process.env.NOWPAYMENTS_IPN_SECRET || 'test-secret-do-not-use-in-prod';

const { verifyIpnSignature } = await import('../lib/nowpayments.ts');

const SECRET = process.env.NOWPAYMENTS_IPN_SECRET;

// Mirrors the module's own sortKeysDeep + JSON.stringify canonicalization,
// just for the TEST to independently compute an expected valid signature -
// this is intentionally a second, independent implementation so the test
// isn't just checking the module against itself.
function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, k) => {
      acc[k] = sortKeysDeep(value[k]);
      return acc;
    }, {});
  }
  return value;
}

function realSignatureFor(body) {
  const payload = JSON.stringify(sortKeysDeep(body));
  return createHmac('sha512', SECRET).update(payload).digest('hex');
}

const samplePayload = {
  payment_id: 'pay_abc123',
  payment_status: 'finished',
  order_id: 'order_xyz789',
};
// A differently-key-ordered but semantically identical payload, to prove
// canonicalization (not raw key order) is what's actually verified.
const reorderedPayload = {
  order_id: 'order_xyz789',
  payment_status: 'finished',
  payment_id: 'pay_abc123',
};

const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
}

// 1. Valid signature is accepted
{
  const sig = realSignatureFor(samplePayload);
  const ok = await verifyIpnSignature(samplePayload, sig);
  record('1_valid_signature_accepted', ok === true, `ok=${ok}`);
}

// 2. An invalid signature is rejected (well-formed hex, wrong value)
{
  const sig = realSignatureFor(samplePayload);
  const tampered = ('f' + sig.slice(1)); // flip one char, still 128 hex chars
  const ok = await verifyIpnSignature(samplePayload, tampered);
  record('2_invalid_signature_rejected', ok === false, `ok=${ok}`);
}

// 3. A missing signature (null) is rejected
{
  const ok = await verifyIpnSignature(samplePayload, null);
  record('3_missing_signature_rejected', ok === false, `ok=${ok}`);
}

// 4. An empty signature is rejected
{
  const ok = await verifyIpnSignature(samplePayload, '');
  record('4_empty_signature_rejected', ok === false, `ok=${ok}`);
}

// 5. A malformed signature (non-hex characters) is rejected
{
  const malformed = 'z'.repeat(128); // right length, invalid hex alphabet
  const ok = await verifyIpnSignature(samplePayload, malformed);
  record('5_malformed_signature_rejected', ok === false, `ok=${ok}`);
}

// 6. A signature with the wrong length is rejected SAFELY (no throw)
{
  const tooShort = 'ab'.repeat(10); // 20 hex chars, not 128
  const tooLong = realSignatureFor(samplePayload) + 'ab';
  let threw = false;
  let ok1 = null, ok2 = null;
  try {
    ok1 = await verifyIpnSignature(samplePayload, tooShort);
    ok2 = await verifyIpnSignature(samplePayload, tooLong);
  } catch (e) {
    threw = true;
  }
  record('6_wrong_length_signature_rejected_safely', !threw && ok1 === false && ok2 === false,
    `threw=${threw} ok_short=${ok1} ok_long=${ok2}`);
}

// 7. A valid-length but incorrect signature is rejected
{
  const wrongButValidLength = '0'.repeat(128);
  const ok = await verifyIpnSignature(samplePayload, wrongButValidLength);
  record('7_valid_length_incorrect_signature_rejected', ok === false, `ok=${ok}`);
}

// 8. The correct canonical payload is used for verification (key order
//    doesn't change the accepted signature's validity)
{
  const sig = realSignatureFor(samplePayload); // computed from canonical form
  const ok = await verifyIpnSignature(reorderedPayload, sig); // same data, different key order
  record('8_canonical_payload_used_key_order_irrelevant', ok === true, `ok=${ok}`);
}

// 9. Invalid signatures cannot trigger payment/wallet-crediting logic.
//    This is proven at the verifyIpnSignature boundary (what route.ts gates
//    on), not by invoking the real route handler end-to-end - see the
//    report's stated limitation on why full route-level testing wasn't run.
{
  const sig = realSignatureFor(samplePayload);
  const tampered = 'a' + sig.slice(1);
  const ok = await verifyIpnSignature(samplePayload, tampered);
  record('9_invalid_signature_gate_returns_false', ok === false,
    'route.ts returns 401 before any DB/payment access whenever this is false (see code review, not executed here)');
}

// 10. Existing valid webhook behavior is unchanged: a realistic full payload
//     shape (extra fields, nested-ish values) still verifies correctly.
{
  const fullPayload = {
    payment_id: 'pay_abc123',
    payment_status: 'confirmed',
    order_id: 'order_xyz789',
    pay_amount: 49.0,
    pay_currency: 'usdttrc20',
    actually_paid: 49.0,
  };
  const sig = realSignatureFor(fullPayload);
  const ok = await verifyIpnSignature(fullPayload, sig);
  record('10_existing_valid_webhook_behavior_unchanged', ok === true, `ok=${ok}`);
}

let allPass = true;
for (const r of results) {
  if (!r.pass) allPass = false;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  (${r.detail})`);
}
console.log(allPass ? '\nALL TESTS PASSED' : '\nSOME TESTS FAILED');
process.exit(allPass ? 0 : 1);
