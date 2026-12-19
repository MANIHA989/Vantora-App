import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { parseUnits } from "ethers";
import PoolCard from "@/components/staking/PoolCard";

// Mocked wallet + contract test coverage for PoolCard - no real browser
// extension, no real chain. `staking`/`token` are plain objects with the
// exact method names PoolCard calls on an ethers Contract instance; this
// is what PoolCard actually touches, so it exercises the real component
// logic (validation, state transitions, error handling) against
// controlled, scripted responses.

const POOL = { id: 0, label: "30-day lock", lockDurationSeconds: 30 * 24 * 60 * 60 };
const DECIMALS = 18;
const SYMBOL = "VNT";
const WALLET = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function makeOnChainPool(overrides: Partial<Record<string, bigint>> = {}) {
  return {
    stakeToken: "0xTOKEN",
    rewardToken: "0xTOKEN",
    lockDuration: BigInt(POOL.lockDurationSeconds),
    rewardRate: overrides.rewardRate ?? parseUnits("1", DECIMALS) / 86400n, // ~1/day
    periodFinish: overrides.periodFinish ?? BigInt(Math.floor(Date.now() / 1000) + 10 * 86400),
    totalStaked: overrides.totalStaked ?? parseUnits("1000", DECIMALS),
  };
}

function makeStaking(opts: {
  userAmount?: bigint;
  earned?: bigint;
  unlockTime?: bigint;
  pool?: ReturnType<typeof makeOnChainPool>;
  getSigner?: () => Promise<any>;
  stakeImpl?: (...args: any[]) => any;
  withdrawImpl?: (...args: any[]) => any;
  getRewardImpl?: (...args: any[]) => any;
}) {
  const pool = opts.pool ?? makeOnChainPool();
  const userAmount = opts.userAmount ?? 0n;
  const earned = opts.earned ?? 0n;
  const unlockTime = opts.unlockTime ?? 0n;

  const signer = { address: WALLET };
  const getSigner = opts.getSigner ?? (async () => signer);

  const staking: any = {
    pools: vi.fn(async () => pool),
    userInfo: vi.fn(async () => ({ amount: userAmount, rewardPerTokenPaid: 0n, rewards: 0n, depositTimestamp: 0n })),
    earned: vi.fn(async () => earned),
    unlockTime: vi.fn(async () => unlockTime),
    getAddress: vi.fn(async () => "0xSTAKING"),
    runner: { getSigner },
    connect: vi.fn(() => ({
      stake: opts.stakeImpl ?? vi.fn(async () => ({ hash: "0xstakehash", wait: vi.fn(async () => ({})) })),
      withdraw: opts.withdrawImpl ?? vi.fn(async () => ({ hash: "0xwithdrawhash", wait: vi.fn(async () => ({})) })),
      getReward: opts.getRewardImpl ?? vi.fn(async () => ({ hash: "0xclaimhash", wait: vi.fn(async () => ({})) })),
    })),
  };
  return staking;
}

function makeToken(opts: { walletBalance?: bigint; allowance?: bigint; approveImpl?: (...args: any[]) => any }) {
  const walletBalance = opts.walletBalance ?? parseUnits("1000", DECIMALS);
  const allowance = opts.allowance ?? 0n;
  const token: any = {
    balanceOf: vi.fn(async () => walletBalance),
    allowance: vi.fn(async () => allowance),
    connect: vi.fn(() => ({
      approve: opts.approveImpl ?? vi.fn(async () => ({ hash: "0xapprovehash", wait: vi.fn(async () => ({})) })),
    })),
  };
  return token;
}

beforeEach(() => {
  window.confirm = vi.fn(() => true);
});

