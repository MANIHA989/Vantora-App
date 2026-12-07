'use client';

import { useMemo } from 'react';
import { BrowserProvider, Contract } from 'ethers';
import { VANTORA_STAKING_ABI, VANTORA_TOKEN_ABI } from './abi';
import { STAKING_ADDRESS, VNT_TOKEN_ADDRESS, isDeployed } from './config';

// Builds ethers Contract instances bound to the connected wallet's
// signer. Returns nulls when there's no wallet connected yet, or when
// no deployment address is configured — callers must check both before
// calling any mutating method, so the UI never silently no-ops.
export function useStakingContract(walletAddress: string | null) {
  return useMemo(() => {
    if (!isDeployed || typeof window === 'undefined' || !window.ethereum || !walletAddress) {
      return { staking: null, token: null, provider: null };
    }
    const provider = new BrowserProvider(window.ethereum);
    // Note: these are created synchronously against the injected
    // provider; getSigner() is awaited by each caller at call time
    // (ethers v6 Contract can be connected lazily via .connect(signer)).
    const staking = new Contract(STAKING_ADDRESS, VANTORA_STAKING_ABI, provider);
    const token = new Contract(VNT_TOKEN_ADDRESS, VANTORA_TOKEN_ABI, provider);
    return { staking, token, provider };
  }, [walletAddress]);
}
