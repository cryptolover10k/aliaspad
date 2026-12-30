// SPDX-License-Identifier: MIT
pragma solidity ^0.8.13;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {PrivateLauncher, PrivateLauncherConfig} from "./PrivateLauncher.sol";
import {IShieldedPool} from "./Interfaces.sol";
import {LauncherDataSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";

/// @title PrivateLauncherFactory — AliasPad factory for Flap Pool Launch
/// @notice Portal-only creation of PrivateLaunchers (beacon proxies). On creation the factory
///         registers the launchId in its own registry (uniqueness) and in the launch's
///         ShieldedPool (so only that launcher may spend notes into the launch). The factory
///         must be authorized on a pool (ShieldedPool.authorizeFactory) before launches using
///         that pool can be created; otherwise creation reverts atomically.
///
/// @dev No owner/pause/fee functions. The only privileged path is the Flap Guardian upgrading
///      the Launcher implementation via upgradeVaultImplementation (disclosed in README threat
///      model: AliasPad cannot rug via upgrade; the Guardian theoretically can). On BSC Testnet
///      an unenabled factory can create Launchers (spike-proven); mainnet would need Flap
///      audit/enablement — not claimed.
contract PrivateLauncherFactory is LauncherFactoryBase {
    address public immutable hub;
    address public immutable guardian;
    address public immutable beacon;
    address public immutable claimVerifier;
    address public immutable hasher;

    /// @notice launchId => launcher (uniqueness registry).
    mapping(uint256 launchId => address launcher) public launcherOf;
    address[] public launchers;

    event PrivateLauncherCreated(
        address indexed launcher,
        address indexed creator,
        uint256 indexed launchId,
        address shieldedPool,
        uint256 targetRaise
    );
    event FlapLauncherImplementationUpgraded(address implementation);

    error ZeroAddress();
    error DuplicateLaunchId();

    constructor(address hub_, address guardian_, address claimVerifier_, address hasher_) {
        if (hub_ == address(0) || guardian_ == address(0) || claimVerifier_ == address(0) || hasher_ == address(0)) {
            revert ZeroAddress();
        }
        hub = hub_;
        guardian = guardian_;
        claimVerifier = claimVerifier_;
        hasher = hasher_;
        PrivateLauncher impl = new PrivateLauncher();
        beacon = address(new UpgradeableBeacon(address(this), address(impl)));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardian;
    }

    /// @dev msg.value (salt-lock fee) is forwarded to the Launcher, which locks the salt itself.
    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        PrivateLauncherConfig memory config = abi.decode(data, (PrivateLauncherConfig));
        if (launcherOf[config.launchId] != address(0)) revert DuplicateLaunchId();

        launcher = LibClone.deployDeterministicERC1967BeaconProxy(beacon, config.salt);
        PrivateLauncher(payable(launcher)).initialize{value: msg.value}(
            hub, creator, config, claimVerifier, hasher
        );
        launcherOf[config.launchId] = launcher;
        launchers.push(launcher);
        // Reverts if this factory is not authorized on the pool — creation is atomic.
        IShieldedPool(config.shieldedPool).registerLaunch(config.launchId, launcher);
        emit PrivateLauncherCreated(launcher, creator, config.launchId, config.shieldedPool, config.targetRaise);
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapLauncherImplementationUpgraded(newImplementation);
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }

    function launcherCount() external view returns (uint256) {
        return launchers.length;
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "AliasPad private presale: fixed-denomination shielded tickets bought under per-launch alias IDs (ZK proof, no wallets shown). At target the raise + 80% of supply seed the Flap pool; ticket holders claim the 20% reserve by proof to a fresh address. Missed target refunds by proof.";
        schema.isArray = false;
        FieldDescriptor[] memory fields = new FieldDescriptor[](10);
        fields[0] = FieldDescriptor({name: "name", fieldType: "string", description: "Token name", decimals: 0});
        fields[1] = FieldDescriptor({name: "symbol", fieldType: "string", description: "Token symbol", decimals: 0});
        fields[2] =
            FieldDescriptor({name: "meta", fieldType: "string", description: "Metadata URI (IPFS CID)", decimals: 0});
        fields[3] = FieldDescriptor({
            name: "salt",
            fieldType: "bytes32",
            description: "CREATE2 salt; mined so the token address ends in 0x7777",
            decimals: 0
        });
        fields[4] = FieldDescriptor({
            name: "targetRaise",
            fieldType: "uint256",
            description: "tBNB target (exact multiple of pool denomination); becomes pool quote",
            decimals: 18
        });
        fields[5] = FieldDescriptor({
            name: "saleDuration", fieldType: "uint256", description: "Sale window in seconds", decimals: 0
        });
        fields[6] = FieldDescriptor({
            name: "epochDuration", fieldType: "uint256", description: "Buy epoch length in seconds", decimals: 0
        });
        fields[7] = FieldDescriptor({
            name: "capPerAlias", fieldType: "uint256", description: "Max tickets per alias ID", decimals: 0
        });
        fields[8] = FieldDescriptor({
            name: "launchId", fieldType: "uint256", description: "Unique launch id aliases derive from", decimals: 0
        });
        fields[9] = FieldDescriptor({
            name: "shieldedPool",
            fieldType: "address",
            description: "ShieldedPool instance (0.01 or 0.1 tBNB denomination)",
            decimals: 0
        });
        schema.fields = fields;
    }
}
