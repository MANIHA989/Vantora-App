import { describe, it, expect, vi, beforeEach } from "vitest";

// Unit test of recordCommissionRefundReview() (app/admin/orders/actions.ts),
// added with migration 20261218_07_refund_admin_review.sql. requireAdmin()
// is mocked (admin-gating itself is exercised directly against the
// database in the RPC's own synthetic-data tests, not re-tested here) so
// this focuses on what's unique to the action: input trimming/validation
// before the RPC call, and mapping the RPC's structured error codes to
// the messages shown in the admin UI. No real Supabase project or secrets.

const requireAdminMock = vi.fn();
const rpcMock = vi.fn();
const revalidatePathMock = vi.fn();

vi.mock("@/lib/auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

vi.mock("next/cache", () => ({
  revalidatePath: (...args: unknown[]) => revalidatePathMock(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
  rpcMock.mockResolvedValue({ data: { ok: true }, error: null });
  requireAdminMock.mockResolvedValue({
    profile: { id: "admin-1", role: "admin" },
    supabase: { rpc: (...args: unknown[]) => rpcMock(...args) },
  });
});

describe("recordCommissionRefundReview", () => {
  it("rejects an empty decision without calling the RPC", async () => {
    const { recordCommissionRefundReview } = await import("@/app/admin/orders/actions");
    const res = await recordCommissionRefundReview(1, "   ", "a real reason");
    expect(res.ok).toBe(false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("rejects an empty reason without calling the RPC", async () => {
    const { recordCommissionRefundReview } = await import("@/app/admin/orders/actions");
    const res = await recordCommissionRefundReview(1, "waived", "   ");
    expect(res.ok).toBe(false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("trims decision/reason and calls the RPC with the right shape on success", async () => {
    const { recordCommissionRefundReview } = await import("@/app/admin/orders/actions");
    const res = await recordCommissionRefundReview(7, "  waived  ", "  Member is long-term, low risk.  ");
    expect(res.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith("record_commission_refund_review", {
      p_review_id: 7,
      p_decision: "waived",
      p_reason: "Member is long-term, low risk.",
    });
    expect(revalidatePathMock).toHaveBeenCalledWith("/admin/orders");
  });

  it("maps the already_reviewed RPC error to a friendly message", async () => {
    rpcMock.mockResolvedValue({ data: { ok: false, error: "already_reviewed" }, error: null });
    const { recordCommissionRefundReview } = await import("@/app/admin/orders/actions");
    const res = await recordCommissionRefundReview(7, "waived", "reason");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/already been recorded/i);
  });

  it("maps the review_not_found RPC error to a friendly message", async () => {
    rpcMock.mockResolvedValue({ data: { ok: false, error: "review_not_found" }, error: null });
    const { recordCommissionRefundReview } = await import("@/app/admin/orders/actions");
    const res = await recordCommissionRefundReview(999, "waived", "reason");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/could not be found/i);
  });

  it("surfaces an authorization-style RPC-level error as a friendly message, not raw SQL text", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "permission denied for function record_commission_refund_review" } });
    const { recordCommissionRefundReview } = await import("@/app/admin/orders/actions");
    const res = await recordCommissionRefundReview(7, "waived", "reason");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/not authorized/i);
  });
});
