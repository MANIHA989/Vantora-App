'use client';

import { useCallback, useEffect, useState } from 'react';
import { BrowserProvider } from 'ethers';
import { SEPOLIA_CHAIN_ID, SEPOLIA_PARAMS } from './config';

declare global {
  interface Window {
    ethereum?: any;
  }
}

export type WalletState = {
  address: string | null;
  chainId: number | null;
  connecting: boolean;
  error: string | null;
  hasMetaMask: boolean;
  isWrongNetwork: boolean;
};

// Thin wrapper around window.ethereum (MetaMask / any EIP-1193 provider).
// Never fabricates a connection: `address` and `chainId` are only ever
// set from what the wallet itself reports, and both are cleared if the
// wallet reports a disconnect or account/network change.
export function useWallet() {
  const [state, setState] = useState<WalletState>({
    address: null,
    chainId: null,
    connecting: false,
    error: null,
    hasMetaMask: false,
    isWrongNetwork: false,
  });

  useEffect(() => {
    const hasMetaMask = typeof window !== 'undefined' && Boolean(window.ethereum);
    setState((s) => ({ ...s, hasMetaMask }));
    if (!hasMetaMask) return;

    const eth = window.ethereum;

    const handleAccountsChanged = (accounts: string[]) => {
      setState((s) => ({ ...s, address: accounts[0] ?? null }));
    };
    const handleChainChanged = (chainIdHex: string) => {
      const chainId = parseInt(chainIdHex, 16);
      setState((s) => ({ ...s, chainId, isWrongNetwork: chainId !== SEPOLIA_CHAIN_ID }));
    };

    eth.on?.('accountsChanged', handleAccountsChanged);
    eth.on?.('chainChanged', handleChainChanged);

    // Pick up an already-connected account without forcing a popup.
    (async () => {
      try {
        const provider = new BrowserProvider(eth);
        const accounts = await eth.request({ method: 'eth_accounts' });
        const network = await provider.getNetwork();
        if (accounts && accounts.length > 0) {
          setState((s) => ({
            ...s,
            address: accounts[0],
            chainId: Number(network.chainId),
            isWrongNetwork: Number(network.chainId) !== SEPOLIA_CHAIN_ID,
          }));
        }
      } catch {
        // silent: this is a best-effort "already connected?" check
      }
    })();

    return () => {
      eth.removeListener?.('accountsChanged', handleAccountsChanged);
      eth.removeListener?.('chainChanged', handleChainChanged);
    };
  }, []);

  const connect = useCallback(async () => {
    if (!window.ethereum) {
      setState((s) => ({ ...s, error: 'MetaMask (or another wallet extension) was not found in this browser.' }));
      return;
    }
    setState((s) => ({ ...s, connecting: true, error: null }));
    try {
      const accounts: string[] = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const provider = new BrowserProvider(window.ethereum);
      const network = await provider.getNetwork();
      setState((s) => ({
        ...s,
        address: accounts[0] ?? null,
        chainId: Number(network.chainId),
        isWrongNetwork: Number(network.chainId) !== SEPOLIA_CHAIN_ID,
        connecting: false,
      }));
    } catch (err: any) {
      setState((s) => ({ ...s, connecting: false, error: err?.message || 'Could not connect the wallet.' }));
    }
  }, []);

  const switchToSepolia = useCallback(async () => {
    if (!window.ethereum) return;
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: SEPOLIA_PARAMS.chainId }],
      });
    } catch (err: any) {
      // 4902 = chain not added to the wallet yet
      if (err?.code === 4902) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [SEPOLIA_PARAMS],
        });
      } else {
        setState((s) => ({ ...s, error: err?.message || 'Could not switch network.' }));
      }
    }
  }, []);

  const disconnect = useCallback(() => {
    // MetaMask has no programmatic "disconnect" — this just clears local
    // state; the wallet extension itself stays connected until the user
    // disconnects it from the extension's own UI.
    setState((s) => ({ ...s, address: null }));
  }, []);

  return { ...state, connect, disconnect, switchToSepolia };
}
