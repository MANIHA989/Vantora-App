'use client';

import type { WalletState } from '@/lib/web3/useWallet';

type Props = Pick<WalletState, 'address' | 'connecting' | 'error' | 'hasMetaMask' | 'isWrongNetwork'> & {
  onConnect: () => void;
  onSwitchNetwork: () => void;
};

export default function ConnectWalletButton({
  address, connecting, error, hasMetaMask, isWrongNetwork, onConnect, onSwitchNetwork,
}: Props) {
  if (!hasMetaMask) {
    return (
      <div className="form-error">
        No wallet extension detected.{' '}
        <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">Install MetaMask</a> to use staking.
      </div>
    );
  }

  if (!address) {
    return (
      <div>
        <button type="button" className="btn btn-primary" onClick={onConnect} disabled={connecting}>
          {connecting ? 'Connecting…' : 'Connect wallet'}
        </button>
        {error && <p className="form-error" style={{ marginTop: 8 }}>{error}</p>}
      </div>
    );
  }

  if (isWrongNetwork) {
    return (
      <div>
        <p className="form-error" style={{ marginBottom: 8 }}>
          Wrong network. This feature only works on the Sepolia testnet.
        </p>
        <button type="button" className="btn btn-outline" onClick={onSwitchNetwork}>Switch to Sepolia</button>
      </div>
    );
  }

  return (
    <p className="small">
      Connected: <code>{address.slice(0, 6)}…{address.slice(-4)}</code>
    </p>
  );
}
