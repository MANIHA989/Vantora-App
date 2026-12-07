// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title VantoraToken (VNT)
/// @notice Plain ERC-20 used as both the stakeable token and the reward
///         token in VantoraStaking, for the Sepolia testnet deployment.
///
/// @dev Design notes / assumptions:
/// - `mint` is owner-only. On testnet this is how the team distributes
///   test tokens to users and funds the staking contract's reward pool.
///   Before any mainnet deployment, this function should either be
///   removed entirely (fixed supply, minted once in the constructor) or
///   moved behind a timelock/multisig — an owner-mintable mainnet token
///   is a centralization risk token holders must be able to see and
///   evaluate, not something to ship silently.
/// - No transfer fees, no rebasing, no blocklist — kept deliberately
///   simple so the staking math (below) stays auditable.
contract VantoraToken is ERC20, Ownable {
    constructor(uint256 initialSupply) ERC20("Vantora Token", "VNT") Ownable(msg.sender) {
        if (initialSupply > 0) {
            _mint(msg.sender, initialSupply);
        }
    }

    /// @notice Mint additional tokens. Owner-only (deployer, or whoever
    /// ownership is transferred to). On testnet, use this to give test
    /// accounts VNT and to fund the staking contract's reward pool.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
