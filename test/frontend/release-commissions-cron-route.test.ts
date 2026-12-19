import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

// Route-handler-level test of app/api/cron/release-commissions/route.ts -
// the REAL file, with createAdminClient and logSystemEvent mocked. No real
// Supabase project, no real CRON_SECRET: process.env.CRON_SECRET is set to
// a throwaway value for the duration of each test and restored afterward.
//
// This covers what the baseline-scheduler investigation (2026-12-18) asked
// to verify: the exact fail-closed/auth-gate behavior, and that the route
// calls release_available_commissions() via admin.rpc and reports success/
// failure correctly. It does NOT exercise release_available_commissions()
// itself - that function's idempotency and "no unavailable funds" guarantees
// are covered separately, directly in Postgres, against the isolated test
// project (see docs/commission-release-cron-2026-12-18.md).

const rpcMock = vi.fn();
const logSystemEventMock = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (...args: unknown[]) => rpcMock(...args),
  }),
}));

vi.mock("@/lib/system-events", () => ({
  logSystemEvent: (...args: unknown[]) => logSystemEventMock(...args),
}));

async function loadRoute() {
  // Imported after env vars are set per-test and after vi.resetModules(),
  // since the route reads process.env.CRON_SECRET at request time (inside
  // the handler), not at module load time - but resetting modules between
  // tests keeps this robust regardless.
  return await import("@/app/api/cron/release-commissions/route");
}

function makeRequest(authHeader?: string) {
  const headers = new Headers();
  if (authHeader !== undefined) headers.set("authorization", authHeader);
  return new NextRequest("https://example.test/api/cron/release-commissions", {
    method: "GET",
    headers,
  });
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  rpcMock.mockReset();
  logSystemEventMock.mockReset();
  process.env = { ...ORIGINAL_ENV };
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("GET /api/cron/release-commissions", () => {
  it("fails closed with 503 when CRON_SECRET is not configured at all", async () => {
    delete process.env.CRON_SECRET;
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer anything"));

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("not configured");
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("rejects with 401 when the Authorization header is missing, even with CRON_SECRET configured", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    const { GET } = await loadRoute();

    const res = await GET(makeRequest(undefined));

    expect(res.status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("rejects with 401 when the bearer token does not match CRON_SECRET", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer wrong-value"));

    expect(res.status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("rejects a header missing the 'Bearer ' prefix, even if the raw value matches the secret", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    const { GET } = await loadRoute();

    // Guards against a loose comparison that would accept the secret alone.
    const res = await GET(makeRequest("test-secret-value"));

    expect(res.status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("is case-sensitive / exact-match on the bearer token (no trimming, no partial match)", async () => {
    process.env.CRON_SECRET = "Test-Secret-Value";
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer test-secret-value"));

    expect(res.status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("runs the release RPC and returns 200 with the released count on a correct bearer token", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    rpcMock.mockResolvedValue({ data: 3, error: null });
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer test-secret-value"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, released: 3 });
    expect(rpcMock).toHaveBeenCalledWith("release_available_commissions");
  });

  it("logs a success system event only when released > 0", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    rpcMock.mockResolvedValue({ data: 0, error: null });
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer test-secret-value"));

    expect(res.status).toBe(200);
    expect((await res.json()).released).toBe(0);
    expect(logSystemEventMock).not.toHaveBeenCalled();
  });

  it("logs a success system event when released > 0", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    rpcMock.mockResolvedValue({ data: 5, error: null });
    const { GET } = await loadRoute();

    await GET(makeRequest("Bearer test-secret-value"));

    expect(logSystemEventMock).toHaveBeenCalledWith(
      expect.anything(),
      "background_job_success",
      expect.any(String),
      expect.objectContaining({ context: { released_count: 5 } }),
    );
  });

  it("returns 500 and logs a failure system event when the RPC errors", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    rpcMock.mockResolvedValue({ data: null, error: new Error("db exploded") });
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer test-secret-value"));

    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
    expect(logSystemEventMock).toHaveBeenCalledWith(
      expect.anything(),
      "commission_release_failure",
      expect.any(String),
      expect.objectContaining({ context: { error: "db exploded" } }),
    );
  });

  it("returns 500 and does not throw when the RPC call itself rejects", async () => {
    process.env.CRON_SECRET = "test-secret-value";
    rpcMock.mockRejectedValue(new Error("network down"));
    const { GET } = await loadRoute();

    const res = await GET(makeRequest("Bearer test-secret-value"));

    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
  });
});
