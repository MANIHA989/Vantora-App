import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Full route-handler-level test of app/api/nowpayments/webhook/route.ts -
// the REAL file, with every external dependency (Supabase admin client,
// the rate limiter, and markOrderPaid) mocked. This is the "test
// everything else locally or through simulations" path: no real network
// call, no real Supabase project, and - critically - no real NOWPayments
// IPN secret is used or needed anywhere in this file; verifyIpnSignature
// itself is mocked here (it already has its own dedicated, real test at
// scripts/f4_webhook_signature_test.mjs using a throwaway secret).
//
// This file exercises what that signature test explicitly does NOT cover
// (see its own test #9): the full route logic downstream of the signature
// gate - rate limiting, JSON parsing, the webhook_events idempotency
// bookkeeping (including duplicate-delivery handling), the status gate,
// malformed-payload handling, and the definitive-vs-transient error
// classification that decides whether a failure is retryable.

const checkRateLimitMock = vi.fn();
const markOrderPaidMock = vi.fn();
const verifyIpnSignatureMock = vi.fn();

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
  clientIpFromHeaders: () => "203.0.113.5",
  createAnonClientForRateLimit: () => ({}),
}));

vi.mock("@/lib/checkout", () => ({
  markOrderPaid: (...args: unknown[]) => markOrderPaidMock(...args),
}));

vi.mock("@/lib/nowpayments", async () => {
  const actual = await vi.importActual<typeof import("@/lib/nowpayments")>("@/lib/nowpayments");
  return {
    ...actual,
    verifyIpnSignature: (...args: unknown[]) => verifyIpnSignatureMock(...args),
  };
});

// A minimal fake Supabase query builder covering exactly the chain
// app/api/nowpayments/webhook/route.ts actually calls:
//   admin.from('webhook_events').insert({...}).select('id, processed_at').single()
//   admin.from('webhook_events').select('id, processed_at').eq(...).eq(...).eq(...).maybeSingle()
//   admin.from('webhook_events').update({...}).eq('id', ...)
function makeFakeAdmin(opts: {
  insertResult: { data: unknown; error: unknown };
  selectResult?: { data: unknown; error: unknown };
  rpcResult?: { data: unknown; error: unknown };
}) {
  const updateCalls: unknown[] = [];
  const rpcCalls: unknown[][] = [];
  const builder = {
    from: vi.fn(() => builder),
    insert: vi.fn(() => builder),
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    single: vi.fn(async () => opts.insertResult),
    maybeSingle: vi.fn(async () => opts.selectResult ?? { data: null, error: null }),
    update: vi.fn((payload: unknown) => {
      updateCalls.push(payload);
      return builder;
    }),
    rpc: vi.fn((...args: unknown[]) => {
      rpcCalls.push(args);
      return Promise.resolve(opts.rpcResult ?? { data: { ok: true, reversed_count: 1, already_released_count: 0 }, error: null });
    }),
  };
  return { builder, updateCalls, rpcCalls };
}

let fakeAdmin: ReturnType<typeof makeFakeAdmin>;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => fakeAdmin.builder,
}));

function makeRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/nowpayments/webhook", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

const validPayload = {
  payment_id: "np_pay_001",
  payment_status: "finished",
  order_id: "order-123",
  actually_paid: 49.0,
  pay_currency: "usdttrc20",
  pay_amount: 49.0,
};

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 100, retryAfterSeconds: 0 });
  verifyIpnSignatureMock.mockResolvedValue(true);
  fakeAdmin = makeFakeAdmin({
    insertResult: { data: { id: 1, processed_at: null }, error: null },
  });
});

describe("NOWPayments webhook route - rate limiting", () => {
  it("rejects with 429 before any JSON parsing or signature check when rate-limited", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSeconds: 42 });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(429);
    // Signature verification must never even be attempted once rate-limited.
    expect(verifyIpnSignatureMock).not.toHaveBeenCalled();
  });
});

