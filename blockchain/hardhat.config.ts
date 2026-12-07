import "@nomicfoundation/hardhat-toolbox";
import { HardhatUserConfig } from "hardhat/config";
import * as dotenv from "dotenv";

dotenv.config();

// Required in .env for a Sepolia deploy (see .env.example):
//   SEPOLIA_RPC_URL     - an RPC endpoint (Alchemy, Infura, etc.)
//   DEPLOYER_PRIVATE_KEY - a throwaway testnet-only private key, funded
//                          with Sepolia ETH from a faucet. NEVER use a
//                          key that holds real mainnet funds.
//   ETHERSCAN_API_KEY   - optional, only needed for `hardhat verify`
const SEPOLIA_RPC_URL = process.env.SEPOLIA_RPC_URL || "";
const DEPLOYER_PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY || "";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    sepolia: {
      url: SEPOLIA_RPC_URL,
      accounts: DEPLOYER_PRIVATE_KEY ? [DEPLOYER_PRIVATE_KEY] : [],
      chainId: 11155111,
    },
  },
  etherscan: {
    apiKey: process.env.ETHERSCAN_API_KEY || "",
  },
};

export default config;
