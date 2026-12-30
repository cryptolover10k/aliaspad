// SPDX-License-Identifier: MIT
pragma solidity ^0.8.13;

import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {IPoseidon, IShieldedPool, IVerifier} from "./Interfaces.sol";

string constant ALIASPAD_TITLE_ZH = unicode"隐私募资发射";
string constant ALIASPAD_TITLE_EN = "AliasPad private presale";
string constant ALIASPAD_SUMMARY_ZH =
    unicode"参与者通过零知识证明以每场发射专属的别名 ID 购买固定面额票据；创作者只能看到别名与票数，看不到钱包。达到目标后 80% 供应与募集资金注入 Flap 池，20% 由持票者凭证明领取至新地址。未达目标则凭证明退款。";
string constant ALIASPAD_SUMMARY_EN =
    "Participants buy fixed-denomination tickets under a per-launch alias ID with a zero-knowledge proof; the creator sees alias IDs and ticket counts, never wallets. At target, the raise and 80% of supply seed the Flap pool and ticket holders claim the 20% reserve to a fresh address with a proof. If the target is missed, tickets refund by proof.";

/// @notice Payload the creator passes to `Portal.newLauncher(factory, abi.encode(PrivateLauncherConfig))`
///         (single tuple encoding — encoding fields separately reverts in the factory decode).
/// @param name          Token name.
/// @param symbol        Token symbol.
/// @param meta          Metadata URI (IPFS CID), passed to the token unchanged.
/// @param salt          CREATE2 launch salt, mined so the token address ends in 0x7777.
/// @param targetRaise   tBNB that must be raised; becomes poolQuote. Must be an exact multiple
///                      of the shielded pool's denomination (e.g. 3.2 tBNB = 32 x 0.1 tickets,
///                      clearing Flap's 3.125 tBNB graduation floor at 80% pool share).
/// @param saleDuration  Seconds from creation until the sale deadline.
/// @param epochDuration Seconds per buy epoch. Buys prove the current epoch; a proof made for
///                      one epoch cannot be submitted in another.
/// @param capPerAlias   Max tickets one alias ID may buy in this launch (Sybil limit, not uniqueness).
/// @param launchId      Creator-chosen unique id (< BN254 field). Aliases derive from it:
///                      aliasId = Poseidon(identitySecret, launchId). Factory enforces uniqueness.
/// @param shieldedPool  The ShieldedPool instance (0.01 or 0.1 tBNB) tickets are spent from.
struct PrivateLauncherConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    uint256 targetRaise;
    uint256 saleDuration;
    uint256 epochDuration;
    uint256 capPerAlias;
    uint256 launchId;
    address shieldedPool;
}