describe("NOWPayments webhook route - malformed input", () => {
  it("returns 400 for invalid JSON, without touching signature verification or the DB", async () => {
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const req = new NextRequest("http://localhost/api/nowpayments/webhook", {
      method: "POST",
      body: "{not valid json",
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(verifyIpnSignatureMock).not.toHaveBeenCalled();
    expect(fakeAdmin.builder.from).not.toHaveBeenCalled();
  });
});

describe("NOWPayments webhook route - signature gate", () => {
  it("returns 401 for an invalid signature and never reaches the database", async () => {
    verifyIpnSignatureMock.mockResolvedValue(false);
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "f".repeat(128) }));
    expect(res.status).toBe(401);
    expect(fakeAdmin.builder.from).not.toHaveBeenCalled();
    expect(markOrderPaidMock).not.toHaveBeenCalled();
  });

  it("returns 401 when the signature header is entirely absent", async () => {
    verifyIpnSignatureMock.mockResolvedValue(false);
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload)); // no x-nowpayments-sig header at all
    expect(res.status).toBe(401);
    expect(fakeAdmin.builder.from).not.toHaveBeenCalled();
  });
});

describe("NOWPayments webhook route - duplicate delivery / idempotency", () => {
  it("a brand-new event is inserted and processed normally", async () => {
    markOrderPaidMock.mockResolvedValue({ ok: true, alreadyPaid: false });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(markOrderPaidMock).toHaveBeenCalledTimes(1);
  });

  it("a duplicate delivery whose prior attempt was already fully processed (processed_at set) short-circuits WITHOUT calling markOrderPaid again", async () => {
    fakeAdmin = makeFakeAdmin({
      // Simulates hitting the unique-constraint branch: insert fails as a
      // duplicate, and the re-select finds the existing row already marked processed.
      insertResult: { data: null, error: { message: 'duplicate key value violates unique constraint "webhook_events_gateway_gateway_payment_id_status_key"' } },
      selectResult: { data: { id: 7, processed_at: "2026-01-01T00:00:00Z" }, error: null },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.duplicate).toBe(true);
    expect(markOrderPaidMock).not.toHaveBeenCalled();
  });

  it("a RETRY of an event whose prior attempt had NOT finished processing (processed_at still null) is reprocessed, not swallowed", async () => {
    markOrderPaidMock.mockResolvedValue({ ok: true, alreadyPaid: false });
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: null, error: { message: "duplicate key value violates unique constraint" } },
      selectResult: { data: { id: 7, processed_at: null }, error: null }, // never finished last time
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    // The whole point of the processed_at design: this must actually be
    // reprocessed, not silently dropped as "duplicate, skip".
    expect(markOrderPaidMock).toHaveBeenCalledTimes(1);
  });

  it("a logging-layer insert error that is NOT a duplicate-key conflict still proceeds to process the payment rather than blocking it", async () => {
    markOrderPaidMock.mockResolvedValue({ ok: true, alreadyPaid: false });
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: null, error: { message: "connection reset by peer" } },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(200);
    expect(markOrderPaidMock).toHaveBeenCalledTimes(1);
  });
});

