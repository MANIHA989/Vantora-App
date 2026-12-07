'use client';

import { useEffect, useState } from 'react';
import type { Contract } from 'ethers';
import { formatUnits } from 'ethers';
import { explorerTxUrl } from '@/lib/web3/config';

type Row = {
  type: 'Staked' | 'Withdrawn' | 'RewardPaid';
  poolId: number;
  amount: bigint;
  txHash: string;
  blockNumber: number;
};

// Pulls the user's actual staking history straight from chain logs —
// this is never a locally-kept list, so it survives clearing local
// storage, switching devices, or using a different browser: whatever the
// chain actually recorded is what's shown.
export default function TransactionHistory({
  staking, walletAddress, tokenSymbol, tokenDecimals, refreshKey,
}: {
  staking: Contract;
  walletAddress: string;
  tokenSymbol: string;
  tokenDecimals: number;
  refreshKey: number;
}) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const filters = [
          staking.filters.Staked(null, walletAddress),
          staking.filters.Withdrawn(null, walletAddress),
          staking.filters.RewardPaid(null, walletAddress),
        ];
        const [staked, withdrawn, claimed] = await Promise.all(
          filters.map((f) => staking.queryFilter(f))
        );

        const toRow = (type: Row['type']) => (ev: any): Row => ({
          type,
          poolId: Number(ev.args.poolId),
          amount: ev.args.amount ?? ev.args.reward,
          txHash: ev.transactionHash,
          blockNumber: ev.blockNumber,
        });

        const all = [
          ...staked.map(toRow('Staked')),
          ...withdrawn.map(toRow('Withdrawn')),
          ...claimed.map(toRow('RewardPaid')),
        ].sort((a, b) => b.blockNumber - a.blockNumber);

        if (!cancelled) setRows(all);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Could not load transaction history from the chain.');
      }
    })();
    return () => { cancelled = true; };
  }, [staking, walletAddress, refreshKey]);

  if (error) return <p className="form-error">{error}</p>;
  if (rows === null) return <p className="small">Loading on-chain history…</p>;
  if (rows.length === 0) return <p className="muted">No staking transactions yet for this wallet.</p>;

  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th scope="col">Pool</th>
            <th scope="col">Amount</th>
            <th scope="col">Transaction</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.txHash + r.type}>
              <td>{r.type === 'RewardPaid' ? 'Claimed reward' : r.type}</td>
              <td>Pool {r.poolId}</td>
              <td>{formatUnits(r.amount, tokenDecimals)} {tokenSymbol}</td>
              <td>
                <a href={explorerTxUrl(r.txHash)} target="_blank" rel="noreferrer">
                  {r.txHash.slice(0, 10)}…
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