/// @title PrivateLauncher — AliasPad shielded presale Launcher for Flap Pool Launch
/// @notice Participants deposit fixed-denomination notes into a ShieldedPool, then buy tickets
///         here with an alias_buy ZK proof. The chain (and the creator) see only a per-launch
///         aliasId and its ticket count — never a wallet. Each buy forwards exactly one ticket
///         of value from the pool into this contract's raise.
///
///         Oversubscription decision (explicit): buys are capped so the raise can NEVER exceed
///         the target. The buy that fills the target launches in the same transaction; later
///         buys revert TargetFull and their notes stay unspent in the pool (usable elsewhere
///         with a fresh proof). There is no pro-rata clearing and no refund-of-excess note —
///         that would need a change-note circuit. Tradeoff: within an epoch, allocation is
///         first-come until full, not pro-rata; epochs bound proof lifetime and batch the
///         dashboard, they are not an auction. See docs/design-decisions.md.
///
///         Settlement: target met -> launchTaxTokenV2 (80% pool / 20% reserve to this contract);
///         each ticket then claims reserve/totalTickets tokens via an alias_claim proof
///         (mode 3) to a recipient bound inside the proof — relayer-submittable, the alias is
///         never revealed at claim. Target missed by deadline -> each ticket refunds its
///         denomination via alias_claim mode 4 to a fresh recipient. Claim XOR refund is
///         enforced by contract state + mode-separated claim nullifiers.
///
/// @dev Beacon-proxy deployed by PrivateLauncherFactory; implementation upgradeable only by the
///      Flap Guardian (factory's upgradeVaultImplementation). Creator address is public via
///      Flap's encodeCreator extension — participant privacy is the claim, not creator anonymity.
contract PrivateLauncher is LauncherBase, Initializable, IStrategy {
    using SafeTransferLib for address;

    uint256 public constant TOTAL_SUPPLY = 1_000_000 ether;
    /// @notice Pool side: 80% of supply (lowers Flap floors vs 50/50; spike-proven on testnet).
    uint256 public constant POOL_TOKEN = (TOTAL_SUPPLY * 80) / 100;
    /// @notice Reserve side: 20%, delivered here for per-ticket claims.
    uint256 public constant RESERVE_TOKEN = TOTAL_SUPPLY - POOL_TOKEN;
    uint256 public constant DEPTH = 20;
    uint256 internal constant FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 internal constant MODE_CLAIM = 3;
    uint256 internal constant MODE_REFUND = 4;

    address public hub;
    address public creator;
    bytes32 public launchSalt;
    uint256 public targetRaise;
    uint256 public saleDeadline;
    uint256 public startTime;
    uint256 public epochDuration;
    uint256 public capPerAlias;
    uint256 public launchId;
    IShieldedPool public shieldedPool;
    IVerifier public claimVerifier;
    IPoseidon public hasher;
    /// @notice Ticket value = shieldedPool.DENOM() at creation (0.01 or 0.1 tBNB).
    uint256 public ticketValue;
    /// @notice targetRaise / ticketValue.
    uint256 public totalTickets;

    string public name;
    string public symbol;
    string public meta;

    /// @notice tBNB raised so far; never exceeds targetRaise.
    uint256 public raised;
    uint256 public ticketsSold;
    /// @notice Creator-visible registry: aliasId => tickets. No wallets anywhere.
    mapping(uint256 aliasId => uint256 tickets) public aliasTickets;
    uint256[] public aliasIds;

    // Per-launch buy tree: leaf = Poseidon(aliasId, 1), one leaf per ticket.
    uint256[DEPTH] public buyFilledSubtrees;
    uint256[DEPTH] public buyZeros;
    uint256 public buyNextLeafIndex;
    uint256 public buyRoot;
    mapping(uint256 root => bool known) public knownBuyRoot;
    mapping(uint256 claimNullifier => bool spent) public spentClaimNullifier;
    uint256 public claimsPaid;

    bool public launched;
    bool internal launching;
    bool internal distributionInitialized;
    address public token;
    address public pool;
    /// @notice Reserve tokens per ticket, set at launch (floor division; dust stays here).
    uint256 public reservePerTicket;

    event TicketBought(
        uint256 indexed launchId, uint256 aliasId, uint256 epoch, uint256 buyLeafIndex, uint256 aliasTicketCount
    );
    event Launched(address indexed token, address indexed pool, uint256 poolQuote, uint256 poolToken);
    event TokensClaimed(address indexed recipient, uint256 amount);
    event TicketRefunded(address indexed recipient, uint256 amount);

    error InvalidConfig();
    error SaleClosed();
    error TargetFull();
    error EpochMismatch(uint256 currentEpoch);
    error CapExceeded();
    error LaunchInProgress();
    error UnauthorizedDistribution();
    error NotLaunched();
    error RefundUnavailable();
    error UnknownBuyRoot();
    error ClaimAlreadySpent();
    error InvalidProof();
    error ZeroRecipient();
    error EthTransferFailed();
    error DirectTransferRejected();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Called once by the factory. msg.value is the salt-lock fee, paid to the Portal
    ///         from this contract so the Portal records this proxy as the salt locker.
    function initialize(
        address hub_,
        address creator_,
        PrivateLauncherConfig calldata c,
        address claimVerifier_,
        address hasher_
    ) external payable initializer {
        if (hub_ == address(0) || creator_ == address(0) || c.shieldedPool == address(0)) {
            revert InvalidConfig();
        }
        if (claimVerifier_ == address(0) || hasher_ == address(0)) revert InvalidConfig();
        if (c.salt == bytes32(0) || c.targetRaise == 0 || c.saleDuration == 0) revert InvalidConfig();
        if (c.epochDuration == 0 || c.epochDuration > c.saleDuration) revert InvalidConfig();
        if (c.capPerAlias == 0) revert InvalidConfig();
        if (c.launchId == 0 || c.launchId >= FIELD) revert InvalidConfig();

        uint256 denom = IShieldedPool(c.shieldedPool).DENOM();
        if (denom == 0 || c.targetRaise % denom != 0) revert InvalidConfig();

        hub = hub_;
        creator = creator_;
        launchSalt = c.salt;
        targetRaise = c.targetRaise;
        startTime = block.timestamp;
        saleDeadline = block.timestamp + c.saleDuration;
        epochDuration = c.epochDuration;
        capPerAlias = c.capPerAlias;
        launchId = c.launchId;
        shieldedPool = IShieldedPool(c.shieldedPool);
        claimVerifier = IVerifier(claimVerifier_);
        hasher = IPoseidon(hasher_);
        ticketValue = denom;
        totalTickets = c.targetRaise / denom;
        name = c.name;
        symbol = c.symbol;
        meta = c.meta;

        uint256 z = 0;
        for (uint256 i = 0; i < DEPTH; i++) {
            buyZeros[i] = z;
            buyFilledSubtrees[i] = z;
            z = _hash(z, z);
        }
        buyRoot = z;
        knownBuyRoot[z] = true;

        uint256 fee = IPortal(hub_).SALT_LOCK_FEE();
        if (msg.value != fee) revert InvalidConfig();
        IPortal(hub_).lockSalt{value: fee}(c.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = name;
        d.symbol = symbol;
        d.quoteToken = address(0);
        d.targetRaise = targetRaise;
        d.poolTokenRatio = (POOL_TOKEN * 1e18) / TOTAL_SUPPLY;
        d.titleZh = ALIASPAD_TITLE_ZH;
        d.titleEn = ALIASPAD_TITLE_EN;
        d.summaryZh = ALIASPAD_SUMMARY_ZH;
        d.summaryEn = ALIASPAD_SUMMARY_EN;
    }

    function _hash(uint256 a, uint256 b) internal view returns (uint256) {
        return hasher.poseidon([a, b]);
    }

    /// @notice Current buy epoch, 1-based. Epoch e covers
    ///         [startTime + (e-1)*epochDuration, startTime + e*epochDuration).
    function currentEpoch() public view returns (uint256) {
        if (block.timestamp < startTime) return 1;
        return ((block.timestamp - startTime) / epochDuration) + 1;
    }

    function aliasCount() external view returns (uint256) {
        return aliasIds.length;
    }

    // ── Ticket buys ──────────────────────────────────────────────────────────

    /// @notice Buy one ticket with an alias_buy proof. Anyone may submit (relayer-safe):
    ///         the ticket credits `aliasId` from the proof, never the submitter.
    /// @dev Public inputs, circuit order: [root, nullifierHash, aliasId, launchId, epoch];
    ///      launchId is supplied by this contract, so a proof made for another launch fails
    ///      verification here. The buy that fills the target launches in the same tx; if the
    ///      Portal launch reverts, the whole buy (incl. note spend) reverts and can be retried.
    function buy(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 root,
        uint256 nullifierHash,
        uint256 aliasId,
        uint256 epoch
    ) external {
        if (launching) revert LaunchInProgress();
        if (launched) revert TargetFull();
        if (block.timestamp >= saleDeadline) revert SaleClosed();
        if (ticketsSold >= totalTickets) revert TargetFull();
        uint256 cur = currentEpoch();
        if (epoch != cur) revert EpochMismatch(cur);
        if (aliasId >= FIELD) revert InvalidConfig();
        if (aliasTickets[aliasId] >= capPerAlias) revert CapExceeded();

        // Verifies proof, marks nullifier, forwards exactly ticketValue to this contract.
        shieldedPool.spend(pA, pB, pC, root, nullifierHash, aliasId, launchId, epoch);

        if (aliasTickets[aliasId] == 0) aliasIds.push(aliasId);
        aliasTickets[aliasId]++;
        ticketsSold++;
        raised += ticketValue;

        uint256 leafIndex = buyNextLeafIndex++;
        uint256 curNode = _hash(aliasId, 1);
        uint256 idx = leafIndex;
        for (uint256 i = 0; i < DEPTH; i++) {
            if (idx % 2 == 0) {
                buyFilledSubtrees[i] = curNode;
                curNode = _hash(curNode, buyZeros[i]);
            } else {
                curNode = _hash(buyFilledSubtrees[i], curNode);
            }
            idx /= 2;
        }
        buyRoot = curNode;
        knownBuyRoot[curNode] = true;
        emit TicketBought(launchId, aliasId, epoch, leafIndex, aliasTickets[aliasId]);

        if (ticketsSold == totalTickets) _launch();
    }

    // ── Launch + distribution ────────────────────────────────────────────────

    function _launch() private {
        IPortalTypes.CreateTaxTokenParams memory p = _buildParams();
        Distribution memory dist = Distribution({
            target: DistributionTarget.EXPLICIT,
            strategy: address(this),
            amount: uint128(RESERVE_TOKEN),
            configData: ""
        });
        IPortalTypes.CreatorBuyParams memory creatorBuy;
        launching = true;
        (address token_, address pool_) = IPortal(hub).launchTaxTokenV2{value: targetRaise}(p, dist, creatorBuy);
        launching = false;
        launched = true;
        token = token_;
        pool = pool_;
        reservePerTicket = RESERVE_TOKEN / totalTickets;
        emit Launched(token_, pool_, targetRaise, POOL_TOKEN);
    }

    /// @inheritdoc IStrategy
    /// @dev Portal callback inside _launch(): pull the full reserve allowance.
    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32)
        external
        override
        onlyHub
    {
        if (!launching || distributionInitialized) revert UnauthorizedDistribution();
        if (token_ == address(0) || amount != RESERVE_TOKEN) revert InvalidConfig();
        distributionInitialized = true;
        token = token_;
        token_.safeTransferFrom(msg.sender, address(this), amount);
        emit FlapDistributionInitialized(token_, amount);
    }

    // ── Claims / refunds (alias_claim proof, relayer-submittable) ───────────

    /// @notice Claim one ticket's reserve tokens to `recipient` (bound in the proof).
    /// @dev Public inputs, circuit order: [buyRoot, claimNullifier, launchId, recipient, mode=3].
    ///      The alias is never revealed. Front-running this proof only pays the bound recipient.
    function claimTokens(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 buyRoot_,
        uint256 claimNullifier,
        address recipient
    ) external {
        if (!launched) revert NotLaunched();
        _verifyClaim(pA, pB, pC, buyRoot_, claimNullifier, recipient, MODE_CLAIM);
        claimsPaid++;
        token.safeTransfer(recipient, reservePerTicket);
        emit TokensClaimed(recipient, reservePerTicket);
    }

    /// @notice Refund one ticket's denomination after a missed target, to a fresh recipient.
    /// @dev Same proof shape with mode=4. Available only after the deadline and only if the
    ///      launch never happened; the raise held here backs every refund 1:1.
    function claimRefund(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 buyRoot_,
        uint256 claimNullifier,
        address recipient
    ) external {
        if (launched || block.timestamp < saleDeadline) revert RefundUnavailable();
        _verifyClaim(pA, pB, pC, buyRoot_, claimNullifier, recipient, MODE_REFUND);
        claimsPaid++;
        (bool ok,) = recipient.call{value: ticketValue}("");
        if (!ok) revert EthTransferFailed();
        emit TicketRefunded(recipient, ticketValue);
    }

    function _verifyClaim(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 buyRoot_,
        uint256 claimNullifier,
        address recipient,
        uint256 mode
    ) internal {
        if (recipient == address(0)) revert ZeroRecipient();
        if (!knownBuyRoot[buyRoot_]) revert UnknownBuyRoot();
        if (spentClaimNullifier[claimNullifier]) revert ClaimAlreadySpent();
        uint256[5] memory pub =
            [buyRoot_, claimNullifier, launchId, uint256(uint160(recipient)), mode];
        if (!claimVerifier.verifyProof(pA, pB, pC, pub)) revert InvalidProof();
        spentClaimNullifier[claimNullifier] = true;
    }

    /// @dev Only the shielded pool may send tBNB here (ticket forwards). Direct sends revert
    ///      so the raise can never be inflated or stranded by a plain transfer.
    receive() external payable {
        if (msg.sender != address(shieldedPool)) revert DirectTransferRejected();
    }

    // ── Launch parameters (spike-proven shape: 3%/5% tax, 10/15/75 fee split) ──

    function _buildParams() private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        p.totalSupply = TOTAL_SUPPLY;
        p.salt = launchSalt;
        p.quoteToken = address(0);
        p.dexId = 0;
        p.poolQuote = targetRaise;
        p.poolToken = POOL_TOKEN;
        p.buyTaxRate = 300;
        p.sellTaxRate = 500;
        p.taxDuration = 30 days;
        p.antiFarmerDuration = 1 days;
        p.feeConfigs = _feeConfigs();
        p.antiSniperMode = 0;
        p.exemptWindow = 0;
        p.exemptAddrs = new address[](0);
        p.creatorBuyQuote = 0;
        // Creator address is public in Flap's launch event (honest limit; participants stay private).
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
        p.commissionReceiver = address(0);
    }

    function _feeConfigs() private pure returns (IPortalTypes.FeeConfig[] memory fees) {
        fees = new IPortalTypes.FeeConfig[](3);
        fees[0] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.DEFLATION, bps: 1000, configData: ""});
        fees[1] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.LP_BPS, bps: 1500, configData: ""});
        fees[2] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.DIVIDEND,
            bps: 7500,
            configData: abi.encode(
                IPortalTypes.FeeConfigDividend({dividendToken: address(0), minimumShareBalance: TOTAL_SUPPLY / 1000})
            )
        });
    }
}
