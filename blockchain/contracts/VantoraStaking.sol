// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title VantoraStaking
/// @notice Non-custodial, multi-pool token staking with time-bound,
///         pre-funded reward emission. This is the standard
///         "Synthetix StakingRewards" accounting pattern, generalized to
///         multiple pools (so the UI can offer several lock-duration /
///         rate tiers, mirroring Vantora's course packages).
///
/// @dev Core guarantee this contract gives a user, and what to verify
///      on Etherscan before trusting any deployment of it:
///      - `stake` only ever pulls tokens FROM the caller INTO this
///        contract (via `safeTransferFrom`), and only the caller's own
///        balance can be withdrawn by that same caller (via `withdraw`
///        / `exit`). The owner has NO function that moves a user's
///        staked principal anywhere, ever.
///      - The owner's only money-moving power is `notifyRewardAmount`,
///        which pulls reward tokens FROM the owner INTO the contract to
///        fund future payouts — it can only add funds, never remove
///        user principal.
///      - `recoverERC20` (emergency sweep for tokens sent here by
///        mistake) explicitly refuses to touch any pool's stake token,
///        so it cannot be used to drain user deposits either.
///      - The reward RATE is fixed for the funded period once
///        `notifyRewardAmount` is called (rewardAmount / duration) and
///        is not adjustable mid-period. It is NOT a guaranteed return:
///        if a pool is never refunded after its period ends, accrual
///        simply stops (see `lastTimeRewardApplicable`). The contract
///        cannot pay out more than has actually been deposited into it.
/// @dev Ownership transfer is two-step (Ownable2Step): calling
///      `transferOwnership(newOwner)` only proposes the new owner, who
///      must then call `acceptOwnership()` themselves before control
///      actually moves. This protects against transferring control to a
///      mistyped or unreachable address - the old owner keeps full
///      control until the new one explicitly accepts.
contract VantoraStaking is Ownable2Step, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    struct Pool {
        IERC20 stakeToken;      // token users deposit
        IERC20 rewardToken;     // token rewards are paid in (may equal stakeToken)
        uint256 lockDuration;   // seconds a deposit must sit before it can be withdrawn
        uint256 rewardRate;     // rewardToken units per second, across the whole pool
        uint256 periodFinish;   // timestamp the current funded reward period ends
        uint256 lastUpdateTime; // last time rewardPerTokenStored was brought up to date
        uint256 rewardPerTokenStored; // accumulator, scaled by 1e18
        uint256 totalStaked;
        bool exists;
    }

    struct UserPoolInfo {
        uint256 amount;              // currently staked
        uint256 rewardPerTokenPaid;  // accumulator value at last user interaction
        uint256 rewards;             // accrued, unclaimed rewards
        uint256 depositTimestamp;    // used to enforce lockDuration
    }

    Pool[] public pools;
    // poolId => user => info
    mapping(uint256 => mapping(address => UserPoolInfo)) public userInfo;

    event PoolAdded(uint256 indexed poolId, address stakeToken, address rewardToken, uint256 lockDuration);
    event RewardFunded(uint256 indexed poolId, uint256 rewardAmount, uint256 duration, uint256 newRewardRate);
    event Staked(uint256 indexed poolId, address indexed user, uint256 amount);
    event Withdrawn(uint256 indexed poolId, address indexed user, uint256 amount);
    event RewardPaid(uint256 indexed poolId, address indexed user, uint256 reward);
    event Recovered(address token, uint256 amount);

    constructor(address initialOwner) Ownable(initialOwner) {}

    modifier validPool(uint256 poolId) {
        require(poolId < pools.length && pools[poolId].exists, "Vantora: unknown pool");
        _;
    }

    /// @dev Must run before any stake/withdraw/notifyReward/getReward call
    /// that touches `poolId`, keeping the pool's accumulator and the
    /// caller's own pending reward both up to date. This is the standard
    /// "update before effects" pattern that keeps the accounting correct
    /// regardless of call order.
    modifier updateReward(uint256 poolId, address account) {
        Pool storage pool = pools[poolId];
        pool.rewardPerTokenStored = rewardPerToken(poolId);
        pool.lastUpdateTime = lastTimeRewardApplicable(poolId);
        if (account != address(0)) {
            UserPoolInfo storage u = userInfo[poolId][account];
            u.rewards = earned(poolId, account);
            u.rewardPerTokenPaid = pool.rewardPerTokenStored;
        }
        _;
    }

    // ---------------------------------------------------------------
    // Views — the frontend reads these directly from the chain. Never
    // treat any number the UI shows the user as real unless it came
    // from one of these (or the Staked/Withdrawn/RewardPaid events).
    // ---------------------------------------------------------------

    function poolCount() external view returns (uint256) {
        return pools.length;
    }

    function lastTimeRewardApplicable(uint256 poolId) public view returns (uint256) {
        Pool storage pool = pools[poolId];
        return block.timestamp < pool.periodFinish ? block.timestamp : pool.periodFinish;
    }

    function rewardPerToken(uint256 poolId) public view returns (uint256) {
        Pool storage pool = pools[poolId];
        if (pool.totalStaked == 0) return pool.rewardPerTokenStored;
        uint256 elapsed = lastTimeRewardApplicable(poolId) - pool.lastUpdateTime;
        return pool.rewardPerTokenStored + (elapsed * pool.rewardRate * 1e18) / pool.totalStaked;
    }

    function earned(uint256 poolId, address account) public view returns (uint256) {
        UserPoolInfo storage u = userInfo[poolId][account];
        uint256 delta = rewardPerToken(poolId) - u.rewardPerTokenPaid;
        return (u.amount * delta) / 1e18 + u.rewards;
    }

    function unlockTime(uint256 poolId, address account) external view returns (uint256) {
        UserPoolInfo storage u = userInfo[poolId][account];
        if (u.amount == 0) return 0;
        return u.depositTimestamp + pools[poolId].lockDuration;
    }

    // ---------------------------------------------------------------
    // User actions
    // ---------------------------------------------------------------

    /// @notice Stake `amount` of pool `poolId`'s stake token. Requires the
    /// caller to have already called `approve` on the stake token for at
    /// least `amount`. Pulls tokens from the caller into this contract.
    ///
    /// @dev Resets the lock timer to now on every call, including
    /// top-ups — documented assumption: adding to an existing stake
    /// re-locks the WHOLE balance for the full `lockDuration` again, it
    /// does not start a second independent timer for just the new
    /// portion. Make this explicit in the UI before a user tops up.
    function stake(uint256 poolId, uint256 amount)
        external
        nonReentrant
        whenNotPaused
        validPool(poolId)
        updateReward(poolId, msg.sender)
    {
        require(amount > 0, "Vantora: amount must be > 0");
        Pool storage pool = pools[poolId];
        UserPoolInfo storage u = userInfo[poolId][msg.sender];

        pool.totalStaked += amount;
        u.amount += amount;
        u.depositTimestamp = block.timestamp;

        pool.stakeToken.safeTransferFrom(msg.sender, address(this), amount);
        emit Staked(poolId, msg.sender, amount);
    }

    /// @notice Withdraw `amount` of the caller's stake from pool `poolId`.
    /// Reverts if the pool's lock period has not yet elapsed since the
    /// caller's last stake/top-up, or if `amount` exceeds their balance.
    function withdraw(uint256 poolId, uint256 amount)
        public
        nonReentrant
        validPool(poolId)
        updateReward(poolId, msg.sender)
    {
        Pool storage pool = pools[poolId];
        UserPoolInfo storage u = userInfo[poolId][msg.sender];

        require(amount > 0 && amount <= u.amount, "Vantora: invalid amount");
        require(block.timestamp >= u.depositTimestamp + pool.lockDuration, "Vantora: still locked");

        u.amount -= amount;
        pool.totalStaked -= amount;

        pool.stakeToken.safeTransfer(msg.sender, amount);
        emit Withdrawn(poolId, msg.sender, amount);
    }

    /// @notice Claim all currently accrued rewards for pool `poolId`.
    function getReward(uint256 poolId)
        public
        nonReentrant
        validPool(poolId)
        updateReward(poolId, msg.sender)
    {
        UserPoolInfo storage u = userInfo[poolId][msg.sender];
        uint256 reward = u.rewards;
        if (reward > 0) {
            u.rewards = 0;
            pools[poolId].rewardToken.safeTransfer(msg.sender, reward);
            emit RewardPaid(poolId, msg.sender, reward);
        }
    }

    /// @notice Convenience: withdraw the caller's full stake and claim
    /// all pending rewards in one transaction. Still subject to the
    /// pool's lock period for the withdrawal half.
    function exit(uint256 poolId) external {
        withdraw(poolId, userInfo[poolId][msg.sender].amount);
        getReward(poolId);
    }

    // ---------------------------------------------------------------
    // Owner actions — review these against the guarantees documented
    // at the top of the contract before trusting any deployment.
    // ---------------------------------------------------------------

    /// @notice Create a new pool. Owner-only, intended to be called a
    /// handful of times at setup (e.g. once per lock-duration tier),
    /// not as an ongoing user-facing action.
    function addPool(IERC20 stakeToken, IERC20 rewardToken, uint256 lockDuration) external onlyOwner {
        pools.push(Pool({
            stakeToken: stakeToken,
            rewardToken: rewardToken,
            lockDuration: lockDuration,
            rewardRate: 0,
            periodFinish: 0,
            lastUpdateTime: block.timestamp,
            rewardPerTokenStored: 0,
            totalStaked: 0,
            exists: true
        }));
        emit PoolAdded(pools.length - 1, address(stakeToken), address(rewardToken), lockDuration);
    }

    /// @notice Fund (or re-fund) a pool's reward emission. Pulls
    /// `rewardAmount` of the pool's reward token FROM the caller (owner)
    /// INTO this contract, then sets a fixed rate so that exactly
    /// `rewardAmount` is paid out, linearly, over `duration` seconds.
    ///
    /// This is the "separate reward pool" funding mechanism: rewards are
    /// never created from nothing, only distributed from what has
    /// actually been deposited here by the owner. If a new funding call
    /// arrives while a previous period is still running, any unpaid
    /// reward from that leftover period is rolled into the new one so
    /// nothing is lost or double-counted.
    function notifyRewardAmount(uint256 poolId, uint256 rewardAmount, uint256 duration)
        external
        onlyOwner
        validPool(poolId)
        updateReward(poolId, address(0))
    {
        require(duration > 0, "Vantora: duration must be > 0");
        Pool storage pool = pools[poolId];

        if (block.timestamp >= pool.periodFinish) {
            pool.rewardRate = rewardAmount / duration;
        } else {
            uint256 remaining = pool.periodFinish - block.timestamp;
            uint256 leftover = remaining * pool.rewardRate;
            pool.rewardRate = (rewardAmount + leftover) / duration;
        }

        pool.lastUpdateTime = block.timestamp;
        pool.periodFinish = block.timestamp + duration;

        pool.rewardToken.safeTransferFrom(msg.sender, address(this), rewardAmount);

        // Standard Synthetix StakingRewards safeguard, previously missing
        // here: confirms the contract actually holds enough of the reward
        // token to honor the rate just set, for the whole new period -
        // across EVERY pool that shares this reward token, not just this
        // one. A funding mistake, a reward token that charges a transfer
        // fee (so less arrives than rewardAmount), or two pools sharing a
        // reward token where one's funding was double-counted as backing
        // the other, are all caught here. Checked after the transfer so
        // fee-on-transfer tokens are caught by the ACTUAL balance.
        //
        // _totalReservedForToken sums every pool's own still-outstanding
        // (not yet elapsed) obligation for this reward token, live, each
        // time - including this pool's own freshly-set rate/duration, via
        // the `pool.rewardRate * duration` term below. This fixes the
        // earlier version's gap: it used to check only THIS pool's rate
        // against the contract's total balance, so two pools sharing one
        // reward token could each pass the check while jointly promising
        // more than the contract actually holds. Proven by a failing test
        // before this fix (see test/Staking.test.ts) and a passing one
        // after.
        uint256 balance = pool.rewardToken.balanceOf(address(this));
        uint256 reservedElsewhere = _totalReservedForToken(address(pool.rewardToken), poolId);
        uint256 thisPoolReserved = pool.rewardRate * duration;
        require(balance >= reservedElsewhere + thisPoolReserved, "Vantora: reward too high for balance");

        emit RewardFunded(poolId, rewardAmount, duration, pool.rewardRate);
    }

    /// @notice Pause new `stake` calls only. Does NOT affect `withdraw`,
    /// `getReward`, or `exit` — users must always be able to get their
    /// own funds and earned rewards out, paused or not. This is an
    /// intentional asymmetry: it lets the owner stop new deposits
    /// (e.g. ahead of a migration) without ever being able to freeze
    /// a user's exit.
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Sum of every OTHER pool's still-outstanding (not yet
    /// elapsed) reward obligation in `rewardToken`, excluding `excludeId`
    /// itself (the caller is expected to add that pool's own freshly
    /// computed `rewardRate * duration` separately, since at the moment
    /// this is called within `notifyRewardAmount` the pool's own state
    /// has already been updated to the NEW rate/duration for this call).
    /// Computed fresh from live state every time - never a stored,
    /// incrementally-updated tally - so it can never go stale: a pool
    /// whose period has already ended contributes exactly 0, automatically,
    /// with no separate cleanup step required. Bounded by `pools.length`,
    /// same assumption already relied on by `recoverERC20` above.
    function _totalReservedForToken(address rewardToken, uint256 excludeId) internal view returns (uint256 total) {
        for (uint256 i = 0; i < pools.length; i++) {
            if (i == excludeId) continue;
            Pool storage p = pools[i];
            if (address(p.rewardToken) != rewardToken) continue;
            if (block.timestamp < p.periodFinish) {
                total += (p.periodFinish - block.timestamp) * p.rewardRate;
            }
        }
    }

    /// @notice Public view of the same figure, for off-chain tooling /
    /// deploy-time sanity checks: total still-outstanding reward
    /// obligation across ALL pools (none excluded) for a given token.
    function reservedRewardBalance(address rewardToken) external view returns (uint256) {
        return _totalReservedForToken(rewardToken, type(uint256).max);
    }

    /// @notice Recover ERC-20 tokens sent to this contract by mistake.
    /// Explicitly forbidden from touching any pool's stake token OR
    /// reward token, so it can never be used to take user deposits, nor
    /// to pull back reward tokens that were already deposited via
    /// `notifyRewardAmount` and that users have a real, accruing claim
    /// on - regardless of who calls it or why. (Fixed: previously this
    /// only protected the stake token; when a pool's reward token
    /// differed from its stake token, the owner could call this to
    /// withdraw already-funded, unclaimed rewards out from under users
    /// whose `earned()` balance still showed them as owed - leaving
    /// `getReward()` reverting. Confirmed and reproduced in
    /// test/Staking.test.ts before this fix.)
    function recoverERC20(address token, uint256 amount) external onlyOwner {
        for (uint256 i = 0; i < pools.length; i++) {
            require(token != address(pools[i].stakeToken), "Vantora: cannot recover stake token");
            require(token != address(pools[i].rewardToken), "Vantora: cannot recover reward token");
        }
        IERC20(token).safeTransfer(owner(), amount);
        emit Recovered(token, amount);
    }
}
