// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ClonesUpgradeable} from "@openzeppelin-contracts-upgradeable/proxy/ClonesUpgradeable.sol";
import {ShieldedPool} from "src/ShieldedPool.sol";
import {PrivateLauncher, PrivateLauncherConfig} from "src/PrivateLauncher.sol";
import {PrivateLauncherFactory} from "src/PrivateLauncherFactory.sol";
import {BuyVerifier} from "src/verifiers/BuyVerifier.sol";
import {ClaimVerifier} from "src/verifiers/ClaimVerifier.sol";
import {IPortal} from "src/flap/IPortal.sol";
import {ForkFixtures} from "./ForkFixtures.sol";
import {HasherCode} from "./HasherCode.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
}

/// @notice FORK evidence (not mock): full AliasPad journey against the LIVE BSC Testnet
///         Flap Portal — create launcher via Portal (unenabled factory, as spike-proven on
///         testnet), 32 shielded ticket buys (3.2 tBNB, clears graduation floor), launch,
///         reserve claim by ZK proof. Skipped unless BSC_TESTNET_RPC_URL is set:
///         BSC_TESTNET_RPC_URL=https://bsc-testnet-dataseed.bnbchain.org forge test --match-contract AliasPadForkTest
contract AliasPadForkTest is Test {
    address constant PORTAL = 0x000042108465206185A077Edc3F3fd2b49060000;
    address constant GUARDIAN = 0x00004d58290854c5E9880F4b5B1993c6Ad8b0000;
    address constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;

    function _mineSalt(bytes32 seed) internal pure returns (bytes32 salt) {
        for (uint256 i = 1;; ++i) {
            salt = keccak256(abi.encode(seed, i));
            if (uint16(uint160(ClonesUpgradeable.predictDeterministicAddress(TOKEN_IMPL, salt, PORTAL))) == 0x7777) {
                return salt;
            }
        }
    }

    function test_fork_fullJourneyLivePortal() public {
        string memory rpc = vm.envOr("BSC_TESTNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        require(block.chainid == 97, "not BSC testnet");
        IPortal portal = IPortal(PORTAL);

        bytes memory code = HasherCode.code();
        address hasher;
        assembly {
            hasher := create(0, add(code, 0x20), mload(code))
        }
        ShieldedPool pool = new ShieldedPool(hasher, address(new BuyVerifier()), 0.1 ether);
        PrivateLauncherFactory factory =
            new PrivateLauncherFactory(PORTAL, GUARDIAN, address(new ClaimVerifier()), hasher);
        pool.authorizeFactory(address(factory), true);

        vm.deal(address(this), 100 ether);
        uint256[32] memory deps = ForkFixtures.deposits();
        for (uint256 i = 0; i < 32; i++) pool.deposit{value: 0.1 ether}(deps[i]);
        assertEq(pool.depositCount(), 32);

        PrivateLauncherConfig memory c = PrivateLauncherConfig({
            name: "AliasPad Fork",
            symbol: "AFORK",
            meta: "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq",
            salt: _mineSalt("aliaspad-fork"),
            targetRaise: 3.2 ether,
            saleDuration: 7 days,
            epochDuration: 1 days,
            capPerAlias: 32,
            launchId: 77,
            shieldedPool: address(pool)
        });
        uint256 fee = portal.SALT_LOCK_FEE();
        address launcherAddr = portal.newLauncher{value: fee}(address(factory), abi.encode(c));
        PrivateLauncher launcher = PrivateLauncher(payable(launcherAddr));
        assertEq(portal.getLauncher(launcherAddr).launcherFactory, address(factory));
        assertEq(launcher.totalTickets(), 32);

        ForkFixtures.Proof[32] memory buys = ForkFixtures.buys();
        for (uint256 i = 0; i < 32; i++) {
            ForkFixtures.Proof memory p = buys[i];
            launcher.buy(p.a, p.b, p.c, p.pub[0], p.pub[1], p.pub[2], p.pub[4]);
        }
        assertTrue(launcher.launched(), "launched at target");
        assertEq(launcher.raised(), 3.2 ether);
        address token = launcher.token();
        assertTrue(token.code.length > 0);
        assertEq(uint16(uint160(token)), 0x7777, "vanity suffix");
        assertEq(IERC20Like(token).balanceOf(address(launcher)), 200_000 ether, "reserve");
        assertEq(IERC20Like(token).balanceOf(launcher.pool()), 800_000 ether, "pool token side");
        assertEq(launcher.reservePerTicket(), 6_250 ether);

        ForkFixtures.Proof memory claim = ForkFixtures.claim();
        launcher.claimTokens(
            claim.a, claim.b, claim.c, claim.pub[0], claim.pub[1], address(0x1111111111111111111111111111111111111111)
        );
        assertEq(
            IERC20Like(token).balanceOf(address(0x1111111111111111111111111111111111111111)),
            6_250 ether,
            "claim payout"
        );
    }
}
