import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Tests lib/nowpayments.ts's createPayment()/getPaymentStatus() - the two
// functions that actually talk to the NOWPayments sandbox API. The real
// sandbox API cannot be reached from this sandbox (outbound network is
// allowlisted to package registries only - confirmed earlier in this
// engagement when Playwright's browser download and Hardhat's solc
// download were both blocked the same way), and the real sandbox API key
// is never read or exposed here regardless. This file mocks global fetch
// instead, to exercise createPayment()/getPaymentStatus()'s own request
// construction and response handling - the part of "payment creation and
// API responses" (item 1) that doesn't require actually reaching
// NOWPayments: that the right endpoint/method/headers/body are sent, and
// that a success, a non-2xx response, and a network failure are each
// handled the way lib/checkout.ts and the admin recheck action depend on.

const originalFetch = global.fetch;
const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  process.env.NOWPAYMENTS_API_KEY = "test-sandbox-key-not-real";
  process.env.NOWPAYMENTS_SANDBOX = "true";
});

afterEach(() => {
  global.fetch = originalFetch;
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
});

describe("createPayment()", () => {
  it("POSTs to the SANDBOX endpoint (not live) when NOWPAYMENTS_SANDBOX=true, with the documented request shape", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        payment_id: "np_pay_999",
        pay_address: "TXyZ1234567890fakeaddress",
        pay_amount: 49.0,
        pay_currency: "usdttrc20",
        payment_status: "waiting",
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { createPayment } = await import("@/lib/nowpayments");
    const result = await createPayment({
      orderId: "order-abc",
      priceUsd: 49,
      description: "Test Package",
      ipnCallbackUrl: "https://example.test/api/nowpayments/webhook",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api-sandbox.nowpayments.io/v1/payment");
    expect(init.method).toBe("POST");
    expect(init.headers["x-api-key"]).toBe("test-sandbox-key-not-real");
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      price_amount: 49,
      price_currency: "usd",
      pay_currency: "usdttrc20",
      order_id: "order-abc",
      order_description: "Test Package",
      ipn_callback_url: "https://example.test/api/nowpayments/webhook",
    });

    // Item 2: correct currency/amount/address handling - the response
    // fields are returned through untouched, exactly as received.
    expect(result.pay_address).toBe("TXyZ1234567890fakeaddress");
    expect(result.pay_amount).toBe(49.0);
    expect(result.pay_currency).toBe("usdttrc20");
  });

  it("uses the LIVE endpoint when NOWPAYMENTS_SANDBOX is not 'true' (confirms sandbox/live selection logic itself)", async () => {
    process.env.NOWPAYMENTS_SANDBOX = "false";
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { createPayment } = await import("@/lib/nowpayments");
    await createPayment({ orderId: "o1", priceUsd: 10, description: "x", ipnCallbackUrl: "https://x.test/cb" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.nowpayments.io/v1/payment");
  });

  it("throws a descriptive error on a non-2xx API response (item 10: error handling)", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => '{"message":"PAY_CURRENCY_NOT_SUPPORTED"}',
    }) as unknown as typeof fetch;
    const { createPayment } = await import("@/lib/nowpayments");
    await expect(
      createPayment({ orderId: "o1", priceUsd: 10, description: "x", ipnCallbackUrl: "https://x.test/cb" }),
    ).rejects.toThrow(/400/);
  });

  it("propagates a network-level failure (fetch rejecting) rather than swallowing it (item 10: error handling/retries)", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
    const { createPayment } = await import("@/lib/nowpayments");
    await expect(
      createPayment({ orderId: "o1", priceUsd: 10, description: "x", ipnCallbackUrl: "https://x.test/cb" }),
    ).rejects.toThrow("ECONNREFUSED");
  });

  it("throws when NOWPAYMENTS_API_KEY is not configured, rather than sending an unauthenticated request", async () => {
    delete process.env.NOWPAYMENTS_API_KEY;
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const { createPayment } = await import("@/lib/nowpayments");
    await expect(
      createPayment({ orderId: "o1", priceUsd: 10, description: "x", ipnCallbackUrl: "https://x.test/cb" }),
    ).rejects.toThrow(/NOWPAYMENTS_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("getPaymentStatus()", () => {
  it("GETs the correct per-payment endpoint and returns the authoritative fields untouched", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        payment_id: 5077125051,
        payment_status: "finished",
        pay_amount: 49.0,
        pay_currency: "usdttrc20",
        actually_paid: 49.0,
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { getPaymentStatus } = await import("@/lib/nowpayments");
    const result = await getPaymentStatus("5077125051");
    expect(fetchMock.mock.calls[0][0]).toBe("https://api-sandbox.nowpayments.io/v1/payment/5077125051");
    // payment_id as a bare NUMBER in the provider's JSON (NOWPayments' own
    // documented quirk) is returned through as-is here - normalizePaymentId()
    // is what the CALLERS use to coerce it to a string before DB comparison.
    expect(result.payment_id).toBe(5077125051);
    expect(result.payment_status).toBe("finished");
  });

  it("throws on a non-2xx response", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404 }) as unknown as typeof fetch;
    const { getPaymentStatus } = await import("@/lib/nowpayments");
    await expect(getPaymentStatus("nonexistent")).rejects.toThrow(/404/);
  });
});

describe("normalizePaymentId()", () => {
  it("coerces NOWPayments' bare-number payment_id to the string form the DB column expects", async () => {
    const { normalizePaymentId } = await import("@/lib/nowpayments");
    expect(normalizePaymentId(5077125051)).toBe("5077125051");
    expect(normalizePaymentId("5077125051")).toBe("5077125051");
  });
});

describe("isPaymentFinished()", () => {
  it("is true only for the exact string 'finished' - every other documented NOWPayments status is false", async () => {
    const { isPaymentFinished } = await import("@/lib/nowpayments");
    expect(isPaymentFinished("finished")).toBe(true);
    for (const s of ["waiting", "confirming", "confirmed", "sending", "partially_paid", "failed", "expired", "refunded", ""]) {
      expect(isPaymentFinished(s), s).toBe(false);
    }
  });
});
