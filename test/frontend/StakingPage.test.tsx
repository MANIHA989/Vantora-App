import { describe, it, expect, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import StakingPage from "@/app/dashboard/staking/page";

// Smoke test of the REAL page component (not mocked internals) against
// this environment's actual, real configuration: no NEXT_PUBLIC_STAKING_ADDRESS
// / NEXT_PUBLIC_VNT_TOKEN_ADDRESS are set here (nothing has been deployed
// anywhere), so `isDeployed` is genuinely false - this test confirms the
// page correctly shows the "not deployed yet" state rather than fake
// data, and does not crash, with no wallet extension present either.

describe("StakingPage (real component, real env - nothing deployed, no wallet)", () => {
  afterEach(() => {
    // @ts-expect-error cleanup
    delete window.ethereum;
  });

  it("renders the 'Not deployed yet' state and the no-wallet-extension prompt, without crashing", async () => {
    // @ts-expect-error ensure no wallet extension in this test
    delete window.ethereum;
    render(<StakingPage />);

    expect(screen.getByRole("heading", { name: "Staking" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Not deployed yet/i)).toBeInTheDocument());
    expect(screen.getByText(/No wallet extension detected/i)).toBeInTheDocument();
    expect(screen.getByText(/NEXT_PUBLIC_STAKING_ADDRESS/)).toBeInTheDocument();
    // Pool cards must NOT render when not deployed - no fake data shown.
    expect(screen.queryByText(/30-day lock/)).not.toBeInTheDocument();
  });
});