describe("NOWPayments webhook route - non-finished status", () => {
  it("acknowledges a non-finished status (e.g. 'waiting') with 200 but never calls markOrderPaid", async () => {
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest({ ...validPayload, payment_status: "waiting" }, { "x-nowpayments-sig": "a".repeat(128) }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("waiting");
    expect(markOrderPaidMock).not.toHaveBeenCalled();
    // Still marks the event processed so a repeat of this exact non-finished event doesn't reprocess forever.
    expect(fakeAdmin.updateCalls.length).toBeGreaterThan(0);
  });
});

describe("NOWPayments webhook route - malformed 'finished' payload", () => {
  it("returns 400 when payment_status is 'finished' but actually_paid is missing, rather than passing nulls through", async () => {
    const { payment_id, payment_status, order_id, pay_currency } = validPayload;
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest({ payment_id, payment_status, order_id, pay_currency }, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(400);
    expect(markOrderPaidMock).not.toHaveBeenCalled();
  });

  it("returns 400 when payment_status is 'finished' but pay_currency is missing", async () => {
    const { payment_id, payment_status, order_id, actually_paid } = validPayload;
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest({ payment_id, payment_status, order_id, actually_paid }, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(400);
  });
});

describe("NOWPayments webhook route - definitive vs transient failure classification", () => {
  it.each([
    ["order_not_found"],
    ["payment_identifier_mismatch"],
    ["not_finished"],
    ["payment_review_required"],
  ])("a definitive outcome (%s) from markOrderPaid is acknowledged with 200 and marks the event processed (no pointless retries)", async (error) => {
    markOrderPaidMock.mockResolvedValue({ ok: false, error, reviewId: error === "payment_review_required" ? 42 : undefined });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.granted).toBe(false);
    expect(json.reason).toBe(error);
    expect(fakeAdmin.updateCalls.length).toBeGreaterThan(0); // processed_at WAS set
  });

  it("a transient/unclassified failure (e.g. a DB/transport error) returns 500 and leaves the event unprocessed so NOWPayments retries", async () => {
    markOrderPaidMock.mockResolvedValue({ ok: false, error: "Could not confirm this payment. Please try again." });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(500);
    // processed_at must NOT be set for a transient failure - a retry must reprocess.
    expect(fakeAdmin.updateCalls.length).toBe(0);
  });
});

describe("NOWPayments webhook route - successful grant marks the event processed", () => {
  it("a successful grant sets processed_at (so a byte-identical retry later short-circuits as a duplicate)", async () => {
    markOrderPaidMock.mockResolvedValue({ ok: true, alreadyPaid: false });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(validPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(200);
    expect(fakeAdmin.updateCalls.length).toBeGreaterThan(0);
  });
});

describe("NOWPayments webhook route - refund handling (process_order_refund)", () => {
  const refundedPayload = {
    payment_id: "np_pay_002",
    payment_status: "refunded",
    order_id: "order-456",
    actually_paid: 49.0,
    pay_currency: "usdttrc20",
    pay_amount: 49.0,
  };

  it("calls process_order_refund with the order id and acknowledges 200 on a clean reversal", async () => {
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: { id: 1, processed_at: null }, error: null },
      rpcResult: { data: { ok: true, already_refunded: false, reversed_count: 2, already_released_count: 0 }, error: null },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(refundedPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(markOrderPaidMock).not.toHaveBeenCalled();
    expect(fakeAdmin.rpcCalls.some((args) => args[0] === "process_order_refund" && (args[1] as { p_order_id: string }).p_order_id === "order-456")).toBe(true);
    // Marked processed so a retried identical refund IPN short-circuits as a duplicate.
    expect(fakeAdmin.updateCalls.length).toBeGreaterThan(0);
  });

  it("is idempotent: an already-refunded order's repeat IPN is still acknowledged with 200, not an error", async () => {
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: { id: 1, processed_at: null }, error: null },
      rpcResult: { data: { ok: true, already_refunded: true, reversed_count: 0, already_released_count: 0 }, error: null },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(refundedPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(200);
  });

  it("an order that was never paid (not refundable) is acknowledged with 200 and marked processed, not retried forever", async () => {
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: { id: 1, processed_at: null }, error: null },
      rpcResult: { data: { ok: false, error: "order_not_paid", status: "pending" }, error: null },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(refundedPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(200);
    expect(fakeAdmin.updateCalls.length).toBeGreaterThan(0);
  });

  it("a transport/RPC-level failure returns 500 and leaves the event unprocessed so the refund IPN is retried", async () => {
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: { id: 1, processed_at: null }, error: null },
      rpcResult: { data: null, error: { message: "connection reset" } },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    const res = await POST(makeRequest(refundedPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(res.status).toBe(500);
    expect(fakeAdmin.updateCalls.length).toBe(0);
  });

  it("never calls markOrderPaid for a refunded-status payload", async () => {
    fakeAdmin = makeFakeAdmin({
      insertResult: { data: { id: 1, processed_at: null }, error: null },
    });
    const { POST } = await import("@/app/api/nowpayments/webhook/route");
    await POST(makeRequest(refundedPayload, { "x-nowpayments-sig": "a".repeat(128) }));
    expect(markOrderPaidMock).not.toHaveBeenCalled();
  });
});
