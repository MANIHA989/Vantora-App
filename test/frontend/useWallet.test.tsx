import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useWallet } from "@/lib/web3/useWallet";

// Simulates a real EIP-1193 wallet provider (what MetaMask injects as
// window.ethereum) without any actual browser extension, to exercise
// useWallet's real connect/disconnect/network-switch logic end to end.

function makeMockProvider(overrides: Partial<any> = {}) {
  const listeners: Record<string, Function[]> = {};
  return {
    request: vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return overrides.initialAccounts ?? [];
      if (method === "eth_requestAccounts") {
        if (overrides.rejectConnect) {
          const err: any = new Error("User rejected the request.");
          err.message = "User rejected the request.";
          throw err;
        }
        return overrides.connectAccounts ?? ["0xCONNECTED0000000000000000000000000000001"];
      }
      if (method === "wallet_switchEthereumChain") {
        if (overrides.switchFails) {
          const err: any = new Error("switch failed");
          err.code = overrides.switchErrorCode ?? 4902;
          throw err;
        }
        return null;
      }
      if (method === "wallet_addEthereumChain") return null;
      return null;
    }),
    on: vi.fn((event: string, cb: Function) => {
      listeners[event] = listeners[event] || [];
      listeners[event].push(cb);
    }),
    removeListener: vi.fn(),
    _emit: (event: string, ...args: any[]) => {
      (listeners[event] || []).forEach((cb) => cb(...args));
    },
    getNetworkCallCount: 0,
  };
}

// ethers' BrowserProvider.getNetwork() calls provider.request under the
// hood (eth_chainId); stub a minimal chain id response too.
function withChainId(provider: any, chainIdHex: string) {
  const origRequest = provider.request;
  provider.request = vi.fn(async (args: { method: string }) => {
    if (args.method === "eth_chainId") return chainIdHex;
    return origRequest(args);
  });
  return provider;
}

describe("useWallet (mocked EIP-1193 provider, no real wallet)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    // @ts-expect-error cleanup
    delete window.ethereum;
  });

  it("DISCONNECTED: no window.ethereum at all - hasMetaMask is false, no auto-connect attempted", async () => {
    // @ts-expect-error intentional for this test
    delete window.ethereum;
    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(false));
    expect(result.current.address).toBeNull();
  });

  it("DISCONNECTED but extension present: does not auto-populate an address when eth_accounts returns empty", async () => {
    const provider = withChainId(makeMockProvider({ initialAccounts: [] }), "0xaa36a7");
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(true));
    expect(result.current.address).toBeNull();
  });

  it("ALREADY CONNECTED on load: picks up an existing eth_accounts connection without prompting", async () => {
    const provider = withChainId(
      makeMockProvider({ initialAccounts: ["0xEXISTING000000000000000000000000000001"] }),
      "0xaa36a7",
    );
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.address).toBe("0xEXISTING000000000000000000000000000001"));
    expect(result.current.isWrongNetwork).toBe(false);
  });

  it("SUCCESS: connect() requests accounts and sets address + chainId", async () => {
    const provider = withChainId(
      makeMockProvider({ connectAccounts: ["0xCONNECTED0000000000000000000000000000001"] }),
      "0xaa36a7",
    );
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(true));

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.address).toBe("0xCONNECTED0000000000000000000000000000001");
    expect(result.current.connecting).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("REJECTION: user declines the connect prompt - error is surfaced, address stays null", async () => {
    const provider = withChainId(makeMockProvider({ rejectConnect: true }), "0xaa36a7");
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(true));

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.address).toBeNull();
    expect(result.current.error).toMatch(/rejected/i);
    expect(result.current.connecting).toBe(false);
  });

  it("WRONG NETWORK: connecting on a non-Sepolia chain sets isWrongNetwork", async () => {
    const provider = withChainId(
      makeMockProvider({ connectAccounts: ["0xCONNECTED0000000000000000000000000000001"] }),
      "0x1", // mainnet, not Sepolia
    );
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(true));
    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.isWrongNetwork).toBe(true);
  });

  it("ACCOUNT CHANGE event: switching accounts in the wallet updates address live", async () => {
    const provider = withChainId(makeMockProvider({ initialAccounts: [] }), "0xaa36a7");
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(true));

    act(() => {
      provider._emit("accountsChanged", ["0xNEWACCOUNT00000000000000000000000000001"]);
    });
    expect(result.current.address).toBe("0xNEWACCOUNT00000000000000000000000000001");

    act(() => {
      provider._emit("accountsChanged", []); // wallet disconnected/locked
    });
    expect(result.current.address).toBeNull();
  });

  it("DISCONNECT: clears local address state (cannot force-disconnect the extension itself, by design)", async () => {
    const provider = withChainId(
      makeMockProvider({ connectAccounts: ["0xCONNECTED0000000000000000000000000000001"] }),
      "0xaa36a7",
    );
    (window as any).ethereum = provider;

    const { result } = renderHook(() => useWallet());
    await act(async () => {
      await result.current.connect();
    });
    expect(result.current.address).not.toBeNull();

    act(() => {
      result.current.disconnect();
    });
    expect(result.current.address).toBeNull();
  });

  it("switchToSepolia: adds the chain when the wallet reports it's unknown (error code 4902)", async () => {
    const provider = withChainId(makeMockProvider({ switchFails: true, switchErrorCode: 4902 }), "0x1");
    (window as any).ethereum = provider;
    const { result } = renderHook(() => useWallet());
    await waitFor(() => expect(result.current.hasMetaMask).toBe(true));

    await act(async () => {
      await result.current.switchToSepolia();
    });

    expect(provider.request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "wallet_addEthereumChain" }),
    );
  });
});
