import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { parseUnits } from "ethers";
import TransactionHistory from "@/components/staking/TransactionHistory";

const WALLET = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function makeStaking(events: { staked?: any[]; withdrawn?: any[]; claimed?: any[] }) {
  return {
    filters: {
      Staked: vi.fn(() => "STAKED_FILTER"),
      Withdrawn: vi.fn(() => "WITHDRAWN_FILTER"),
      RewardPaid: vi.fn(() => "REWARDPAID_FILTER"),
    },
    queryFilter: vi.fn(async (filter: string) => {
      if (filter === "STAKED_FILTER") return events.staked ?? [];
      if (filter === "WITHDRAWN_FILTER") return events.withdrawn ?? [];
      if (filter === "REWARDPAID_FILTER") return events.claimed ?? [];
      return [];
    }),
  } as any;
}

describe("TransactionHistory (mocked chain event logs)", () => {
  it("EMPTY: shows a friendly empty state when the wallet has no history", async () => {
    const staking = makeStaking({});
    render(
      <TransactionHistory staking={staking} walletAddress={WALLET} tokenSymbol="VNT" tokenDecimals={18} refreshKey={0} />,
    );
    await waitFor(() => expect(screen.getByText(/No staking transactions yet/i)).toBeInTheDocument());
  });

  it("POPULATED: renders staked/withdrawn/claimed rows sorted newest first, with Etherscan links", async () => {
    const staking = makeStaking({
      staked: [{ args: { poolId: 0n, amount: parseUnits("100", 18) }, transactionHash: "0xaaa", blockNumber: 10 }],
      withdrawn: [{ args: { poolId: 0n, amount: parseUnits("100", 18) }, transactionHash: "0xbbb", blockNumber: 20 }],
      claimed: [{ args: { poolId: 0n, reward: parseUnits("5", 18) }, transactionHash: "0xccc", blockNumber: 15 }],
    });
    render(
      <TransactionHistory staking={staking} walletAddress={WALLET} tokenSymbol="VNT" tokenDecimals={18} refreshKey={0} />,
    );

    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(4)); // header + 3 rows

    const rows = screen.getAllByRole("row").slice(1); // drop header
    // Sorted newest block first: Withdrawn(20) > Claimed(15) > Staked(10)
    expect(rows[0]).toHaveTextContent("Withdrawn");
    expect(rows[1]).toHaveTextContent("Claimed reward");
    expect(rows[2]).toHaveTextContent("Staked");

    const link = screen.getByRole("link", { name: /0xaaa/i });
    expect(link).toHaveAttribute("href", expect.stringContaining("0xaaa"));
  });

  it("ERROR: a chain read failure (e.g. RPC down) shows an error, not a silent empty table", async () => {
    const staking = {
      filters: { Staked: vi.fn(() => "F"), Withdrawn: vi.fn(() => "F"), RewardPaid: vi.fn(() => "F") },
      queryFilter: vi.fn(async () => {
        throw new Error("could not detect network");
      }),
    } as any;

    render(
      <TransactionHistory staking={staking} walletAddress={WALLET} tokenSymbol="VNT" tokenDecimals={18} refreshKey={0} />,
    );
    await waitFor(() => expect(screen.getByText(/could not detect network/i)).toBeInTheDocument());
  });
});
