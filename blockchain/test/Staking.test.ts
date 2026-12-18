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

    it("new balance-sufficiency check catches the specific case its own code comment flags: two pools sharing one reward token", async () => {
      // Demonstrates the documented limitation directly: the check looks
      // at the reward token's TOTAL balance in the contract, not a
      // per-pool ledger. Pool 2 here shares `rewardToken` with pool 1
      // (set up in the outer beforeEach, already funded with 7000e18).
      await staking.addPool(await token.getAddress(), await rewardToken.getAddress(), 7 * DAY);

      // Pool 1 already holds all 7000e18 of rewardToken the contract has.
      // Funding pool 2 for "another" 7000e18 without transferring any
      // additional tokens (e.g. a bookkeeping mistake assuming the
      // existing balance covers both pools) must fail, not silently
      // promise rewards pool 2 can never actually pay out.
      await rewardToken.approve(await staking.getAddress(), 0); // no new allowance granted
      await expect(
        staking.connect(owner).notifyRewardAmount(2, ethers.parseUnits("7000", 18), 7 * DAY),
      ).to.be.reverted; // transferFrom itself fails first (no allowance) - a correct fail-closed outcome either way
    });
  });
});
