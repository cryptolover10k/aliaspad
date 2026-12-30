// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoseidon, IVerifier} from "./Interfaces.sol";

/// @title ShieldedPool — AliasPad fixed-denomination shielded deposit pool (BSC Testnet)
/// @notice One instance per denomination: deploy two instances, 0.01 tBNB and 0.1 tBNB.
///         The alias_buy circuit is denomination-agnostic (a note is a note); denomination
///         separation comes from separate trees/roots per instance, so a 0.01 note can never
///         be spent as a 0.1 ticket — its commitment simply is not in the 0.1 tree. A launch
///         is bound to exactly one pool instance, so every ticket in a launch has equal value
///         and reserve claims are equal per ticket.
///
///         Flow: deposit(commitment = Poseidon(k, s)) with exactly DENOM. Later, a registered
///         PrivateLauncher calls spend() with an alias_buy proof; the pool verifies membership
///         + nullifier + alias binding, marks the nullifier spent, and forwards exactly DENOM
///         to that launcher (the raise). The pool never learns which deposit a spend came from.
///
/// @dev Owner powers (disclosed): the deployer can authorize/deauthorize launcher factories
///      (authorizeFactory) and renounce. The owner cannot move pool funds, pause deposits, or
///      change DENOM/verifier/hasher (all immutable). Root history never expires (Tornado-style):
///      a proof against an old root is valid but its anonymity set is the deposit count at that
///      root — frontends must prove against the latest root and display the set size.
contract ShieldedPool {
    uint256 public constant DEPTH = 20;
    uint256 internal constant FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;

    IPoseidon public immutable hasher;
    IVerifier public immutable buyVerifier;
    /// @notice Fixed note value: 0.01 ether or 0.1 ether (tBNB on BSC Testnet).
    uint256 public immutable DENOM;
    address public owner;

    // Incremental Poseidon Merkle tree (filled-subtrees), zero leaf = 0.
    uint256[DEPTH] public filledSubtrees;
    uint256[DEPTH] public zeros;
    uint256 public nextLeafIndex;
    uint256 public currentRoot;
    mapping(uint256 root => bool known) public knownRoot;
    mapping(uint256 commitment => bool seen) public knownCommitment;
    mapping(uint256 nullifierHash => bool spent) public spentNullifier;

    /// @notice Factories allowed to register launches (set by owner at deploy time).
    mapping(address factory => bool authorized) public authorizedFactory;
    /// @notice launchId => the only launcher allowed to spend notes into that launch.
    mapping(uint256 launchId => address launcher) public launcherOf;

    event Deposit(uint256 indexed commitment, uint256 leafIndex, uint256 root);
    event NoteSpent(uint256 indexed launchId, uint256 aliasId, uint256 epoch);
    event FactoryAuthorized(address indexed factory, bool authorized);
    event LaunchRegistered(uint256 indexed launchId, address indexed launcher);
    event OwnershipRenounced();

    error NotOwner();
    error InvalidDenom();
    error WrongValue();
    error CommitmentOutOfField();
    error DuplicateCommitment();
    error TreeFull();
    error FactoryNotAuthorized();
    error LaunchAlreadyRegistered();
    error NotRegisteredLauncher();
    error UnknownRoot();
    error NullifierSpent();
    error InvalidProof();
    error TransferFailed();

    constructor(address hasher_, address buyVerifier_, uint256 denom_) {
        if (denom_ != 0.01 ether && denom_ != 0.1 ether) revert InvalidDenom();
        hasher = IPoseidon(hasher_);
        buyVerifier = IVerifier(buyVerifier_);
        DENOM = denom_;
        owner = msg.sender;
        uint256 z = 0;
        for (uint256 i = 0; i < DEPTH; i++) {
            zeros[i] = z;
            filledSubtrees[i] = z;
            z = _hash(z, z);
        }
        currentRoot = z;
        knownRoot[z] = true;
    }

    function _hash(uint256 a, uint256 b) internal view returns (uint256) {
        return hasher.poseidon([a, b]);
    }

    // ── Admin (factory authorization only; no fund powers) ──────────────────

    function authorizeFactory(address factory, bool authorized) external {
        if (msg.sender != owner) revert NotOwner();
        authorizedFactory[factory] = authorized;
        emit FactoryAuthorized(factory, authorized);
    }

    function renounceOwnership() external {
        if (msg.sender != owner) revert NotOwner();
        owner = address(0);
        emit OwnershipRenounced();
    }

    /// @notice Called by an authorized PrivateLauncherFactory when a launch is created.
    function registerLaunch(uint256 launchId, address launcher) external {
        if (!authorizedFactory[msg.sender]) revert FactoryNotAuthorized();
        if (launcherOf[launchId] != address(0)) revert LaunchAlreadyRegistered();
        launcherOf[launchId] = launcher;
        emit LaunchRegistered(launchId, launcher);
    }

    // ── Deposits ─────────────────────────────────────────────────────────────

    /// @notice Deposit exactly DENOM against a note commitment Poseidon(k, s).
    /// @dev The commitment is the only thing recorded; it cannot be linked to the alias
    ///      or claim that later spends the note. Duplicate commitments revert so a note
    ///      secret can never strand a second deposit behind one nullifier.
    function deposit(uint256 commitment) external payable returns (uint256 leafIndex) {
        if (msg.value != DENOM) revert WrongValue();
        if (commitment >= FIELD) revert CommitmentOutOfField();
        if (knownCommitment[commitment]) revert DuplicateCommitment();
        if (nextLeafIndex >= (1 << DEPTH)) revert TreeFull();
        knownCommitment[commitment] = true;

        leafIndex = nextLeafIndex++;
        uint256 cur = commitment;
        uint256 idx = leafIndex;
        for (uint256 i = 0; i < DEPTH; i++) {
            if (idx % 2 == 0) {
                filledSubtrees[i] = cur;
                cur = _hash(cur, zeros[i]);
            } else {
                cur = _hash(filledSubtrees[i], cur);
            }
            idx /= 2;
        }
        currentRoot = cur;
        knownRoot[cur] = true;
        emit Deposit(commitment, leafIndex, cur);
    }

    /// @notice Number of deposits so far = current anonymity-set size for this denom.
    function depositCount() external view returns (uint256) {
        return nextLeafIndex;
    }

    // ── Spends (launcher-only) ───────────────────────────────────────────────

    /// @notice Verify an alias_buy proof and forward one ticket's value to the launcher.
    /// @dev Public inputs, in circuit order: [root, nullifierHash, aliasId, launchId, epoch].
    ///      Only the registered launcher for `launchId` may call this, and the value goes to
    ///      that launcher — a proof can never be redirected to a different launch or wallet.
    ///      Front-running a buy proof is harmless: the ticket credits the alias in the proof,
    ///      not the submitter.
    function spend(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 root,
        uint256 nullifierHash,
        uint256 aliasId,
        uint256 launchId,
        uint256 epoch
    ) external {
        if (launcherOf[launchId] != msg.sender) revert NotRegisteredLauncher();
        if (!knownRoot[root]) revert UnknownRoot();
        if (spentNullifier[nullifierHash]) revert NullifierSpent();
        uint256[5] memory pub = [root, nullifierHash, aliasId, launchId, epoch];
        if (!buyVerifier.verifyProof(pA, pB, pC, pub)) revert InvalidProof();
        spentNullifier[nullifierHash] = true;
        (bool ok,) = msg.sender.call{value: DENOM}("");
        if (!ok) revert TransferFailed();
        emit NoteSpent(launchId, aliasId, epoch);
    }

    /// @dev No plain transfers in: every wei in the pool must back exactly one note.
    receive() external payable {
        revert WrongValue();
    }
}
