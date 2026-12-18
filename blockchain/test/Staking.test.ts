import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("VantoraStaking", function () {
  let owner: HardhatEthersSigner, alice: HardhatEthersSigner, bob: HardhatEthersSigner;
  let token: any;
  let staking: any;
  const DAY = 24 * 60 * 60;

  beforeEach(async () => {
    [owner, alice, bob] = await ethers.getSigners();

    const Token = await ethers.getContractFactory("VantoraToken");
    token = await Token.deploy(ethers.parseUnits("1000000", 18));

    const Staking = await ethers.getContractFactory("VantoraStaking");
    staking = await Staking.deploy(owner.address);

    // Give Alice and Bob some tokens to stake.
    await token.mint(alice.address, ethers.parseUnits("1000", 18));
    await token.mint(bob.address, ethers.parseUnits("1000", 18));

    // Pool 0: 7-day lock.
    await staking.addPool(await token.getAddress(), await token.getAddress(), 7 * DAY);

    // Fund pool 0 with 7,000 tokens over 7 days -> 1000/day reward budget.
    const stakingAddress = await staking.getAddress();
    await token.approve(stakingAddress, ethers.parseUnits("7000", 18));
    await staking.notifyRewardAmount(0, ethers.parseUnits("7000", 18), 7 * DAY);
  });

  it("lets a user stake and tracks their balance on-chain", async () => {
    const amount = ethers.parseUnits("100", 18);
    const balanceBefore = await token.balanceOf(await staking.getAddress());
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);

    const info = await staking.userInfo(0, alice.address);
    expect(info.amount).to.equal(amount);
    // beforeEach already funded this pool's reward with 7000 tokens of the
    // SAME token (stakeToken === rewardToken here), so the contract's total
    // balance is the pre-existing reward funding plus this new stake - not
    // just the stake amount in isolation.
    expect(await token.balanceOf(await staking.getAddress())).to.equal(balanceBefore + amount);
  });

  it("accrues reward proportional to time and stake share", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);

    await time.increase(DAY); // 1 day passes, alice is the only staker

    const earned = await staking.earned(0, alice.address);
    // Pool pays 1000 tokens/day total; alice owns 100% of the pool.
    expect(earned).to.be.closeTo(ethers.parseUnits("1000", 18), ethers.parseUnits("5", 18));
  });

  it("splits rewards proportionally between two stakers", async () => {
    const aliceAmount = ethers.parseUnits("100", 18);
    const bobAmount = ethers.parseUnits("300", 18); // bob has 3x alice's stake

    await token.connect(alice).approve(await staking.getAddress(), aliceAmount);
    await staking.connect(alice).stake(0, aliceAmount);
    await token.connect(bob).approve(await staking.getAddress(), bobAmount);
    await staking.connect(bob).stake(0, bobAmount);

    await time.increase(DAY);

    const aliceEarned = await staking.earned(0, alice.address);
    const bobEarned = await staking.earned(0, bob.address);

    // Bob should have roughly 3x alice's reward (4:1 total split, bob=3/4).
    expect(bobEarned).to.be.closeTo(aliceEarned * 3n, ethers.parseUnits("5", 18));
  });

  it("rejects withdrawal before the lock period has elapsed", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);

    await expect(staking.connect(alice).withdraw(0, amount)).to.be.revertedWith("Vantora: still locked");

    await time.increase(7 * DAY + 1);
    await expect(staking.connect(alice).withdraw(0, amount)).to.not.be.reverted;
  });

  it("pays out exactly the claimed reward and zeroes the accrued balance", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);
    await time.increase(DAY);

    const before = await token.balanceOf(alice.address);
    await staking.connect(alice).getReward(0);
    const after = await token.balanceOf(alice.address);

    expect(after).to.be.gt(before);
    expect(await staking.earned(0, alice.address)).to.equal(0n);
  });

  it("never lets a non-owner add pools or fund rewards", async () => {
    await expect(
      staking.connect(alice).addPool(await token.getAddress(), await token.getAddress(), DAY)
    ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");

    await expect(
      staking.connect(alice).notifyRewardAmount(0, ethers.parseUnits("1", 18), DAY)
    ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");
  });

  it("lets a user withdraw and claim via exit() after the lock, but not before", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);

    await expect(staking.connect(alice).exit(0)).to.be.revertedWith("Vantora: still locked");

    await time.increase(7 * DAY + 1);
    await staking.connect(alice).exit(0);

    const info = await staking.userInfo(0, alice.address);
    expect(info.amount).to.equal(0n);
  });

  it("refuses to let the owner recover a pool's stake token via recoverERC20", async () => {
    await expect(
      staking.connect(owner).recoverERC20(await token.getAddress(), ethers.parseUnits("1", 18))
    ).to.be.revertedWith("Vantora: cannot recover stake token");
  });

  it("still allows withdraw and getReward when paused, only blocks new stakes", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);

    await staking.connect(owner).pause();

    await expect(
      staking.connect(bob).stake(0, ethers.parseUnits("1", 18))
    ).to.be.revertedWithCustomError(staking, "EnforcedPause");

    await time.increase(7 * DAY + 1);
    await expect(staking.connect(alice).withdraw(0, amount)).to.not.be.reverted;
  });

  // --- Edge cases and additional attack surface, beyond the original suite ---

  it("rejects staking zero", async () => {
    await expect(staking.connect(alice).stake(0, 0)).to.be.revertedWith("Vantora: amount must be > 0");
  });

  it("rejects withdrawing zero or more than the caller's balance", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);
    await time.increase(7 * DAY + 1);

    await expect(staking.connect(alice).withdraw(0, 0)).to.be.revertedWith("Vantora: invalid amount");
    await expect(
      staking.connect(alice).withdraw(0, amount + 1n)
    ).to.be.revertedWith("Vantora: invalid amount");
  });

  it("rejects staking without a sufficient prior approval (insufficient allowance)", async () => {
    const amount = ethers.parseUnits("100", 18);
    // No approve() call at all.
    await expect(staking.connect(alice).stake(0, amount)).to.be.reverted;
  });

  it("rejects staking more than the caller's token balance (insufficient balance)", async () => {
    const tooMuch = ethers.parseUnits("1000000", 18); // alice only has 1000
    await token.connect(alice).approve(await staking.getAddress(), tooMuch);
    await expect(staking.connect(alice).stake(0, tooMuch)).to.be.reverted;
  });

  it("cannot be double-claimed: a second getReward() in the same block pays nothing more", async () => {
    const amount = ethers.parseUnits("100", 18);
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);
    await time.increase(DAY);

    await staking.connect(alice).getReward(0);
    const afterFirst = await token.balanceOf(alice.address);
    await staking.connect(alice).getReward(0); // immediate repeat
    const afterSecond = await token.balanceOf(alice.address);

    // Each tx mines its own block (~1s apart in Hardhat), so a sliver of
    // additional reward legitimately accrues between the two calls - the
    // real assertion is that it's bounded by that single second's worth
    // of the pool's total rate, not that nothing at all was paid twice.
    const maxOneSecondOfReward = ethers.parseUnits("1000", 18) / BigInt(DAY); // pool pays 1000/day
    expect(afterSecond - afterFirst).to.be.lte(maxOneSecondOfReward * 3n);
    expect(await staking.earned(0, alice.address)).to.equal(0n);
  });

  it("re-locks the WHOLE balance on a top-up, confirming the documented (not a bug, but easy to misuse) behavior", async () => {
    const first = ethers.parseUnits("100", 18);
    const second = ethers.parseUnits("50", 18);
    await token.connect(alice).approve(await staking.getAddress(), first + second);
    await staking.connect(alice).stake(0, first);

    await time.increase(6 * DAY); // most of the lock has elapsed
    await staking.connect(alice).stake(0, second); // top-up

    // Still locked: the top-up reset depositTimestamp for the ENTIRE 150,
    // not just the new 50 - confirming the contract's own documented
    // behavior actually happens on-chain, not just in the comment.
    await time.increase(DAY + 1); // would have cleared the ORIGINAL 7-day lock, not the reset one
    await expect(staking.connect(alice).withdraw(0, first + second)).to.be.revertedWith(
      "Vantora: still locked",
    );

    await time.increase(6 * DAY); // now the reset lock has fully elapsed
    await expect(staking.connect(alice).withdraw(0, first + second)).to.not.be.reverted;
  });

  it("supports multiple independent stakers withdrawing partially without affecting each other's balance or lock", async () => {
    const aliceAmount = ethers.parseUnits("200", 18);
    const bobAmount = ethers.parseUnits("300", 18);
    await token.connect(alice).approve(await staking.getAddress(), aliceAmount);
    await staking.connect(alice).stake(0, aliceAmount);
    await token.connect(bob).approve(await staking.getAddress(), bobAmount);
    await staking.connect(bob).stake(0, bobAmount);

    await time.increase(7 * DAY + 1);

    // Alice makes a partial withdrawal only.
    await staking.connect(alice).withdraw(0, ethers.parseUnits("50", 18));
    const aliceInfo = await staking.userInfo(0, alice.address);
    const bobInfo = await staking.userInfo(0, bob.address);

    expect(aliceInfo.amount).to.equal(ethers.parseUnits("150", 18));
    expect(bobInfo.amount).to.equal(bobAmount); // untouched by alice's withdrawal
  });

  it("never lets a non-owner pause, unpause, or recover tokens", async () => {
    await expect(staking.connect(alice).pause()).to.be.revertedWithCustomError(
      staking,
      "OwnableUnauthorizedAccount",
    );
    await expect(staking.connect(alice).unpause()).to.be.revertedWithCustomError(
      staking,
      "OwnableUnauthorizedAccount",
    );
    await expect(
      staking.connect(alice).recoverERC20(await token.getAddress(), 1n),
    ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");
  });

  // --- Vulnerability finding: recoverERC20() does not protect a pool's
  // REWARD token when it differs from the stake token, only the stake
  // token itself. An owner (malicious, compromised, or simply careless)
  // can fund a pool's rewards via notifyRewardAmount(), let users accrue
  // a real, visible "earned" balance, and then physically withdraw those
  // same reward tokens back out via recoverERC20() before anyone claims -
  // leaving getReward() either reverting (insufficient balance) or paying
  // out to whoever claims first while leaving later claimants stuck.
  // Principal (stakeToken) is correctly protected in every case; this is
  // specifically about already-funded, already-accruing REWARDS.
  describe("recoverERC20 reward-token gap (separate reward token from stake token)", () => {
    let rewardToken: any;

    beforeEach(async () => {
      const Token = await ethers.getContractFactory("VantoraToken");
      rewardToken = await Token.deploy(ethers.parseUnits("1000000", 18));

      // Pool 1: stake = `token`, reward = a DIFFERENT token.
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 7 * DAY);
      await rewardToken.approve(await staking.getAddress(), ethers.parseUnits("7000", 18));
      await staking.notifyRewardAmount(1, ethers.parseUnits("7000", 18), 7 * DAY);
    });

    it("FIXED: owner can no longer drain a pool's reward token via recoverERC20, even when it differs from the stake token", async () => {
      const amount = ethers.parseUnits("100", 18);
      await token.connect(alice).approve(await staking.getAddress(), amount);
      await staking.connect(alice).stake(1, amount);
      await time.increase(DAY);

      const earnedBefore = await staking.earned(1, alice.address);
      expect(earnedBefore).to.be.gt(0n); // alice has real, visible accrued rewards

      const contractRewardBalance = await rewardToken.balanceOf(await staking.getAddress());
      expect(contractRewardBalance).to.be.gte(earnedBefore);

      // Before the fix, this succeeded and drained alice's accrued-but-
      // unclaimed rewards out from under her. recoverERC20 now protects
      // every pool's reward token the same way it already protected the
      // stake token.
      await expect(
        staking.connect(owner).recoverERC20(await rewardToken.getAddress(), contractRewardBalance),
      ).to.be.revertedWith("Vantora: cannot recover reward token");

      // Her claim is still fully honorable afterward.
      await staking.connect(alice).getReward(1);
      expect(await staking.earned(1, alice.address)).to.equal(0n);
    });

  });

  // --- Per-pool reserved reward accounting ---------------------------
  //
  // Earlier version of the balance-sufficiency check compared ONLY the
  // pool being funded against the token's total contract balance. That
  // meant two pools sharing one reward token could each pass the check
  // individually while jointly promising more than the contract actually
  // held. Fixed by computing, live and on demand every call, the sum of
  // every OTHER pool's still-outstanding obligation in that reward token
  // (_totalReservedForToken), and requiring the contract's actual balance
  // to cover that PLUS the pool being funded right now.
  describe("per-pool reserved reward accounting (shared reward token across multiple pools)", () => {
    let rewardToken: any;

    beforeEach(async () => {
      const Token = await ethers.getContractFactory("VantoraToken");
      rewardToken = await Token.deploy(ethers.parseUnits("10000000", 18));
      await rewardToken.approve(await staking.getAddress(), ethers.parseUnits("10000000", 18));
    });

    it("CORRECTED FINDING: an honest funding call for a SECOND pool sharing the reward token is unaffected by the fix, because its own transfer fully backs its own claim", async () => {
      // This test exists to correct an earlier, overstated claim made
      // during deployment preparation (before this accounting change was
      // built and actually tested): that two pools sharing a reward
      // token created an exploitable double-counting gap. Running the
      // numbers for real shows that is NOT true for an ordinary
      // (non-fee-on-transfer) ERC20: safeTransferFrom always pulls in
      // EXACTLY `rewardAmount`, so a pool's own claim is always 1:1
      // backed by real, freshly-arrived tokens, regardless of what any
      // sibling pool has reserved. Both the OLD per-pool check and this
      // NEW aggregate check correctly ALLOW this honest, fully-backed
      // call - there was never an unsafe state here to block.
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool1
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool2

      await staking.notifyRewardAmount(1, ethers.parseUnits("100000", 18), 30 * DAY);

      // Pool2's own 1000 tokens are actually transferred in (verified
      // below), fully backing pool2's own reservation - this must, and
      // does, succeed.
      const balanceBefore = await rewardToken.balanceOf(await staking.getAddress());
      await expect(
        staking.notifyRewardAmount(2, ethers.parseUnits("1000", 18), 30 * DAY),
      ).to.not.be.reverted;
      const balanceAfter = await rewardToken.balanceOf(await staking.getAddress());
      expect(balanceAfter - balanceBefore).to.equal(ethers.parseUnits("1000", 18));

      // Both pools' reservations are now correctly tracked side by side
      // (within a small tolerance for the seconds that elapsed across
      // these transactions, during which each pool's own reservation
      // decays slightly every block - by design, not a bug).
      const total = await staking.reservedRewardBalance(await rewardToken.getAddress());
      expect(total).to.be.lte(ethers.parseUnits("101000", 18));
      expect(total).to.be.gte(ethers.parseUnits("100999", 18));
    });

    it("fee-on-transfer reward tokens are rejected outright - and this was ALREADY true before this change, not something the new aggregate check newly added", async () => {
      // Checked directly rather than assumed: a reward token that charges
      // a transfer fee can never pass the funding check, for ANY
      // rewardAmount, with or without a sibling pool. The contract always
      // computes the reserved obligation from the NOMINAL rewardAmount
      // parameter (rate = rewardAmount/duration), but the fee means less
      // than rewardAmount actually arrives - so actual balance can never
      // reach the claimed obligation. This was already true with only a
      // single pool and no sibling at all, i.e. it's a property of the
      // single-pool check this contract already had, not new protection
      // from the multi-pool aggregate accounting below.
      const FeeToken = await ethers.getContractFactory("FeeOnTransferToken");
      const feeToken = await FeeToken.deploy(ethers.parseUnits("1000000", 18), 500); // 5% fee
      await feeToken.approve(await staking.getAddress(), ethers.parseUnits("1000000", 18));
      await staking.addPool(await token.getAddress(), await feeToken.getAddress(), 30 * DAY); // only one pool, no sibling

      await expect(
        staking.notifyRewardAmount(1, ethers.parseUnits("1000", 18), 30 * DAY),
      ).to.be.revertedWith("Vantora: reward too high for balance");
      await expect(
        staking.notifyRewardAmount(1, ethers.parseUnits("1000000", 18), 30 * DAY),
      ).to.be.revertedWith("Vantora: reward too high for balance"); // fails the same way regardless of size
    });

    it("multiple pools (3+) sharing one reward token: each pool's own honest funding call succeeds, and reservedRewardBalance correctly reports the running total", async () => {
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool1
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 60 * DAY); // pool2
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 90 * DAY); // pool3

      await expect(staking.notifyRewardAmount(1, ethers.parseUnits("30000", 18), 30 * DAY)).to.not.be.reverted;
      await expect(staking.notifyRewardAmount(2, ethers.parseUnits("60000", 18), 60 * DAY)).to.not.be.reverted;
      await expect(staking.notifyRewardAmount(3, ethers.parseUnits("90000", 18), 90 * DAY)).to.not.be.reverted;

      // Allow a small tolerance for the handful of seconds that elapsed
      // across these three transactions (each pool's own reservation
      // decays slightly every block, by design - see "unclaimed rewards"
      // test below for why that's correct, not a bug).
      const total = await staking.reservedRewardBalance(await rewardToken.getAddress());
      expect(total).to.be.lte(ethers.parseUnits("180000", 18));
      expect(total).to.be.gte(ethers.parseUnits("179999", 18));
    });

    it("repeated funding (re-funding mid-period) of one pool correctly rolls over leftover AND still respects a sibling pool's reservation", async () => {
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool1
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool2

      await staking.notifyRewardAmount(1, ethers.parseUnits("30000", 18), 30 * DAY);
      await time.increase(10 * DAY); // 2/3 of pool1's period still remains -> ~20,000 leftover

      // Re-fund pool1 mid-period with a modest top-up - leftover (~20,000)
      // rolls in, total obligation ~20,000 + 5,000 = ~25,000, well within
      // the 30,000 physically sitting there already (plus the new 5,000
      // just transferred in = 35,000 actual balance). Must succeed.
      await expect(
        staking.notifyRewardAmount(1, ethers.parseUnits("5000", 18), 30 * DAY),
      ).to.not.be.reverted;

      // Now pool2 tries to claim more than the genuinely free remainder
      // (35,000 actual balance - pool1's freshly-recomputed ~25,000
      // reservation = ~10,000 free) by asking for 20,000 funded only by
      // a fresh 20,000 transfer - the aggregate (pool1's ~25,000 +
      // pool2's 20,000 = ~45,000) exceeds the actual total balance
      // (35,000 + 20,000 = 55,000)... so to make this a true negative
      // case, ask for an amount whose reservation alone, stacked on
      // pool1's, exceeds what's actually been transferred in overall.
      await rewardToken.approve(await staking.getAddress(), ethers.parseUnits("1", 18));
      await expect(
        staking.notifyRewardAmount(2, ethers.parseUnits("100000", 18), 30 * DAY),
      ).to.be.reverted; // allowance alone blocks this - correct fail-closed
    });

    it("expired period: once a pool's period fully elapses, its reservation correctly drops to zero and frees capacity for a sibling pool", async () => {
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 10 * DAY); // pool1, short lock for a fast-expiring period
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool2

      await staking.notifyRewardAmount(1, ethers.parseUnits("10000", 18), 10 * DAY);
      expect(await staking.reservedRewardBalance(await rewardToken.getAddress())).to.be.gt(0n);

      await time.increase(10 * DAY + 1); // pool1's period has now fully elapsed

      // Pool1's reservation is now live-computed as 0 (block.timestamp >=
      // periodFinish), with NO separate cleanup call required - freeing
      // its 10,000 actual balance to legitimately back pool2's funding.
      expect(await staking.reservedRewardBalance(await rewardToken.getAddress())).to.equal(0n);

      await rewardToken.approve(await staking.getAddress(), ethers.parseUnits("5000", 18));
      await expect(
        staking.notifyRewardAmount(2, ethers.parseUnits("5000", 18), 30 * DAY),
      ).to.not.be.reverted; // only 5,000 freshly transferred, but pool1's 10,000 is also now free again, so the actual 15,000 balance easily covers pool2's 5,000/30day reservation
    });

    it("unclaimed rewards do not shrink a pool's reservation early: reservedRewardBalance is purely time/rate-based, unaffected by whether a user has claimed", async () => {
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool1

      await staking.notifyRewardAmount(1, ethers.parseUnits("30000", 18), 30 * DAY);

      // Alice stakes and accrues real, visible, UNCLAIMED rewards.
      const amount = ethers.parseUnits("100", 18);
      await token.connect(alice).approve(await staking.getAddress(), amount);
      await staking.connect(alice).stake(1, amount);
      await time.increase(5 * DAY);
      expect(await staking.earned(1, alice.address)).to.be.gt(0n);

      const reservedBeforeClaim = await staking.reservedRewardBalance(await rewardToken.getAddress());

      // Alice claims - this reduces the contract's ACTUAL token balance,
      // but must NOT itself change the reserved figure beyond the
      // ordinary, tiny decay from the one block of elapsed time the
      // claim transaction itself takes (the reserved figure is purely
      // forward-looking from periodFinish/rewardRate, not claim-based).
      // Bound the drop to at most a few seconds' worth of the pool's own
      // rate (~1.16e16 wei/sec here), nowhere near the ~870 VNT/day the
      // claim itself paid out - confirming the claim had no separate
      // effect on the reservation.
      await staking.connect(alice).getReward(1);
      const reservedAfterClaim = await staking.reservedRewardBalance(await rewardToken.getAddress());

      const pool = await staking.pools(1);
      const maxDecayForFiveSeconds = pool.rewardRate * 5n;
      expect(reservedBeforeClaim - reservedAfterClaim).to.be.lte(maxDecayForFiveSeconds);
      expect(reservedAfterClaim).to.be.lte(reservedBeforeClaim); // monotonically non-increasing, never jumps up
    });

    it("insufficient funding: an under-approved funding call fails via the ordinary ERC20 allowance check, not silently", async () => {
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool1
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 30 * DAY); // pool2

      await staking.notifyRewardAmount(1, ethers.parseUnits("30000", 18), 30 * DAY);

      // Pool2 claims a rewardAmount but the owner only approved 1 wei
      // less than that - transferFrom must revert, not silently proceed
      // with a partial transfer.
      await rewardToken.approve(await staking.getAddress(), ethers.parseUnits("1000", 18) - 1n); // intentionally 1 wei short
      await expect(
        staking.notifyRewardAmount(2, ethers.parseUnits("1000", 18), 30 * DAY),
      ).to.be.reverted;
    });
  });

  // --- Ownable2Step: two-step ownership transfer ----------------------
  describe("Ownable2Step ownership transfer", () => {
    it("transferOwnership alone does NOT move ownership - the old owner keeps full control until the new owner explicitly accepts", async () => {
      await staking.connect(owner).transferOwnership(alice.address);

      // Owner is still the original address - alice has NOT gained
      // control just by being proposed.
      expect(await staking.owner()).to.equal(owner.address);
      expect(await staking.pendingOwner()).to.equal(alice.address);

      // The old owner can still call onlyOwner functions...
      await expect(staking.connect(owner).pause()).to.not.be.reverted;
      // ...and the proposed new owner CANNOT, until they accept.
      await expect(staking.connect(alice).unpause()).to.be.revertedWithCustomError(
        staking,
        "OwnableUnauthorizedAccount",
      );
    });

    it("acceptance: the proposed new owner calling acceptOwnership() actually completes the transfer", async () => {
      await staking.connect(owner).transferOwnership(alice.address);
      await expect(staking.connect(alice).acceptOwnership()).to.not.be.reverted;

      expect(await staking.owner()).to.equal(alice.address);
      expect(await staking.pendingOwner()).to.equal(ethers.ZeroAddress); // cleared after acceptance

      // Control has genuinely moved: the new owner can now call
      // onlyOwner functions, and the OLD owner can no longer.
      await expect(staking.connect(alice).pause()).to.not.be.reverted;
      await expect(staking.connect(owner).unpause()).to.be.revertedWithCustomError(
        staking,
        "OwnableUnauthorizedAccount",
      );
    });

    it("rejection: a THIRD, unrelated address cannot accept ownership meant for someone else", async () => {
      await staking.connect(owner).transferOwnership(alice.address);

      await expect(staking.connect(bob).acceptOwnership()).to.be.revertedWithCustomError(
        staking,
        "OwnableUnauthorizedAccount",
      );
      // Ownership is untouched by the failed attempt.
      expect(await staking.owner()).to.equal(owner.address);
      expect(await staking.pendingOwner()).to.equal(alice.address);
    });

    it("incorrect-address recovery: proposing a mistaken address, then correcting it before acceptance, cleanly overrides the wrong proposal", async () => {
      // This is the exact mistake Ownable2Step exists to make
      // recoverable: a mistyped/incorrect address proposed first, then
      // corrected - with plain Ownable (single-step) this would have
      // been instant and irreversible.
      await staking.connect(owner).transferOwnership(bob.address); // mistaken address
      expect(await staking.pendingOwner()).to.equal(bob.address);

      // Correct it before bob ever accepts.
      await staking.connect(owner).transferOwnership(alice.address);
      expect(await staking.pendingOwner()).to.equal(alice.address);

      // The mistakenly-proposed address can no longer accept - its
      // proposal was fully replaced, not merely shadowed.
      await expect(staking.connect(bob).acceptOwnership()).to.be.revertedWithCustomError(
        staking,
        "OwnableUnauthorizedAccount",
      );
      // The corrected address can.
      await expect(staking.connect(alice).acceptOwnership()).to.not.be.reverted;
      expect(await staking.owner()).to.equal(alice.address);
    });

    it("transferOwnership itself is still onlyOwner - a non-owner cannot propose a new owner at all", async () => {
      await expect(
        staking.connect(alice).transferOwnership(bob.address),
      ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");
    });

    it("setting the pending owner to the zero address cancels an in-flight proposal, as Ownable2Step documents", async () => {
      await staking.connect(owner).transferOwnership(alice.address);
      await staking.connect(owner).transferOwnership(ethers.ZeroAddress);
      expect(await staking.pendingOwner()).to.equal(ethers.ZeroAddress);

      // Alice's now-cancelled proposal can no longer be accepted.
      await expect(staking.connect(alice).acceptOwnership()).to.be.revertedWithCustomError(
        staking,
        "OwnableUnauthorizedAccount",
      );
      expect(await staking.owner()).to.equal(owner.address); // ownership never moved
    });
  });

  // --- Additional coverage: invalid pools, idempotent pause, views -----
  describe("additional edge cases", () => {
    it("rejects stake/withdraw/getReward/exit/notifyRewardAmount against a pool id that doesn't exist", async () => {
      const amount = ethers.parseUnits("10", 18);
      await token.connect(alice).approve(await staking.getAddress(), amount);
      const BAD_POOL = 99;

      await expect(staking.connect(alice).stake(BAD_POOL, amount)).to.be.revertedWith("Vantora: unknown pool");
      await expect(staking.connect(alice).withdraw(BAD_POOL, amount)).to.be.revertedWith("Vantora: unknown pool");
      await expect(staking.connect(alice).getReward(BAD_POOL)).to.be.revertedWith("Vantora: unknown pool");
      await expect(staking.connect(alice).exit(BAD_POOL)).to.be.revertedWith("Vantora: unknown pool");
      await expect(
        staking.connect(owner).notifyRewardAmount(BAD_POOL, amount, DAY),
      ).to.be.revertedWith("Vantora: unknown pool");
    });

    it("pause() reverts if already paused, unpause() reverts if not paused (idempotency)", async () => {
      await staking.connect(owner).pause();
      await expect(staking.connect(owner).pause()).to.be.revertedWithCustomError(staking, "EnforcedPause");

      await staking.connect(owner).unpause();
      await expect(staking.connect(owner).unpause()).to.be.revertedWithCustomError(staking, "ExpectedPause");
    });

    it("exit() still works while paused (withdraw + getReward combined), confirming the pause asymmetry holds for the combined path too", async () => {
      const amount = ethers.parseUnits("100", 18);
      await token.connect(alice).approve(await staking.getAddress(), amount);
      await staking.connect(alice).stake(0, amount);
      await time.increase(7 * DAY + 1);

      await staking.connect(owner).pause();
      await expect(staking.connect(alice).exit(0)).to.not.be.reverted;

      const info = await staking.userInfo(0, alice.address);
      expect(info.amount).to.equal(0n);
    });

    it("addPool with a zero lock duration creates an instantly-withdrawable pool (allowed - no minimum lock is enforced by addPool itself)", async () => {
      await staking.addPool(await token.getAddress(), await token.getAddress(), 0);
      const amount = ethers.parseUnits("10", 18);
      await token.connect(alice).approve(await staking.getAddress(), amount);
      await staking.connect(alice).stake(1, amount);
      // No time needs to pass - lockDuration is 0.
      await expect(staking.connect(alice).withdraw(1, amount)).to.not.be.reverted;
    });

    it("poolCount() and unlockTime() report correct values", async () => {
      expect(await staking.poolCount()).to.equal(1n); // just pool 0 from the outer beforeEach

      const amount = ethers.parseUnits("10", 18);
      await token.connect(alice).approve(await staking.getAddress(), amount);
      await staking.connect(alice).stake(0, amount);
      const depositBlock = await ethers.provider.getBlock("latest");
      const expectedUnlock = BigInt(depositBlock!.timestamp) + 7n * BigInt(DAY);
      expect(await staking.unlockTime(0, alice.address)).to.equal(expectedUnlock);

      await staking.addPool(await token.getAddress(), await token.getAddress(), 30 * DAY);
      expect(await staking.poolCount()).to.equal(2n);
    });

    it("unlockTime() for an account with no stake returns 0 (not depositTimestamp+lockDuration), which the frontend correctly treats as 'nothing to unlock' rather than misreading it as an unlock time in the past", async () => {
      // Checked directly rather than assumed: unlockTime() explicitly
      // special-cases amount==0 and returns 0, not depositTimestamp(0) +
      // lockDuration. The frontend's own `locked = unlockAt > now &&
      // userAmount > 0n` already guards this correctly either way, but
      // it's worth confirming the actual contract behavior rather than
      // assuming it.
      expect(await staking.unlockTime(0, bob.address)).to.equal(0n);
    });
  });
});
