// Hand-maintained ABI fragments matching blockchain/contracts/*.sol
// exactly (function signatures and event shapes only — no behavior is
// assumed beyond what's declared here). If the Solidity changes, update
// this file to match, or regenerate from
// blockchain/lib/web3/deployed/<chainId>.json after running the deploy
// script (see blockchain/scripts/deploy.ts), which writes the real,
// compiler-generated ABI alongside the actual deployed address.

export const VANTORA_TOKEN_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
] as const;

export const VANTORA_STAKING_ABI = [
  // views
  'function poolCount() view returns (uint256)',
  'function pools(uint256) view returns (address stakeToken, address rewardToken, uint256 lockDuration, uint256 rewardRate, uint256 periodFinish, uint256 lastUpdateTime, uint256 rewardPerTokenStored, uint256 totalStaked, bool exists)',
  'function userInfo(uint256, address) view returns (uint256 amount, uint256 rewardPerTokenPaid, uint256 rewards, uint256 depositTimestamp)',
  'function earned(uint256 poolId, address account) view returns (uint256)',
  'function unlockTime(uint256 poolId, address account) view returns (uint256)',
  'function rewardPerToken(uint256 poolId) view returns (uint256)',
  // mutating
  'function stake(uint256 poolId, uint256 amount)',
  'function withdraw(uint256 poolId, uint256 amount)',
  'function getReward(uint256 poolId)',
  'function exit(uint256 poolId)',
  // events (used to build transaction history)
  'event Staked(uint256 indexed poolId, address indexed user, uint256 amount)',
  'event Withdrawn(uint256 indexed poolId, address indexed user, uint256 amount)',
  'event RewardPaid(uint256 indexed poolId, address indexed user, uint256 reward)',
] as const;
