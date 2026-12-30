// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ShieldedPool} from "src/ShieldedPool.sol";
import {PrivateLauncher, PrivateLauncherConfig} from "src/PrivateLauncher.sol";
import {PrivateLauncherFactory} from "src/PrivateLauncherFactory.sol";
import {BuyVerifier} from "src/verifiers/BuyVerifier.sol";
import {ClaimVerifier} from "src/verifiers/ClaimVerifier.sol";
import {MockPortal, MockToken} from "./MockPortal.sol";
import {Fixtures} from "./Fixtures.sol";
import {HasherCode} from "./HasherCode.sol";

/// @notice AliasPad scenario + attack tests. Portal is a labelled MOCK (MockPortal);
///         the real Flap Portal path was proven on BSC Testnet in the spike.
///         ZK proofs are real Groth16 proofs against the fresh phase-2 zkeys (Fixtures.sol).
contract AliasPadTest is Test {
    MockPortal portal;
    PrivateLauncherFactory factory;
    ShieldedPool pool; // 0.1 tBNB
    ShieldedPool smallPool; // 0.01 tBNB
    address guardian = address(0x600D);
    address relayer = address(0xBE1A);
    address attacker = address(0xBAD);

    function setUp() public {
        address hasher = _deployHasher();
        BuyVerifier buyVerifier = new BuyVerifier();
        ClaimVerifier claimVerifier = new ClaimVerifier();
        pool = new ShieldedPool(hasher, address(buyVerifier), 0.1 ether);
        smallPool = new ShieldedPool(hasher, address(buyVerifier), 0.01 ether);
        portal = new MockPortal();
        factory = new PrivateLauncherFactory(address(portal), guardian, address(claimVerifier), hasher);
        pool.authorizeFactory(address(factory), true);
        smallPool.authorizeFactory(address(factory), true);

        vm.deal(address(this), 100 ether);
        uint256[8] memory deps = Fixtures.deposits();
        for (uint256 i = 0; i < 8; i++) pool.deposit{value: 0.1 ether}(deps[i]);
        uint256[3] memory smallDeps = Fixtures.smallDeposits();
        for (uint256 i = 0; i < 3; i++) smallPool.deposit{value: 0.01 ether}(smallDeps[i]);
    }

    function _deployHasher() internal returns (address a) {
        bytes memory code = HasherCode.code();
        assembly {
            a := create(0, add(code, 0x20), mload(code))
        }
        require(a != address(0), "hasher deploy");
    }

    function _createLaunch(uint256 target, uint256 cap, uint256 launchId, ShieldedPool p, bytes32 salt)
        internal
        returns (PrivateLauncher)
    {
        PrivateLauncherConfig memory c = PrivateLauncherConfig({
            name: "AliasPad Test",
            symbol: "ATEST",
            meta: "bafkreitest",
            salt: salt,
            targetRaise: target,
            saleDuration: 7 days,
            epochDuration: 1 hours,
            capPerAlias: cap,
            launchId: launchId,
            shieldedPool: address(p)
        });
        address launcher = portal.newLauncher{value: 0.005 ether}(address(factory), abi.encode(c));
        return PrivateLauncher(payable(launcher));
    }

    function _buy(
        PrivateLauncher l,
        uint256[2] memory a,
        uint256[2][2] memory b,
        uint256[2] memory c,
        uint256[5] memory pub
    ) internal {
        l.buy(a, b, c, pub[0], pub[1], pub[2], pub[4]);
    }

    function _buyA1(PrivateLauncher l) internal {
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA1();
        _buy(l, a, b, c, pub);
    }

    function _launchHappy() internal returns (PrivateLauncher l) {
        l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA1();
        _buy(l, a, b, c, pub);
        (a, b, c, pub) = Fixtures.buyA2();
        _buy(l, a, b, c, pub);
        (a, b, c, pub) = Fixtures.buyA3();
        _buy(l, a, b, c, pub);
        (a, b, c, pub) = Fixtures.buyB1();
        _buy(l, a, b, c, pub);
        (a, b, c, pub) = Fixtures.buyB2(); // fills target -> launches
        _buy(l, a, b, c, pub);
    }

    // ── Deposits ─────────────────────────────────────────────────────────────

    function test_depositWrongDenomReverts() public {
        vm.expectRevert(ShieldedPool.WrongValue.selector);
        pool.deposit{value: 0.01 ether}(12345);
        vm.expectRevert(ShieldedPool.WrongValue.selector);
        smallPool.deposit{value: 0.1 ether}(12345);
    }

    function test_depositDuplicateCommitmentReverts() public {
        uint256[8] memory deps = Fixtures.deposits();
        vm.expectRevert(ShieldedPool.DuplicateCommitment.selector);
        pool.deposit{value: 0.1 ether}(deps[0]);
    }

    function test_poolInvalidDenomReverts() public {
        address hasher = _deployHasher();
        address verifier = address(new BuyVerifier());
        vm.expectRevert(ShieldedPool.InvalidDenom.selector);
        new ShieldedPool(hasher, verifier, 0.05 ether);
    }

    function test_depositCountsAnonymitySet() public view {
        assertEq(pool.depositCount(), 8);
        assertEq(smallPool.depositCount(), 3);
        assertTrue(pool.knownRoot(pool.currentRoot()));
    }

    // ── Happy path: deposit -> buy -> launch (mock Portal) -> claim ─────────

    function test_happyDepositBuyLaunchClaim() public {
        PrivateLauncher l = _launchHappy();
        assertTrue(l.launched());
        assertEq(l.raised(), 0.5 ether);
        assertEq(l.ticketsSold(), 5);
        assertEq(portal.lastPoolQuote(), 0.5 ether);
        assertEq(portal.lastPoolToken(), 800_000 ether);
        assertEq(MockToken(l.token()).balanceOf(address(l)), 200_000 ether);
        assertEq(l.reservePerTicket(), 40_000 ether);
        // Alias registry: 2 aliases, 3 + 2 tickets, no wallets recorded.
        assertEq(l.aliasCount(), 2);

        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.claimA();
        vm.prank(relayer); // relayer submits; payout bound to recipient in proof
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
        assertEq(MockToken(l.token()).balanceOf(Fixtures.RECIPIENT1), 40_000 ether);

        (a, b, c, pub) = Fixtures.claimB();
        vm.prank(relayer);
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT2);
        assertEq(MockToken(l.token()).balanceOf(Fixtures.RECIPIENT2), 40_000 ether);
        assertEq(l.claimsPaid(), 2);
    }

    function test_smallDenomLaunchAndClaim() public {
        PrivateLauncher l = _createLaunch(0.02 ether, 5, 9, smallPool, bytes32(uint256(0xB0B)));
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyD1();
        _buy(l, a, b, c, pub);
        (a, b, c, pub) = Fixtures.buyD2();
        _buy(l, a, b, c, pub);
        assertTrue(l.launched());
        assertEq(l.ticketValue(), 0.01 ether);
        assertEq(l.reservePerTicket(), 100_000 ether);
        (a, b, c, pub) = Fixtures.claimD();
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
        assertEq(MockToken(l.token()).balanceOf(Fixtures.RECIPIENT1), 100_000 ether);
    }

    // ── Refund path ──────────────────────────────────────────────────────────

    function test_refundAfterMissedTarget() public {
        PrivateLauncher l = _createLaunch(1 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        _buyA1(l);
        assertEq(address(l).balance, 0.1 ether);
        vm.warp(block.timestamp + 7 days + 1);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.refundA();
        uint256 before = Fixtures.RECIPIENT1.balance;
        vm.prank(relayer);
        l.claimRefund(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
        assertEq(Fixtures.RECIPIENT1.balance, before + 0.1 ether);
        assertEq(address(l).balance, 0);
    }

    function test_refundBeforeDeadlineReverts() public {
        PrivateLauncher l = _createLaunch(1 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        _buyA1(l);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.refundA();
        vm.expectRevert(PrivateLauncher.RefundUnavailable.selector);
        l.claimRefund(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
    }

    function test_claimBeforeLaunchReverts() public {
        PrivateLauncher l = _createLaunch(1 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        _buyA1(l);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.claimA();
        vm.expectRevert(PrivateLauncher.NotLaunched.selector);
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
    }

    function test_modeSeparationRefundProofCannotClaimTokens() public {
        PrivateLauncher l = _launchHappy();
        // refundA is a mode-4 proof; claimTokens forces mode 3 into public inputs.
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.refundA();
        vm.expectRevert(PrivateLauncher.InvalidProof.selector);
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
        // And claimRefund is closed once launched.
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(PrivateLauncher.RefundUnavailable.selector);
        l.claimRefund(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
    }

    // ── Attack / replay cases ────────────────────────────────────────────────

    function test_doubleSpendRejected() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        _buyA1(l);
        vm.expectRevert(ShieldedPool.NullifierSpent.selector);
        _buyA1(l);
        assertEq(l.ticketsSold(), 1);
    }

    function test_buyProofReplayByAttackerRejected() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA1();
        vm.prank(attacker); // front-run: ticket credits the alias, not the attacker
        _buy(l, a, b, c, pub);
        assertEq(l.ticketsSold(), 1);
        assertEq(l.aliasCount(), 1);
        vm.prank(attacker); // replay
        vm.expectRevert(ShieldedPool.NullifierSpent.selector);
        _buy(l, a, b, c, pub);
    }

    function test_wrongLaunchRejected() public {
        _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        PrivateLauncher other = _createLaunch(0.5 ether, 5, 8, pool, bytes32(uint256(0xBEEF)));
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA1(); // proof bound to launchId 7
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        _buy(other, a, b, c, pub);
    }

    function test_tamperedClaimRecipientRejected() public {
        PrivateLauncher l = _launchHappy();
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.claimA();
        vm.prank(attacker);
        vm.expectRevert(PrivateLauncher.InvalidProof.selector);
        l.claimTokens(a, b, c, pub[0], pub[1], attacker); // redirect attempt
    }

    function test_frontRunClaimPaysBoundRecipientOnly() public {
        PrivateLauncher l = _launchHappy();
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.claimA();
        vm.prank(attacker); // attacker submits first, gains nothing
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
        assertEq(MockToken(l.token()).balanceOf(Fixtures.RECIPIENT1), 40_000 ether);
        assertEq(MockToken(l.token()).balanceOf(attacker), 0);
    }

    function test_claimReplayRejected() public {
        PrivateLauncher l = _launchHappy();
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.claimA();
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
        vm.expectRevert(PrivateLauncher.ClaimAlreadySpent.selector);
        l.claimTokens(a, b, c, pub[0], pub[1], Fixtures.RECIPIENT1);
    }

    function test_unknownBuyRootRejected() public {
        PrivateLauncher l = _launchHappy();
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.claimA();
        vm.expectRevert(PrivateLauncher.UnknownBuyRoot.selector);
        l.claimTokens(a, b, c, 424242, pub[1], Fixtures.RECIPIENT1);
    }

    // ── Cap / oversubscription / epochs / deadline ───────────────────────────

    function test_capExceededRejected() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 2, 7, pool, bytes32(uint256(0xA11CE)));
        _buyA1(l);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA2();
        _buy(l, a, b, c, pub);
        (a, b, c, pub) = Fixtures.buyA3(); // third ticket for same alias, cap 2
        vm.expectRevert(PrivateLauncher.CapExceeded.selector);
        _buy(l, a, b, c, pub);
        // Note not spent: cap rejection happens before pool spend.
        assertFalse(pool.spentNullifier(pub[1]));
    }

    function test_oversubscriptionTargetFullNoteUnspent() public {
        PrivateLauncher l = _createLaunch(0.2 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        _buyA1(l);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA2();
        _buy(l, a, b, c, pub); // fills target, launches
        assertTrue(l.launched());
        (a, b, c, pub) = Fixtures.buyB1(); // excess demand
        vm.expectRevert(PrivateLauncher.TargetFull.selector);
        _buy(l, a, b, c, pub);
        assertFalse(pool.spentNullifier(pub[1])); // excess note simply not spent
        assertEq(l.raised(), 0.2 ether); // raise never exceeds target
    }

    function test_epochClosedBuyRejected() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        vm.warp(block.timestamp + 1 hours + 1); // epoch 2
        assertEq(l.currentEpoch(), 2);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyC1(); // epoch-1 proof
        vm.expectRevert(abi.encodeWithSelector(PrivateLauncher.EpochMismatch.selector, 2));
        _buy(l, a, b, c, pub);
        assertFalse(pool.spentNullifier(pub[1]));
    }

    function test_epoch2BuySucceeds() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        vm.warp(block.timestamp + 1 hours + 1);
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyC1Epoch2();
        _buy(l, a, b, c, pub);
        assertEq(l.ticketsSold(), 1);
    }

    function test_saleClosedAfterDeadline() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(PrivateLauncher.SaleClosed.selector);
        _buyA1(l);
    }

    // ── Factory / config / access control ────────────────────────────────────

    function test_duplicateLaunchIdRejected() public {
        _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        vm.expectRevert(PrivateLauncherFactory.DuplicateLaunchId.selector);
        _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xBEEF)));
    }

    function test_targetNotMultipleOfDenomRejected() public {
        vm.expectRevert(PrivateLauncher.InvalidConfig.selector);
        _createLaunch(0.55 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
    }

    function test_directPoolSpendByEoaRejected() public {
        _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c, uint256[5] memory pub) =
            Fixtures.buyA1();
        vm.prank(attacker);
        vm.expectRevert(ShieldedPool.NotRegisteredLauncher.selector);
        pool.spend(a, b, c, pub[0], pub[1], pub[2], 7, pub[4]);
    }

    function test_registerLaunchUnauthorizedRejected() public {
        vm.prank(attacker);
        vm.expectRevert(ShieldedPool.FactoryNotAuthorized.selector);
        pool.registerLaunch(99, attacker);
    }

    function test_directTransferToLauncherRejected() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        (bool ok,) = address(l).call{value: 0.1 ether}("");
        assertFalse(ok);
        assertEq(address(l).balance, 0);
    }

    function test_initializeDistributionUnauthorized() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        vm.prank(attacker);
        vm.expectRevert(); // onlyHub (NotHub)
        l.initializeDistribution(address(0x1234), 200_000 ether, "", bytes32(0));
    }

    function test_factorySurface() public view {
        assertEq(factory.factorySpecVersion(), "lf-v1");
        assertTrue(factory.launcherDataSchema().fields.length == 10);
        assertTrue(factory.beaconImplementation() != address(0));
    }

    function test_launcherDescription() public {
        PrivateLauncher l = _createLaunch(0.5 ether, 5, 7, pool, bytes32(uint256(0xA11CE)));
        assertTrue(bytes(l.description()).length > 0);
        assertEq(l.creator(), address(this));
        assertEq(l.totalTickets(), 5);
        assertEq(pool.launcherOf(7), address(l));
        assertEq(factory.launcherOf(7), address(l));
    }

    receive() external payable {}
}
