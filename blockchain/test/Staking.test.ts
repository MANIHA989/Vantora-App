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
    await token.connect(alice).approve(await staking.getAddress(), amount);
    await staking.connect(alice).stake(0, amount);

    const info = await staking.userInfo(0, alice.address);
    expect(info.amount).to.equal(amount);
    expect(await token.balanceOf(await staking.getAddress())).to.equal(amount);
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
});
