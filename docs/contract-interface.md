# AliasPad — contract interface spec for frontend integration

Chain: **BSC Testnet (97)**. Portal: `0x000042108465206185A077Edc3F3fd2b49060000`.
Deployed 2026-12-30 — addresses below, full record in `docs/deploy-record.json`.
Do not hardcode spike addresses. The retired spike deployer
`0x11B0A4B35A6a01287e5733D437aa7C0488ACa384` must never be used or funded again.

| Contract | Address |
|---|---|
| PoseidonHasher | `0x9d14de87F89Afd3C850f30927036A23A0D042b40` |
| BuyVerifier | `0xDedcF479756F0Af9A8122dB391513fa0fb934b4E` |
| ClaimVerifier | `0x85DF48C62c89A4f222417EA85339DCCd51DA1167` |
| ShieldedPool (0.1 tBNB) | `0xd636933CE0D07C96Fb8660784939A1d47cfDD6ED` |
| ShieldedPool (0.01 tBNB) | `0x2027470965BF9EA0c955038e6d4eCAb4b6c91709` |
| PrivateLauncherFactory | `0xc504D324171832B6E609425373adA5FfDBbB639d` |
| PrivateLauncher (per launch) | from `PrivateLauncherCreated` event / `factory.launcherOf(launchId)` |

ABIs: after `forge build`, JSON ABIs are in `contracts/out/<Contract>.sol/<Contract>.json`
(`ShieldedPool`, `PrivateLauncher`, `PrivateLauncherFactory`). ZK artifacts + public-input
order: `frontend/public/zk/manifest.json` (`alias_buy.{wasm,zkey}`, `alias_claim.{wasm,zkey}`).

## Deploy sequence (run 2026-12-30 via `scripts/deploy-and-seed.mjs`)

1. PoseidonHasher (circomlibjs bytecode: `circuits/build/PoseidonHasher.bytecode.hex`)
2. BuyVerifier, ClaimVerifier
3. ShieldedPool(hasher, buyVerifier, 0.1 ether); ShieldedPool(hasher, buyVerifier, 0.01 ether)
4. PrivateLauncherFactory(portal, guardian `0x00004d58290854c5E9880F4b5B1993c6Ad8b0000`, claimVerifier, hasher)
5. `pool.authorizeFactory(factory, true)` on **both** pools (launch creation reverts otherwise)
6. Optional: `pool.renounceOwnership()` after setup (then no new factory can ever be authorized)

Gas note (spike-measured): deposit ~812k, buy ~1.13M, claim ~285k gas. BSC testnet min tip
0.1 gwei (`--gas-price 100000000 --priority-gas-price 100000000` for forge/cast sends).

## ShieldedPool (one instance per denomination)

```solidity
constructor(address hasher, address buyVerifier, uint256 denom) // denom: 0.01 or 0.1 ether only
function deposit(uint256 commitment) external payable returns (uint256 leafIndex) // msg.value == DENOM exactly
function DENOM() view returns (uint256)
function depositCount() view returns (uint256)        // anonymity-set size for this denom
function currentRoot() view returns (uint256)         // prove buys against this root
function nextLeafIndex() view returns (uint256)
function knownRoot(uint256) view returns (bool)
function spentNullifier(uint256) view returns (bool)
function launcherOf(uint256 launchId) view returns (address)
event Deposit(uint256 indexed commitment, uint256 leafIndex, uint256 root)
event NoteSpent(uint256 indexed launchId, uint256 aliasId, uint256 epoch)
event LaunchRegistered(uint256 indexed launchId, address indexed launcher)
```

`commitment = Poseidon(k, s)`, `k`/`s` random field elements generated and stored **client-side
only** (note backup UX is product-critical: losing `k`/`s`/`id` loses the ticket).
Frontend must rebuild the deposit tree from `Deposit` events (leafIndex order) to get Merkle
paths; zero leaf = 0, depth 20, Poseidon(2) nodes. Root history never expires, but proving
against an old root shrinks the anonymity set — always use `currentRoot` and display
`depositCount` (warn when small).

`spend(...)` is launcher-only; frontend never calls it directly.

## Creating a launch

