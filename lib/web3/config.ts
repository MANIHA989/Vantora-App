// Network + contract configuration for the staking feature.
//
// Deliberately: there is NO hardcoded contract address anywhere in this
// file. Addresses come only from environment variables, which stay empty
// until someone actually runs `npm run deploy:sepolia` in /blockchain and
// pastes the real, resulting addresses into Vercel's env vars. Until
// then, `isDeployed` is false and the UI must show a "not deployed yet"
// state rather than any staking data.

export const SEPOLIA_CHAIN_ID = 11155111;
export const SEPOLIA_CHAIN_ID_HEX = '0xaa36a7';

export const SEPOLIA_PARAMS = {
  chainId: SEPOLIA_CHAIN_ID_HEX,
  chainName: 'Sepolia',
  nativeCurrency: { name: 'Sepolia ETH', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://rpc.sepolia.org'],
  blockExplorerUrls: ['https://sepolia.etherscan.io'],
};

export const STAKING_ADDRESS = process.env.NEXT_PUBLIC_STAKING_ADDRESS || '';
export const VNT_TOKEN_ADDRESS = process.env.NEXT_PUBLIC_VNT_TOKEN_ADDRESS || '';

export const isDeployed = Boolean(STAKING_ADDRESS && VNT_TOKEN_ADDRESS);

// Pool metadata that does not change after deployment (ids are assigned
// in the order addPool() was called in scripts/deploy.ts). Reward rate,
// total staked, and any user's balance/earned amount are NEVER read from
// here — those always come live from the chain.
export const POOLS = [
  { id: 0, label: '30-day lock', lockDurationSeconds: 30 * 24 * 60 * 60 },
  { id: 1, label: '90-day lock', lockDurationSeconds: 90 * 24 * 60 * 60 },
] as const;

export function explorerTxUrl(hash: string) {
  return `https://sepolia.etherscan.io/tx/${hash}`;
}

export function explorerAddressUrl(address: string) {
  return `https://sepolia.etherscan.io/address/${address}`;
}
