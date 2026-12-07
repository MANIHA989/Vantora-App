# Vantora staking contracts (Sepolia testnet)

Real, non-custodial, on-chain staking: two Solidity contracts, deployed by
you, that the frontend talks to directly over MetaMask. Nothing in the
Next.js app fabricates a balance or a reward — every number the UI shows
comes from a view call or an event log on whatever contract address you
configure.

## What's here

- `contracts/VantoraToken.sol` — plain ERC-20 (VNT), owner-mintable, used
  as both the stake token and reward token for this testnet setup.
- `contracts/VantoraStaking.sol` — multi-pool staking contract using the
  standard Synthetix `StakingRewards` accumulator pattern: rewards accrue
  per-second per pool, from a fixed rate that's only ever set by the
  owner *funding* a period (pulling reward tokens into the contract), and
  capped by what's actually been funded — the contract can never pay out
  more than it holds.
- `test/Staking.test.ts` — covers stake accounting, proportional reward
  splitting, lock-period enforcement, owner-only admin functions, the
  pause/exit asymmetry (users can always exit even when staking is
  paused), and that the stake token can never be swept by
  `recoverERC20`.
- `scripts/deploy.ts` — deploys both contracts, creates a 30-day and a
  90-day pool, funds each with an initial reward period, and writes the
  real deployed addresses + ABI to `../lib/web3/deployed/<chainId>.json`.

## Why this design (security notes)

- **Non-custodial by construction**: `stake()` only ever pulls tokens
  from the caller into the contract; `withdraw()`/`exit()` only ever
  sends a caller's own recorded balance back to that same caller. There
  is no owner function that moves a user's staked principal anywhere.
- **Reentrancy**: every state-changing user function is `nonReentrant`
  (OpenZeppelin `ReentrancyGuard`), and state is updated before any
  external token transfer (checks-effects-interactions).
- **SafeERC20**: all transfers use OpenZeppelin's `SafeERC20`, so a
  non-standard ERC-20 that doesn't return `bool` on `transfer` can't
  silently "succeed" while doing nothing.
- **Reward funding, not reward fabrication**: `notifyRewardAmount` is the
  *only* way rewardRate changes, and it requires the owner to actually
  transfer `rewardAmount` of the reward token into the contract first.
  If a pool's funded period ends and nobody refunds it, `rewardPerToken`
  simply stops accruing past `periodFinish` — it does not promise, and
  cannot pay, a return that wasn't funded.
- **Pause only blocks new deposits**: `pause()` stops `stake()`, but
  never `withdraw()`, `getReward()`, or `exit()` — the owner can never
  freeze a user out of their own funds or earned rewards.
- **`recoverERC20` cannot touch stake tokens**: it explicitly reverts if
  asked to sweep any token currently configured as a pool's stake token,
  so it can't be repurposed to drain deposits even by the owner.
- **Known limitation, by design, documented in the contract**:
  topping up an existing stake resets the lock timer for the *whole*
  balance, not just the new portion. Surface this to users before they
  top up an unlocked-soon position.

## What I have NOT done (and can't, from this sandbox)

This sandbox has no network access, so none of the following has been
run here — you (or a session with network access) need to:

1. **Install dependencies**: `cd blockchain && npm install`
2. **Compile**: `npm run compile`
3. **Run the test suite**: `npm test` — please actually run this before
   deploying anywhere real; I wrote the tests but have not executed them.
4. **Get Sepolia ETH** for a deployer wallet from a faucet (e.g.
   https://sepoliafaucet.com).
5. **Configure `.env`** (copy `.env.example`) with a Sepolia RPC URL
   (Alchemy/Infura free tier) and a **throwaway testnet-only** private
   key — never a key holding real funds.
6. **Deploy**: `npm run deploy:sepolia`. This prints the deployed
   addresses and writes them to `../lib/web3/deployed/11155111.json`.
7. **Verify on Etherscan** (optional but recommended, commands are
   printed by the deploy script) so anyone — including your client's
   users — can read the exact deployed source, not just trust the ABI.
8. **Set two env vars in Vercel** (Project Settings → Environment
   Variables) so the frontend knows where to find the contracts:
   - `NEXT_PUBLIC_STAKING_ADDRESS`
   - `NEXT_PUBLIC_VNT_TOKEN_ADDRESS`
9. **Mint/distribute test VNT** to test accounts via `token.mint(...)`
   (owner-only) so there's something to stake with in a demo.

Until step 8 is done, the `/dashboard/staking` page in the app shows an
explicit "not deployed yet" notice instead of any staking UI — it does
not fall back to fake data.

## Before any mainnet deployment

- Get the contracts professionally audited. This code follows a
  well-known, widely audited pattern, but a fresh deployment of
  unaudited code holding real user funds is a different risk profile
  than a testnet demo.
- Decide `VantoraToken.mint`'s fate: either remove it (fixed supply) or
  put it behind a timelock/multisig — an arbitrarily mintable token
  backing a staking product is a centralization risk users should be
  able to see and price in.
- Replace the single EOA deployer/owner with a multisig (e.g. Safe) for
  all owner-only functions (`addPool`, `notifyRewardAmount`, `pause`,
  `recoverERC20`).