```solidity
Portal.newLauncher{value: 0.005 ether}(factory, abi.encode(PrivateLauncherConfig))
```
**Single-tuple encoding** — encoding fields as separate args reverts. Salt must be mined
client-side so the predicted token address ends in `7777` (~0.35s expected in JS).
`0.005 ether` = Portal `SALT_LOCK_FEE` (read it live, don't hardcode blindly).

```solidity
struct PrivateLauncherConfig {
    string name; string symbol; string meta;   // meta = IPFS metadata CID
    bytes32 salt;
    uint256 targetRaise;    // exact multiple of pool DENOM; becomes poolQuote
                            // 3.2 ether = 32x0.1 clears graduation floor; 1.6 clears creation floor
    uint256 saleDuration;   // seconds from creation
    uint256 epochDuration;  // seconds per epoch, 0 < epochDuration <= saleDuration
    uint256 capPerAlias;    // >= 1
    uint256 launchId;       // unique, 1 <= launchId < BN254 field; duplicate reverts
    address shieldedPool;   // 0.01 or 0.1 pool instance
}
event PrivateLauncherCreated(address indexed launcher, address indexed creator,
                             uint256 indexed launchId, address shieldedPool, uint256 targetRaise)
```

## PrivateLauncher

```solidity
// Buy one ticket (relayer-safe; ticket credits aliasId from the proof)
function buy(uint256[2] pA, uint256[2][2] pB, uint256[2] pC,
             uint256 root, uint256 nullifierHash, uint256 aliasId, uint256 epoch) external
// Claim reserve tokens for one ticket (mode 3, after launch)
function claimTokens(uint256[2] pA, uint256[2][2] pB, uint256[2] pC,
                     uint256 buyRoot, uint256 claimNullifier, address recipient) external
// Refund one ticket's denomination (mode 4, after deadline, launch missed)
function claimRefund(uint256[2] pA, uint256[2][2] pB, uint256[2] pC,
                     uint256 buyRoot, uint256 claimNullifier, address recipient) external

function currentEpoch() view returns (uint256)  // 1-based
// State: hub, creator, launchSalt, targetRaise, saleDeadline, startTime, epochDuration,
// capPerAlias, launchId, shieldedPool, ticketValue, totalTickets, name, symbol, meta,
// raised, ticketsSold, aliasTickets(aliasId), aliasIds(i), aliasCount(), buyRoot,
// buyNextLeafIndex, knownBuyRoot(root), spentClaimNullifier(n), claimsPaid,
// launched, token, pool, reservePerTicket, TOTAL_SUPPLY, POOL_TOKEN, RESERVE_TOKEN
event TicketBought(uint256 indexed launchId, uint256 aliasId, uint256 epoch,
                   uint256 buyLeafIndex, uint256 aliasTicketCount)
event Launched(address indexed token, address indexed pool, uint256 poolQuote, uint256 poolToken)
event TokensClaimed(address indexed recipient, uint256 amount)
event TicketRefunded(address indexed recipient, uint256 amount)
```

Semantics the UI must reflect:

- **Epochs:** epoch e = `[startTime+(e-1)*epochDuration, startTime+e*epochDuration)`.
  A buy proof is bound to one epoch; if the epoch rolls while proving (~2.3s desktop,
  phone slower — measure), the buy reverts `EpochMismatch(currentEpoch)` and must be
  re-proved. Warn near epoch boundaries.
- **Cap:** `aliasTickets[aliasId] < capPerAlias` enforced; alias = `Poseidon(id, launchId)`,
  same identity secret `id` accumulates tickets under one alias per launch, unlinkable
  across launches. Cap is per-alias, not per-person (Sybil honest limit).
- **Oversubscription:** hard cap. The filling buy launches in the same tx; later buys revert
  `TargetFull`, excess notes stay unspent. No pro-rata — do not promise it in copy.
- **Creator dashboard:** alias IDs + ticket counts only (`aliasIds`/`aliasTickets`/
  `TicketBought` events). No wallets exist in this view by construction.
- **Claims:** buy tree leaf = `Poseidon(aliasId, 1)`, one leaf per ticket in `buyLeafIndex`
  order; rebuild from `TicketBought` events for claim paths. `reservePerTicket` tokens per
  ticket. Recipient is bound in the proof — a relayer/front-runner cannot redirect it.
- **Refunds:** after `saleDeadline` if not launched; exactly `ticketValue` per ticket.

## Proofs (snarkjs Groth16, BN254)

Public-input order (== `publicSignals` order, see `frontend/public/zk/manifest.json`):

- `alias_buy`: `[root, nullifierHash, aliasId, launchId, epoch]`
  private: `k, s, id, pathElements[20], pathIndices[20]`
  `commitment = Poseidon(k,s)`, `nullifierHash = Poseidon(k,1)`, `aliasId = Poseidon(id,launchId)`
- `alias_claim`: `[buyRoot, claimNullifier, launchId, recipient, mode]`
  private: `id, pathElements[20], pathIndices[20]`
  `claimNullifier = Poseidon(id, launchId, mode, leafIndex)`, mode 3 claim / 4 refund;
  alias is never revealed at claim.

Convert with `snarkjs.groth16.exportSolidityCallData` → `(pA, pB, pC, publicSignals)`.
Note `buy()` takes `root, nullifierHash, aliasId, epoch` (launchId supplied by the contract);
`claimTokens/claimRefund` take `buyRoot, claimNullifier, recipient` (mode supplied by contract).

## Errors (custom, decode in UI)

ShieldedPool: `WrongValue`, `DuplicateCommitment`, `CommitmentOutOfField`, `TreeFull`,
`UnknownRoot`, `NullifierSpent` (note already spent), `InvalidProof`,
`NotRegisteredLauncher`, `FactoryNotAuthorized`, `LaunchAlreadyRegistered`, `InvalidDenom`.

PrivateLauncher: `InvalidConfig`, `SaleClosed` (past deadline), `TargetFull` (launched/full),
`EpochMismatch(uint256 currentEpoch)` (re-prove for current epoch), `CapExceeded`,
`LaunchInProgress`, `NotLaunched`, `RefundUnavailable`, `UnknownBuyRoot`,
`ClaimAlreadySpent`, `InvalidProof` (incl. wrong launch / tampered recipient / wrong mode),
`ZeroRecipient`, `DirectTransferRejected`.

PrivateLauncherFactory: `DuplicateLaunchId`, `ZeroAddress`. Portal errors (floor not met,
salt not 7777, etc.) bubble up from `launchTaxTokenV2` inside the filling buy — that buy
reverts atomically and the note is **not** spent; surface the Portal reason and allow retry.
