import { describe, it, expect, vi, beforeEach } from "vitest";

// Tests lib/checkout.ts's beginCheckout() against a mocked Supabase admin
// client and a mocked createPayment() - specifically the "NOWPayments
// couldn't be reached" path, which is this app's closest equivalent to a
// cancelled/failed payment creation (item 9): the order must not be left
// dangling 'pending' forever if the provider never actually issued a
// payment_id/pay_address for it.

const createPaymentMock = vi.fn();

vi.mock("@/lib/nowpayments", async () => {
  const actual = await vi.importActual<typeof import("@/lib/nowpayments")>("@/lib/nowpayments");
  return { ...actual, createPayment: (...args: unknown[]) => createPaymentMock(...args) };
});

function makeFakeAdmin(opts: {
  item: { id: number; slug: string; name: string; price_cents: number; active: boolean } | null;
  insertedOrderId?: string;
}) {
  const updates: Array<{ table: string; payload: unknown }> = [];
  let currentTable = "";
  const builder = {
    from: vi.fn((table: string) => {
      currentTable = table;
      return builder;
    }),
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    single: vi.fn(async () => {
      if (currentTable === "packages" || currentTable === "signal_plans") {
        return { data: opts.item, error: opts.item ? null : { message: "not found" } };
      }
      if (currentTable === "orders") {
        return { data: { id: opts.insertedOrderId ?? "order-new-1" }, error: null };
      }
      return { data: null, error: { message: "unexpected table " + currentTable } };
    }),
    insert: vi.fn((payload: unknown) => {
      updates.push({ table: currentTable + ":insert", payload });
      return builder;
    }),
    update: vi.fn((payload: unknown) => {
      updates.push({ table: currentTable + ":update", payload });
      return builder;
    }),
  };
  return { builder, updates };
}

let fakeAdmin: ReturnType<typeof makeFakeAdmin>;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => fakeAdmin.builder,
}));

beforeEach(() => {
  vi.clearAllMocks();
  fakeAdmin = makeFakeAdmin({ item: { id: 1, slug: "course-a", name: "Course A", price_cents: 4900, active: true } });
});

describe("beginCheckout()", () => {
  it("creates a pending order and attaches the provider's payment fields on success", async () => {
    createPaymentMock.mockResolvedValue({
      payment_id: "np_pay_1",
      pay_address: "Taddress",
      pay_amount: 49.0,
      pay_currency: "usdttrc20",
      payment_status: "waiting",
    });
    const { beginCheckout } = await import("@/lib/checkout");
    const result = await beginCheckout("member-1", "course", "course-a");
    expect("orderId" in result).toBe(true);
    const updateCall = fakeAdmin.updates.find((u) => u.table === "orders:update");
    expect(updateCall).toBeTruthy();
    expect((updateCall!.payload as Record<string, unknown>).gateway_payment_id).toBe("np_pay_1");
    expect((updateCall!.payload as Record<string, unknown>).pay_currency).toBe("usdttrc20");
  });

  it("item 9: when NOWPayments cannot be reached, the order is marked 'expired' (never left dangling 'pending') and a friendly error is returned", async () => {
    createPaymentMock.mockRejectedValue(new Error("NOWPayments create payment failed (503): upstream down"));
    const { beginCheckout } = await import("@/lib/checkout");
    const result = await beginCheckout("member-1", "course", "course-a");
    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toMatch(/payment provider could not be reached/i);
    }
    const expireCall = fakeAdmin.updates.find(
      (u) => u.table === "orders:update" && (u.payload as Record<string, unknown>).status === "expired",
    );
    expect(expireCall).toBeTruthy();
  });

  it("returns a friendly error (not a stack trace) when the requested package/plan does not exist or is inactive", async () => {
    fakeAdmin = makeFakeAdmin({ item: null });
    const { beginCheckout } = await import("@/lib/checkout");
    const result = await beginCheckout("member-1", "course", "nonexistent-slug");
    expect("error" in result).toBe(true);
    expect(createPaymentMock).not.toHaveBeenCalled();
  });
});
