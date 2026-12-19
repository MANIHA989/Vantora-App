import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import ConnectWalletButton from "@/components/staking/ConnectWalletButton";

// Covers the "disconnected wallet" and related connection-state cases
// from the user's test request, without any real browser extension or
// wallet - every prop here is exactly what useWallet() would produce in
// each real-world state.

describe("ConnectWalletButton (mocked wallet states)", () => {
  it("DISCONNECTED / no wallet extension at all: shows install prompt, not a connect button", () => {
    render(
      <ConnectWalletButton
        address={null}
        connecting={false}
        error={null}
        hasMetaMask={false}
        isWrongNetwork={false}
        onConnect={vi.fn()}
        onSwitchNetwork={vi.fn()}
      />,
    );
    expect(screen.getByText(/No wallet extension detected/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Install MetaMask/i })).toHaveAttribute(
      "href",
      "https://metamask.io/download/",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("DISCONNECTED / wallet extension present but not connected: shows a Connect button that calls onConnect", () => {
    const onConnect = vi.fn();
    render(
      <ConnectWalletButton
        address={null}
        connecting={false}
        error={null}
        hasMetaMask={true}
        isWrongNetwork={false}
        onConnect={onConnect}
        onSwitchNetwork={vi.fn()}
      />,
    );
    const btn = screen.getByRole("button", { name: /Connect wallet/i });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("CONNECTING: button is disabled and shows a connecting label", () => {
    render(
      <ConnectWalletButton
        address={null}
        connecting={true}
        error={null}
        hasMetaMask={true}
        isWrongNetwork={false}
        onConnect={vi.fn()}
        onSwitchNetwork={vi.fn()}
      />,
    );
    const btn = screen.getByRole("button", { name: /Connecting…/i });
    expect(btn).toBeDisabled();
  });

  it("CONNECTION REJECTED by the wallet: shows the error message returned by the wallet", () => {
    render(
      <ConnectWalletButton
        address={null}
        connecting={false}
        error="User rejected the request."
        hasMetaMask={true}
        isWrongNetwork={false}
        onConnect={vi.fn()}
        onSwitchNetwork={vi.fn()}
      />,
    );
    expect(screen.getByText("User rejected the request.")).toBeInTheDocument();
  });

  it("WRONG NETWORK: shows a network warning and a Switch button, not the address", () => {
    const onSwitchNetwork = vi.fn();
    render(
      <ConnectWalletButton
        address="0x1234567890123456789012345678901234567890"
        connecting={false}
        error={null}
        hasMetaMask={true}
        isWrongNetwork={true}
        onConnect={vi.fn()}
        onSwitchNetwork={onSwitchNetwork}
      />,
    );
    expect(screen.getByText(/Wrong network/i)).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /Switch to Sepolia/i });
    fireEvent.click(btn);
    expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
  });

  it("CONNECTED on the right network: shows the truncated address, nothing else", () => {
    render(
      <ConnectWalletButton
        address="0x1234567890123456789012345678901234567890"
        connecting={false}
        error={null}
        hasMetaMask={true}
        isWrongNetwork={false}
        onConnect={vi.fn()}
        onSwitchNetwork={vi.fn()}
      />,
    );
    expect(screen.getByText(/0x1234…7890/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