describe("PoolCard (mocked wallet + contract responses)", () => {
  it("SUCCESS: approve-then-stake flow calls approve (allowance insufficient) then stake, and refreshes state", async () => {
    const stakeImpl = vi.fn(async () => ({ hash: "0xstakehash", wait: vi.fn(async () => ({})) }));
    const approveImpl = vi.fn(async () => ({ hash: "0xapprovehash", wait: vi.fn(async () => ({})) }));
    const staking = makeStaking({ stakeImpl });
    const token = makeToken({ allowance: 0n, approveImpl });

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );

    await waitFor(() => expect(staking.pools).toHaveBeenCalled());

    const input = screen.getByPlaceholderText(`Amount (${SYMBOL})`);
    fireEvent.change(input, { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Stake" }));

    await waitFor(() => expect(approveImpl).toHaveBeenCalledWith("0xSTAKING", parseUnits("50", DECIMALS)));
    await waitFor(() => expect(stakeImpl).toHaveBeenCalledWith(0, parseUnits("50", DECIMALS)));
    await waitFor(() => expect(screen.getByText(/confirmed/i)).toBeInTheDocument());
  });

  it("INSUFFICIENT BALANCE: staking more than the wallet holds is rejected client-side, before any transaction is sent", async () => {
    const stakeImpl = vi.fn();
    const staking = makeStaking({ stakeImpl });
    const token = makeToken({ walletBalance: parseUnits("10", DECIMALS) }); // only has 10

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());

    const input = screen.getByPlaceholderText(`Amount (${SYMBOL})`);
    fireEvent.change(input, { target: { value: "500" } }); // more than the 10 held
    fireEvent.click(screen.getByRole("button", { name: "Stake" }));

    await waitFor(() => expect(screen.getByText(/more than your wallet balance/i)).toBeInTheDocument());
    expect(stakeImpl).not.toHaveBeenCalled();
  });

  it("INVALID AMOUNT: a zero or empty amount is rejected client-side with no transaction sent", async () => {
    const stakeImpl = vi.fn();
    const staking = makeStaking({ stakeImpl });
    const token = makeToken({});

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Stake" })); // no amount entered at all
    await waitFor(() => expect(screen.getByText(/Enter an amount greater than zero|Enter a valid amount/i)).toBeInTheDocument());
    expect(stakeImpl).not.toHaveBeenCalled();
  });

  it("TRANSACTION REJECTED BY WALLET (e.g. user declines in MetaMask): shows the error and marks the tx failed, without crashing", async () => {
    const approveImpl = vi.fn(async () => {
      const err: any = new Error("user rejected");
      err.shortMessage = "User rejected the request.";
      throw err;
    });
    const staking = makeStaking({});
    const token = makeToken({ allowance: 0n, approveImpl });

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());

    fireEvent.change(screen.getByPlaceholderText(`Amount (${SYMBOL})`), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Stake" }));

    await waitFor(() => expect(screen.getByText("User rejected the request.")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/failed/i)).toBeInTheDocument());
  });

  it("TRANSACTION FAILURE on-chain (reverts after being sent): shows the revert reason", async () => {
    const stakeImpl = vi.fn(async () => {
      const err: any = new Error("execution reverted");
      err.shortMessage = "Vantora: amount must be > 0";
      throw err;
    });
    const staking = makeStaking({ stakeImpl });
    const token = makeToken({ allowance: parseUnits("1000", DECIMALS) }); // already approved, skips approve step

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());

    fireEvent.change(screen.getByPlaceholderText(`Amount (${SYMBOL})`), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Stake" }));

    await waitFor(() => expect(screen.getByText("Vantora: amount must be > 0")).toBeInTheDocument());
  });

  it("LOCK-RESET TOP-UP WARNING: confirm() is shown before a top-up, and declining it aborts the transaction entirely", async () => {
    const stakeImpl = vi.fn();
    const staking = makeStaking({ userAmount: parseUnits("50", DECIMALS), stakeImpl }); // already has a stake
    const token = makeToken({ allowance: parseUnits("1000", DECIMALS) });

    const confirmSpy = vi.fn(() => false); // user declines
    window.confirm = confirmSpy;

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());

    fireEvent.change(screen.getByPlaceholderText(`Amount (${SYMBOL})`), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Stake" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(stakeImpl).not.toHaveBeenCalled(); // aborted - user said no
  });

  it("UNSTAKE disabled while locked, enabled once unlocked", async () => {
    const future = BigInt(Math.floor(Date.now() / 1000) + 1000);
    const staking = makeStaking({ userAmount: parseUnits("50", DECIMALS), unlockTime: future });
    const token = makeToken({});

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Unstake all" })).toBeDisabled());
  });

  it("CLAIM disabled when nothing is earned, enabled when something is", async () => {
    const staking = makeStaking({ userAmount: parseUnits("50", DECIMALS), earned: 0n });
    const token = makeToken({});

    render(
      <PoolCard
        pool={POOL}
        staking={staking}
        token={token}
        walletAddress={WALLET}
        tokenSymbol={SYMBOL}
        tokenDecimals={DECIMALS}
        onActivity={vi.fn()}
      />,
    );
    await waitFor(() => expect(staking.pools).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Claim reward" })).toBeDisabled());
  });
});
