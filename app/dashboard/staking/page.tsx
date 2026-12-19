'use client';

import { useEffect, useState } from 'react';
import { useWallet } from '@/lib/web3/useWallet';
import { useStakingContract } from '@/lib/web3/useStakingContract';
import { isDeployed, POOLS, VNT_TOKEN_ADDRESS, STAKING_ADDRESS, explorerAddressUrl } from '@/lib/web3/config';
import ConnectWalletButton from '@/components/staking/ConnectWalletButton';
import PoolCard from '@/components/staking/PoolCard';
import TransactionHistory from '@/components/staking/TransactionHistory';

export default function StakingPage() {
  const wallet = useWallet();
  const { staking, token } = useStakingContract(wallet.address);
  const [tokenMeta, setTokenMeta] = useState<{ symbol: string; decimals: number } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!token) { setTokenMeta(null); return; }
    (async () => {
      const [symbol, decimals] = await Promise.all([token.symbol(), token.decimals()]);
      setTokenMeta({ symbol, decimals: Number(decimals) });
    })();
  }, [token]);

  return (
    <div className="stack-sm" style={{ gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 32 }}>Staking</h1>
        <p className="small" style={{ marginTop: 4 }}>
          Sepolia <b>testnet only</b> — VNT test tokens have no real-world value. Staking happens directly
          in a smart contract you interact with yourself; Vantora never holds or controls your tokens.
          Reward rates are fixed only for the currently funded period and are not a guaranteed return —
          see "pool reward budget" on each card below, which reflects exactly what the contract can actually pay out.
        </p>
      </div>

      <ConnectWalletButton
        address={wallet.address}
        connecting={wallet.connecting}
        error={wallet.error}
        hasMetaMask={wallet.hasMetaMask}
        isWrongNetwork={wallet.isWrongNetwork}
        onConnect={wallet.connect}
        onSwitchNetwork={wallet.switchToSepolia}
      />

      {!isDeployed && (
        <div className="card" style={{ background: 'rgba(242,183,5,.14)' }}>
          <b>Not deployed yet</b>
          <p className="small">
            No staking contract address is configured (<code>NEXT_PUBLIC_STAKING_ADDRESS</code> /{' '}
            <code>NEXT_PUBLIC_VNT_TOKEN_ADDRESS</code> are unset). Run{' '}
            <code>npm run deploy:sepolia</code> inside <code>/blockchain</code> to deploy the token and
            staking contract to Sepolia, then set those two environment variables to the deployed
            addresses. Nothing below will show real data until that's done.
          </p>
        </div>
      )}

      {isDeployed && wallet.address && !wallet.isWrongNetwork && staking && token && tokenMeta && (
        <>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: 16 }}>
            {POOLS.map((pool) => (
              <PoolCard
                key={pool.id}
                pool={pool}
                staking={staking}
                token={token}
                walletAddress={wallet.address!}
                tokenSymbol={tokenMeta.symbol}
                tokenDecimals={tokenMeta.decimals}
                onActivity={() => setRefreshKey((k) => k + 1)}
              />
            ))}
          </div>

          <div>
            <h2 style={{ fontSize: 20, marginBottom: 10 }}>Your staking history</h2>
            <TransactionHistory
              staking={staking}
              walletAddress={wallet.address}
              tokenSymbol={tokenMeta.symbol}
              tokenDecimals={tokenMeta.decimals}
              refreshKey={refreshKey}
            />
          </div>

          <p className="small">
            Contracts: token{' '}
            <a href={explorerAddressUrl(VNT_TOKEN_ADDRESS)} target="_blank" rel="noreferrer">{VNT_TOKEN_ADDRESS}</a>,
            staking{' '}
            <a href={explorerAddressUrl(STAKING_ADDRESS)} target="_blank" rel="noreferrer">{STAKING_ADDRESS}</a>.
            Verify both on Etherscan before trusting any number shown above.
          </p>
        </>
      )}
    </div>
  );
}
