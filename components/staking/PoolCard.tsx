'use client';

import { useCallback, useEffect, useState } from 'react';
import { Contract, formatUnits, parseUnits } from 'ethers';
import { explorerTxUrl } from '@/lib/web3/config';

type PoolMeta = { id: number; label: string; lockDurationSeconds: number };

type OnChainPool = {
  stakeToken: string;
  rewardToken: string;
  lockDuration: bigint;
  rewardRate: bigint;
  periodFinish: bigint;
  totalStaked: bigint;
};

type TxState = { label: string; hash: string | null; status: 'pending' | 'confirmed' | 'failed' } | null;

function formatSeconds(s: number) {
  if (s <= 0) return 'now';
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  const minutes = Math.floor((s % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

export default function PoolCard({
  pool,
  staking,
  token,
  walletAddress,
  tokenSymbol,
  tokenDecimals,
  onActivity,
}: {
  pool: PoolMeta;
  staking: Contract;
  token: Contract;
  walletAddress: string;
  tokenSymbol: string;
  tokenDecimals: number;
  onActivity: () => void;
}) {
  const [onChain, setOnChain] = useState<OnChainPool | null>(null);
  const [userAmount, setUserAmount] = useState<bigint>(0n);
  const [earned, setEarned] = useState<bigint>(0n);
  const [unlockAt, setUnlockAt] = useState<number>(0);
  const [walletBalance, setWalletBalance] = useState<bigint>(0n);
  const [allowance, setAllowance] = useState<bigint>(0n);
  const [amountInput, setAmountInput] = useState('');
  const [tx, setTx] = useState<TxState>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const refresh = useCallback(async () => {
    const [p, u, e, unlock, bal, allow] = await Promise.all([
      staking.pools(pool.id),
      staking.userInfo(pool.id, walletAddress),
      staking.earned(pool.id, walletAddress),
      staking.unlockTime(pool.id, walletAddress),
      token.balanceOf(walletAddress),
      token.allowance(walletAddress, await staking.getAddress()),
    ]);
    setOnChain({
      stakeToken: p.stakeToken,
      rewardToken: p.rewardToken,
      lockDuration: p.lockDuration,
      rewardRate: p.rewardRate,
      periodFinish: p.periodFinish,
      totalStaked: p.totalStaked,
    });
    setUserAmount(u.amount);
    setEarned(e);
    setUnlockAt(Number(unlock));
    setWalletBalance(bal);
    setAllowance(allow);
  }, [staking, token, pool.id, walletAddress]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  // Live-poll chain state every 15s so earned()/totalStaked stay current
  // without requiring a manual refresh.
  useEffect(() => {
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  const periodActive = onChain ? Number(onChain.periodFinish) > now : false;
  const dailyBudget = onChain ? (onChain.rewardRate * 86400n) : 0n;
  const userDailyShare = onChain && onChain.totalStaked > 0n
    ? (dailyBudget * userAmount) / onChain.totalStaked
    : 0n;
  const locked = unlockAt > now && userAmount > 0n;

  async function withSigner<T>(fn: (signer: any) => Promise<T>) {
    setError(null);
    // `staking.runner` is the BrowserProvider it was constructed with
    // (see useStakingContract), which itself exposes getSigner().
    const signer = await (staking.runner as any).getSigner();
    return fn(signer);
  }

  async function handleApproveAndStake() {
    try {
      let amount: bigint;
      try {
        amount = parseUnits(amountInput || '0', tokenDecimals);
      } catch {
        setError('Enter a valid amount.');
        return;
      }
      if (amount <= 0n) { setError('Enter an amount greater than zero.'); return; }
      if (amount > walletBalance) { setError('That is more than your wallet balance.'); return; }

      // The contract resets the lock timer on the WHOLE balance on every
      // stake() call, including top-ups - it does not start a separate
      // timer for just the new portion (see VantoraStaking.sol's own
      // NatSpec comment on `stake`, which asks for this to be made
      // explicit in the UI). If the user already has a stake here,
      // confirm before re-locking it all.
      if (userAmount > 0n) {
        const alreadyUnlocked = unlockAt <= now;
        const confirmed = window.confirm(
          alreadyUnlocked
            ? 'You already have a stake in this pool. Adding to it will re-lock your ENTIRE balance (existing + new) for the full lock period again, starting now. Continue?'
            : 'You already have a stake in this pool. Adding to it will restart the lock period for your ENTIRE balance (existing + new), not just the new amount. Continue?',
        );
        if (!confirmed) return;
      }

      await withSigner(async (signer) => {
        const stakingAddr = await staking.getAddress();
        if (allowance < amount) {
          setTx({ label: 'Approving', hash: null, status: 'pending' });
          const approveTx = await (token.connect(signer) as any).approve(stakingAddr, amount);
          setTx({ label: 'Approving', hash: approveTx.hash, status: 'pending' });
          await approveTx.wait();
          setTx({ label: 'Approving', hash: approveTx.hash, status: 'confirmed' });
        }
        setTx({ label: 'Staking', hash: null, status: 'pending' });
        const stakeTx = await (staking.connect(signer) as any).stake(pool.id, amount);
        setTx({ label: 'Staking', hash: stakeTx.hash, status: 'pending' });
        await stakeTx.wait();
        setTx({ label: 'Staking', hash: stakeTx.hash, status: 'confirmed' });
        setAmountInput('');
      });
      await refresh();
      onActivity();
    } catch (err: any) {
      setTx((t) => (t ? { ...t, status: 'failed' } : t));
      setError(err?.shortMessage || err?.message || 'Transaction failed.');
    }
  }

  async function handleWithdraw() {
    try {
      await withSigner(async (signer) => {
        setTx({ label: 'Withdrawing', hash: null, status: 'pending' });
        const wTx = await (staking.connect(signer) as any).withdraw(pool.id, userAmount);
        setTx({ label: 'Withdrawing', hash: wTx.hash, status: 'pending' });
        await wTx.wait();
        setTx({ label: 'Withdrawing', hash: wTx.hash, status: 'confirmed' });
      });
      await refresh();
      onActivity();
    } catch (err: any) {
      setTx((t) => (t ? { ...t, status: 'failed' } : t));
      setError(err?.shortMessage || err?.message || 'Transaction failed.');
    }
  }

  async function handleClaim() {
    try {
      await withSigner(async (signer) => {
        setTx({ label: 'Claiming reward', hash: null, status: 'pending' });
        const cTx = await (staking.connect(signer) as any).getReward(pool.id);
        setTx({ label: 'Claiming reward', hash: cTx.hash, status: 'pending' });
        await cTx.wait();
        setTx({ label: 'Claiming reward', hash: cTx.hash, status: 'confirmed' });
      });
      await refresh();
      onActivity();
    } catch (err: any) {
      setTx((t) => (t ? { ...t, status: 'failed' } : t));
      setError(err?.shortMessage || err?.message || 'Transaction failed.');
    }
  }

  return (
    <div className="card" style={{ gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <b>{pool.label}</b>
        <span className="small">{tokenSymbol} / {tokenSymbol}</span>
      </div>

      <div className="small">
        Pool reward budget: {onChain ? formatUnits(dailyBudget, tokenDecimals) : '…'} {tokenSymbol}/day total
        {!periodActive && <span className="form-error"> — reward period has ended; not currently funded</span>}
      </div>
      <p className="small" style={{ color: '#9A99A3' }}>
        Your share of that budget depends on your stake vs. everyone else's and changes as people stake or unstake.
        This is not a guaranteed or fixed personal return.
      </p>

      <div className="small">Total staked in pool: {onChain ? formatUnits(onChain.totalStaked, tokenDecimals) : '…'} {tokenSymbol}</div>

      <hr style={{ border: 'none', borderTop: '1px solid rgba(255,255,255,.12)', margin: '4px 0' }} />

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <div><span className="small">Your staked balance</span><br /><b>{formatUnits(userAmount, tokenDecimals)} {tokenSymbol}</b></div>
        <div><span className="small">Pending reward</span><br /><b>{formatUnits(earned, tokenDecimals)} {tokenSymbol}</b></div>
        <div>
          <span className="small">Estimated share rate</span><br />
          <b>{formatUnits(userDailyShare, tokenDecimals)} {tokenSymbol}/day</b>
        </div>
        {userAmount > 0n && (
          <div><span className="small">Unlocks in</span><br /><b>{formatSeconds(unlockAt - now)}</b></div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
        <input
          type="number"
          min="0"
          placeholder={`Amount (${tokenSymbol})`}
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value)}
          style={{ maxWidth: 160 }}
        />
        <button type="button" className="btn btn-primary" onClick={handleApproveAndStake} disabled={tx?.status === 'pending'}>
          Stake
        </button>
        <button type="button" className="btn btn-outline" onClick={handleWithdraw} disabled={locked || userAmount === 0n || tx?.status === 'pending'}>
          Unstake all
        </button>
        <button type="button" className="btn btn-gold" onClick={handleClaim} disabled={earned === 0n || tx?.status === 'pending'}>
          Claim reward
        </button>
      </div>

      <p className="small">Wallet balance: {formatUnits(walletBalance, tokenDecimals)} {tokenSymbol}</p>

      {tx && (
        <p className="small">
          {tx.label}: {tx.status === 'pending' ? 'pending…' : tx.status === 'confirmed' ? 'confirmed ✓' : 'failed'}
          {tx.hash && (
            <> — <a href={explorerTxUrl(tx.hash)} target="_blank" rel="noreferrer">view on Etherscan</a></>
          )}
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
