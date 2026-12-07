import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

// Deploys VantoraToken + VantoraStaking to whatever network Hardhat is
// pointed at (intended for Sepolia: `npm run deploy:sepolia`), creates two
// pools (30-day and 90-day lock, mirroring the site's course tiers), and
// funds each with an initial reward period. Writes the resulting
// addresses + ABIs to ../lib/web3/deployed/<network>.json so the Next.js
// frontend can pick them up directly — nothing here is invented; every
// address below is what this exact script actually deployed, on the
// network you ran it against.
async function main() {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  console.log(`Deploying with account: ${deployer.address}`);
  console.log(`Network: ${network.name} (chainId ${network.chainId})`);

  // 1. Token. Same token is used as both the stake token and the reward
  // token in this testnet setup — simplest possible case to reason about.
  // Initial supply goes to the deployer, who then distributes/funds pools.
  const initialSupply = ethers.parseUnits("1000000", 18); // 1,000,000 VNT
  const Token = await ethers.getContractFactory("VantoraToken");
  const token = await Token.deploy(initialSupply);
  await token.waitForDeployment();
  const tokenAddress = await token.getAddress();
  console.log(`VantoraToken deployed: ${tokenAddress}`);

  // 2. Staking contract.
  const Staking = await ethers.getContractFactory("VantoraStaking");
  const staking = await Staking.deploy(deployer.address);
  await staking.waitForDeployment();
  const stakingAddress = await staking.getAddress();
  console.log(`VantoraStaking deployed: ${stakingAddress}`);

  // 3. Approve the staking contract to pull reward funding from the
  // deployer, then create two pools.
  const fundingBudget = ethers.parseUnits("200000", 18); // 200,000 VNT total reward budget
  await (await token.approve(stakingAddress, fundingBudget)).wait();

  const THIRTY_DAYS = 30 * 24 * 60 * 60;
  const NINETY_DAYS = 90 * 24 * 60 * 60;

  await (await staking.addPool(tokenAddress, tokenAddress, THIRTY_DAYS)).wait();
  console.log("Pool 0 added: 30-day lock");
  await (await staking.addPool(tokenAddress, tokenAddress, NINETY_DAYS)).wait();
  console.log("Pool 1 added: 90-day lock");

  // Fund pool 0: 50,000 VNT distributed over 30 days.
  // Fund pool 1: 150,000 VNT distributed over 90 days (higher budget,
  // reflecting a higher advertised rate for the longer lock).
  await (await staking.notifyRewardAmount(0, ethers.parseUnits("50000", 18), THIRTY_DAYS)).wait();
  console.log("Pool 0 funded: 50,000 VNT over 30 days");
  await (await staking.notifyRewardAmount(1, ethers.parseUnits("150000", 18), NINETY_DAYS)).wait();
  console.log("Pool 1 funded: 150,000 VNT over 90 days");

  // 4. Write addresses out for the frontend to consume directly — no
  // hand-copying, no risk of the UI pointing at a stale address.
  const tokenArtifact = await ethers.getContractFactory("VantoraToken");
  const stakingArtifact = await ethers.getContractFactory("VantoraStaking");

  const out = {
    chainId: Number(network.chainId),
    networkName: network.name,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    token: {
      address: tokenAddress,
      abi: JSON.parse(tokenArtifact.interface.formatJson()),
    },
    staking: {
      address: stakingAddress,
      abi: JSON.parse(stakingArtifact.interface.formatJson()),
      pools: [
        { id: 0, label: "30-day lock", lockDurationSeconds: THIRTY_DAYS },
        { id: 1, label: "90-day lock", lockDurationSeconds: NINETY_DAYS },
      ],
    },
  };

  const outDir = path.join(__dirname, "..", "..", "lib", "web3", "deployed");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${network.chainId}.json`);
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(`\nWrote deployment info to ${outFile}`);
  console.log("\nNext steps:");
  console.log(`  - Verify on Sepolia Etherscan: npx hardhat verify --network sepolia ${tokenAddress} ${initialSupply}`);
  console.log(`  - Verify staking:              npx hardhat verify --network sepolia ${stakingAddress} ${deployer.address}`);
  console.log("  - Commit the generated lib/web3/deployed/<chainId>.json file so the frontend picks it up.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
