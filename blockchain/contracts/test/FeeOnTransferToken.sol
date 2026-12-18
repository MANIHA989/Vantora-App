// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title FeeOnTransferToken (TEST-ONLY MOCK)
/// @notice NOT used anywhere in production or the real deploy script.
/// Exists only for blockchain/test to demonstrate, with a real executed
/// test, the one concrete scenario where VantoraStaking's aggregate
/// per-pool reserved-reward check (notifyRewardAmount's balance check)
/// provides real protection beyond a naive per-pool-only check: a
/// reward token that charges a transfer fee, so less arrives at the
/// contract than the nominal `rewardAmount` the owner claimed.
contract FeeOnTransferToken is ERC20 {
    uint256 public feeBps; // e.g. 500 = 5%

    constructor(uint256 initialSupply, uint256 _feeBps) ERC20("Fee Test Token", "FEE") {
        feeBps = _feeBps;
        _mint(msg.sender, initialSupply);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0) && feeBps > 0) {
            uint256 fee = (value * feeBps) / 10000;
            super._update(from, to, value - fee);
            super._update(from, address(0xdead), fee); // fee "burned", simulating it never arriving
        } else {
            super._update(from, to, value);
        }
    }
}
