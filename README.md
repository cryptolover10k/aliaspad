# AliasPad — Launch under an alias

**Privacy-powered token launches on Flap, where the creator sees alias IDs and
ticket counts — never wallets.**

I built AliasPad for the BNB Chain Privacy Hackathon (Flap track), team
GovMind. Participants deposit a fixed-denomination ticket into a shielded
pool, buy into a launch under a per-launch alias ID with a zero-knowledge
proof, and claim their share of the reserve to a fresh address — again by
proof, without ever revealing which alias was theirs. If the launch misses
its target, the same proof machinery refunds the ticket.

**BSC Testnet only (chain 97). tBNB has no value. Nothing here is mainnet,
and no real funds are involved anywhere in this repository or the demo.**

- Live demo: https://aliaspad.govmind.xyz (static site, client-side proving, no backend)
- Demo launch #1 "AliasPad Demo" ($ADEMO): **graduated** — 3.2 / 3.2 tBNB
  raised by 32 shielded tickets under 8 aliases, token live in its Flap
  pool, reserve claims open (3 claimed by ZK proof, 29 tickets still
  claimable). The demo aliases were seeded by me to complete the raise —
  labelled as such, not organic users
- Refund demo launch #2 ($AREF): bought, missed target, refunded by ZK proof
  on real BSC Testnet (tx hashes below)

### Who it's for

- **Launch creators** who want a presale that does not hand them — or anyone
  watching — a list of their buyers' wallets. The creator dashboard is alias
  IDs and ticket counts, by construction. There is no wallet list to leak,
  sell, or be compelled to produce.
- **Participants** who do not want a launch buy tied to their main wallet:
  not by the creator, not by other buyers, not by snipers watching the raise.
  A fixed denomination kills amount-correlation; the alias is unlinkable
  across launches; the claim never reveals the alias.
- **Flap** as a Pool Launch building block: AliasPad is a Launcher factory.
  The raise, the 80/20 pool/reserve split, the 7777 vanity token and the
  burned LP are Flap's own machinery — I only replaced *who is allowed to
  contribute and what the chain learns about them*.

### What only AliasPad does

A normal Flap presale contribution is a public transfer from a named wallet:
creator and chain see exactly who put in how much. AliasPad inserts a
shielded fixed-denomination pool and two Groth16 circuits between the wallet
and the launch:

1. **Deposit** exactly 0.1 tBNB (or 0.01 in the small pool) against a note
   commitment `Poseidon(k, s)`. The chain sees a hash, nothing else.
2. **Buy** with an `alias_buy` proof: "I own an unspent deposit" — revealing
   only a nullifier and `aliasId = Poseidon(identitySecret, launchId)`. The
   ticket credits the alias, not the submitter, so anyone (a relayer, a
   friend, a fresh gas wallet) can submit the proof and cannot steal or
   redirect it. Epochs bound proof lifetime; a per-alias cap limits how many
   tickets one alias can take.
3. **Launch**: the buy that fills the target launches in the same
   transaction — raise + 80% of supply seed the Flap pool, LP burned, 20%
   reserve delivered to the Launcher for claims. Hard cap: the raise can
   never exceed the target, later buys revert and their notes stay unspent.
4. **Claim** with an `alias_claim` proof (mode 3): reserve tokens per ticket
   to a recipient bound *inside* the proof. The alias is never revealed, so
   the claim address cannot be walked back to the alias or the deposit.
   Missed target: mode 4 refunds exactly one denomination per ticket.

### What the evidence shows

Everything below is a real BSC Testnet transaction or a labelled local/fork
result. Full record: [`docs/deploy-record.json`](docs/deploy-record.json).

**Deployed 2026-12-30 (chain 97, deployer
`0x33c1Fb2CC778898066f59Ec07cCD8E9f25f79c63`, a disposable testnet key —
not my wallet):**

| Contract | Address | Deploy tx | Gas |
|---|---|---|---|
| PoseidonHasher | `0x9d14de87F89Afd3C850f30927036A23A0D042b40` | `0xa3fd22b2…33764` | 2,157,126 |
| BuyVerifier | `0xDedcF479756F0Af9A8122dB391513fa0fb934b4E` | `0xe873cb55…0d70ed` | 425,480 |
| ClaimVerifier | `0x85DF48C62c89A4f222417EA85339DCCd51DA1167` | `0x322b87d5…d4186e5f` | 425,708 |
| ShieldedPool 0.1 tBNB | `0xd636933CE0D07C96Fb8660784939A1d47cfDD6ED` | `0xb7e679de…4164ef` | 2,514,148 |
| ShieldedPool 0.01 tBNB | `0x2027470965BF9EA0c955038e6d4eCAb4b6c91709` | `0x3a96b112…e384360e4faf3` | 2,514,122 |
| PrivateLauncherFactory | `0xc504D324171832B6E609425373adA5FfDBbB639d` | `0x9d1c2a32…99716c862` | 5,151,564 |
| Factory authorized on both pools | — | `0x3b217edc…c55f34`, `0xd8cae880…8b289` | 47,776 each |

**Demo launch #1 — AliasPad Demo ($ADEMO), target 3.2 tBNB (32 tickets,
clears Flap's graduation floor at 80% pool share), cap 5/alias, 14-day sale,
1-day epochs:**

| Step | Tx | Gas |
|---|---|---|
| `Portal.newLauncher` + 0.005 tBNB salt lock (predicted token `0x80f35397…1f57777`) | `0x03b6ad57…9773c6` | 2,257,950 |
| Deposit 0.1 tBNB note (commitment only) | `0xeaaa9c7c…ad2230` | 856,366 |
| `alias_buy` proof → buy 1 ticket under alias `12659693…4271` | `0xd80de7a1…aadaab` | 1,274,508 |

**Completion (2026-12-30):** I seeded the remaining 31 tickets myself —
7 fresh demo aliases (5/5/5/5/5/5/1 tickets, cap respected), each a real
0.1 tBNB shielded deposit + `alias_buy` proof, interleaved. These are my
own seeded aliases completing a demo raise, **not organic users**, and the
site/README label them that way. The filling buy launched in the same
transaction:

| Step | Tx | Gas |
|---|---|---|
| 31 seeded deposits + 31 `alias_buy` buys (all hashes in deploy record) | `0x3028c4d6…15336` … | ~0.81M / ~1.13M each |
| Filling buy → launch (token `0x80f35397…1f57777`, exactly as predicted) | `0x66166906…fe55ad` | 5,421,560 |
| ZK claim, seeded alias #1, 6,250 ADEMO → fresh recipient | `0x7e527f8e…ba53` | 446,126 |
| ZK claim, seeded alias #2, 6,250 ADEMO → fresh recipient | `0x1570e21e…5fbcb4` | 411,950 |
| ZK claim, seeded alias #3, 6,250 ADEMO → fresh recipient | `0xd89f0172…1323` | 411,938 |

State read back from chain after completion: raised 3.2 / 3.2 tBNB, tickets
sold 32, alias count 8, pool anonymity set 32 deposits, `launched = true`.
Token $ADEMO `0x80f35397b82FC93Cd8060BB6dfd84a75E1f57777` (1,000,000
supply); Flap pool `0x2E86FAC9Bce59bc58A84C230a0F71ae83768e368` seeded
800,000 ADEMO / 3.2 WBNB (80/20), LP minted to the dead address (burned;
launcher and deployer hold 0 LP). Reserve 200,000 ADEMO held by the
Launcher, 6,250 per ticket; 3 tickets claimed by proof to fresh addresses
(relayer-style submission, recipient bound in proof), 181,250 ADEMO /
29 tickets still claimable so the claimable state is visible to judges.

**Refund demo launch #2 — AliasPad Refund Demo ($AREF), 0.01 pool, target
0.02 tBNB, 180-second sale:**

| Step | Tx | Gas |
|---|---|---|
| `Portal.newLauncher` + salt lock | `0x1e91d0a9…8f5024` | 2,241,574 |
| Deposit 0.01 tBNB note | `0x137b862f…f56f86c` | 856,354 |
| `alias_buy` proof → buy 1 ticket | `0x91d53fbc…cc86487` | 1,274,508 |
| Target missed → `alias_claim` mode 4 refund of 0.01 tBNB | `0x0eaabac9…21336c` | 322,248 |

**Spikes that de-risked the build (2026-12-30, before the product):**

- Flap leg, real BSC Testnet: factory deploy → `Portal.newLauncher` by an
  *unenabled* factory (testnet is open; mainnet is not) → salt lock →
  contributions → graduated launch at exactly the 3.125 tBNB floor → token
  at the predicted `…7777` address → burned-LP pool (800,000 / 3.125 WBNB)
  → reserve claim → pool trade with 3% buy tax accrued. Launch tx
  `0x302693fc…21e953`, claim `0x740e41e8…35479`, trade `0xb369b3fd…736c0`.
  Tax *dispatch* to fee slots was not exercised on real testnet (accrued tax
  below the liquidation threshold) — fork-proven only, labelled as such.
- ZK leg: both circuits compiled, Groth16 setup, Node proving ~2.3 s,
  Solidity verifiers deployed to real BSC Testnet, a real buy proof verified
  as a transaction (`0xd02edbede…b0583c`, 242,488 gas), tampered-recipient
  claim proof rejected by the live verifier. Spike keys were then discarded
  — the deployed verifiers come from the fresh ceremony below.

**Tests (local, labelled):**

- `forge test`: **30 passed, 0 failed, 1 skipped** — deposit→buy→launch
  (mock Portal, labelled)→claim, small-denomination launch+claim, refund
  path, double-spend, buy-proof replay/front-run, wrong-launch, tampered
  recipient, front-run claim pays bound recipient only, claim replay, cap
  exceeded (note unspent), oversubscription/target-full (note unspent),
  epoch-closed rejected + epoch-2 succeeds, sale-closed, claim-before-launch,
  refund-before-deadline, mode separation, unknown buy root, duplicate
  launchId/commitment, invalid denomination/target, unauthorized
  spend/register/distribution, direct-transfer rejection, factory surface.
- Fork test against the **live** BSC Testnet Portal: **1 passed** — Portal
  creates the Launcher, 32 shielded buys (3.2 tBNB) fill the target, the
  filling buy launches (token `…7777`, pool 800k, reserve 200k), ZK claim
  pays 6,250 reserve tokens. Real Groth16 proofs throughout.

### Measured

Proving with the **deployed ceremony artifacts** (fresh phase-2, see below):

| Where | alias_buy | alias_claim |
|---|---|---|
| Node (this VM, real demo/refund proofs) | 2.76–3.44 s | 2.76 s self-test, 4.07 s refund |
| Headless Chromium (throttled VM, self-test) | 3.08–3.65 s | 2.92–3.30 s |
| Phone | **unmeasured** — do not trust short epochs on a phone until measured | |

Salt mining (7777 suffix): ~0.35–1.9 s headless/Node (10k–82k tries;
expected 65,536). Artifact download: buy wasm 1.8 MB + zkey 5.2 MB, claim
wasm 2.3 MB + zkey 5.3 MB, lazy-loaded only when proving.

Gas on BSC Testnet at 0.1 gwei is negligible in tBNB (deposit 856k, buy
1.27M, refund 322k). At mainnet-like prices those Poseidon tree inserts are
the dominant cost — depth 20 means 20 hashes per insert. That is a real UX
cost to optimise (shallower tree, batched roots) before any mainnet version,
not a footnote to hide.

### Check it yourself in 2 minutes

1. Open the demo, launch #1: launched, raised 3.2 / 3.2, eight aliases
   (seeded by me to complete the demo — labelled), anonymity set 32.
   Every value is read from chain in your browser.
2. Click the Launcher address → BSC Testnet explorer. Compare `raised()`,
   `aliasCount()`, and the `TicketBought` event (alias ID + counts, no
   wallet) with the deposit tx (commitment + 0.1 tBNB, no alias).
3. Join page → "Run local proving self-test": both circuits prove in your
   browser with the deployed artifacts and send nothing.
4. Refund demo #2 on the explorer: buy, deadline, refund — the refund
   recipient is in the proof, the alias is nowhere in the claim tx.

### For the judges

- The privacy claim is **participant privacy + creator/dev blindness**: the
  creator, other participants, and I as the operator see alias IDs and
  totals only. It is **not creator anonymity** — Flap publishes the real
  creator address at launch, and the UI says so on the Create screen.
- The graduated-launch path is proven three ways: real testnet spike
  (non-ZK), fork test against the live Portal with real ZK proofs (32 buys →
  launch → claim), and the live demo launch itself — 32 shielded tickets
  under 8 aliases (seeded by me, labelled), graduated into its Flap pool,
  with 3 reserve claims paid by ZK proof and 29 tickets still claimable.
- Honest limits are in the UI where they bite (small anonymity set, Sybil
  cap, demo-launch placeholder metadata CID, no relayer deployed), not only in this file.

## Architecture

```
wallet ──deposit 0.1──▶ ShieldedPool (0.1) ──spend(proof)──▶ PrivateLauncher ──launchTaxTokenV2──▶ Flap Portal
             commitment        │  ▲ alias_buy proof                 │  ▲ alias_claim proof (mode 3/4)
                               │  └────────────── frontend (static, client-side proving)
creator ──Portal.newLauncher(factory, config)──▶ PrivateLauncherFactory ──▶ PrivateLauncher (beacon proxy)
```

- **`contracts/src/ShieldedPool.sol`** — one instance per denomination
  (0.01 / 0.1 tBNB; constructor rejects others). Depth-20 Poseidon Merkle
  tree, root history, nullifier registry, duplicate-commitment guard.
  `spend()` is launcher-only and forwards exactly one denomination. The
  owner can only authorize factories — no fund powers — and can renounce.
  Denomination separation is by separate trees, so a 0.01 note can never be
  spent as a 0.1 ticket and every ticket in a launch is equal-value.
- **`contracts/src/PrivateLauncher.sol`** — Flap `LauncherBase` +
  distribution strategy. Epoch-window ticket buys, per-alias cap, alias
  registry (IDs + counts only), per-launch buy tree `Poseidon(aliasId, 1)`,
  target met → `launchTaxTokenV2` 80/20 inside the filling buy, reserve
  claims and refunds by `alias_claim` proof. Direct tBNB transfers revert.
- **`contracts/src/PrivateLauncherFactory.sol`** — beacon proxies, launchId
  uniqueness, atomic pool registration. Only the Flap Guardian can upgrade
  the Launcher implementation; I cannot rug via upgrade, the Guardian
  theoretically can — stated, not hidden.
- **`circuits/`** — `alias_buy` (5,630 constraints) and `alias_claim`
  (5,687), BN254 Groth16, Poseidon. Public inputs:
  buy `[root, nullifierHash, aliasId, launchId, epoch]`,
  claim `[buyRoot, claimNullifier, launchId, recipient, mode]`.
- **`frontend/`** — Vite + vanilla JS + ethers v6. Screens: Launches,
  Create (client-side 7777 salt mining), Launch detail (aliases, raised,
  epoch countdown, proof panel read from chain), Join privately (local
  identity/note, deposit, in-browser proving, wallet-submit or copy-payload
  for a relayer), My notes (localStorage, backup export/import, claim/refund
  to a fresh recipient). Runtime config in `public/config.json`; ABIs in
  `public/abi/`; proving artifacts in `public/zk/` with hashes in
  `manifest.json`. Interface spec: `docs/contract-interface.md`.

Design decisions (denominations, hard-cap oversubscription instead of
pro-rata, epoch semantics) are recorded in `docs/design-decisions.md`.

## Setup ceremony — disclosed, single contribution, testnet only

Phase 1 is the Hermez public powers-of-tau file. Phase 2 was **one fresh
contribution per circuit by me as builder** (2026-12-30; spike keys
discarded, entropy generated in-process and never stored;
`verifyFromR1cs = true` for both). Transcript and hashes:
`docs/ceremony-transcript.json`, disclosure: `docs/ceremony.md`.
Final zkey SHA-256: `alias_buy f893849c…851783c`,
`alias_claim 81773a0a…df4eb72` — the frontend artifacts match these hashes
and the deployed verifiers.

Honest consequence: Groth16 security needs at least one honest phase-2
contributor who destroys their toxic waste. Here that trust rests entirely
on my contribution having been discarded as described. Anyone who retained
it could forge buy/claim proofs. That is acceptable only for a testnet
hackathon demo with no real funds. **Before any mainnet or real-value use:
multi-party phase-2 ceremony with independent contributors and a public
beacon, then redeploy verifiers.**

## Honest limits

- **Participant privacy, not creator anonymity.** Flap shows the real
  creator address (`encodeCreator`) in the launch event and its UI. A
  creator who markets from a known account links themselves by choice.
- **Anonymity set = deposit count per denomination pool.** The demo set is
  1 and the UI warns below 20. Small sets and deposit→buy timing correlation
  leak; no proof fixes joining a tiny set in the same minute you deposited.
- **Per-alias cap is not Sybil-proof.** One person can hold many aliases;
  the cap raises the cost of taking a launch, it does not prove
  one-person-one-alias.
- **Single-contribution phase 2** (above). Testnet demo only.
- **Hard cap, no pro-rata.** First-come until full; excess notes stay
  unspent and reusable elsewhere. Within an epoch a fast buyer can still
  take the last tickets (bounded by the per-alias cap).
- **Gas costs.** Deposit ~856k, buy ~1.27M, refund ~322k gas — negligible
  tBNB on testnet, real money at mainnet prices. Relayers can sponsor
  buy/claim gas (proofs are submitter-independent); deposit gas is the
  user's. **No relayer is deployed** — the UI offers copy-payload /
  self-submit, labelled, and self-submitting from the deposit wallet weakens
  unlinkability by timing/gas.
- **IPFS metadata: real metadata is pinned, but the demo launches carry an
  immutable placeholder.** Real AliasPad metadata (logo + description) is
  pinned via Flap's upload API and verified retrievable through Flap's
  gateway on 2026-12-30: ADEMO metadata
  [`bafkreigshxgxcpgufapuortak5mwculoilcbqzmut57zqn7qo7bgjun6ry`](https://flap.mypinata.cloud/ipfs/bafkreigshxgxcpgufapuortak5mwculoilcbqzmut57zqn7qo7bgjun6ry),
  AREF metadata
  [`bafkreib36ceofix2ldvxvdohanl3i46og3lnj4hemtj7mpneul352gghbq`](https://flap.mypinata.cloud/ipfs/bafkreib36ceofix2ldvxvdohanl3i46og3lnj4hemtj7mpneul352gghbq),
  logo image
  [`bafkreiakt74i4ve5ti2niowrqpfl2vqptryh4655mbedjyasm3ezj5apym`](https://flap.mypinata.cloud/ipfs/bafkreiakt74i4ve5ti2niowrqpfl2vqptryh4655mbedjyasm3ezj5apym).
  New launches from the Create screen default to the pinned ADEMO metadata
  CID, or you can paste your own pinned CID to override. **However, ADEMO
  and AREF themselves were launched before pinning** with the placeholder
  CID `bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq`.
  `PrivateLauncher.meta` is set only in `initialize` and has no setter, so
  that placeholder is immutable on-chain and cannot be fixed — ADEMO/AREF
  may look broken in Flap's UI. Metadata is likewise immutable for any new
  launch once created, so check your CID before submitting.
- **Tax dispatch is fork-proven only.** Buy-tax accrual was exercised on
  real testnet in the spike; dispatch to fee slots was not (below the
  liquidation threshold).
- **Losing secrets loses tickets.** Identity/note secrets live only on the
  user's device; backup export exists because recovery does not.
- **Mainnet needs Flap.** Factory audit/enablement by Flap, real liquidity
  floors ($937.50 creation / $1,875 graduation at 80% share), the ceremony
  above, and a security audit. None of that is claimed here.
- **Phone proving is unmeasured.** Desktop/headless is ~3 s per proof;
  epoch length must accommodate the slowest device you expect.

## Run it yourself

```bash
# Contracts (Foundry)
cd contracts && forge test
BSC_TESTNET_RPC_URL=https://bsc-testnet-rpc.publicnode.com \
  forge test --match-contract AliasPadForkTest   # fork vs live Portal

# Frontend
cd frontend && npm install && npm run build && npm run preview
node scripts/measure-and-screenshot.mjs          # headless shots + proving times

# Deploy + seed (BSC Testnet; key in ../.env, never commit it)
node scripts/deploy-and-seed.mjs                 # writes docs/deploy-record.json
```

## Repository

- `contracts/` — Foundry project (ShieldedPool, PrivateLauncher + Factory,
  Flap bases in `src/flap/`, generated verifiers in `src/verifiers/`,
  scenario + fork tests in `test/`; Portal is a labelled mock in unit tests)
- `circuits/` — Circom sources and build artifacts
- `frontend/` — static site; `public/config.json` is the integration point,
  `public/zk/` the proving artifacts + manifest, `screenshots/` review shots
  of the live-chain UI
- `docs/` — contract interface, design decisions, ceremony disclosure +
  transcript, deploy record
- `scripts/` — ceremony/fixtures, fork fixtures, deploy-and-seed, Vercel deploy

## License

MIT — Christian John, 2026. Team GovMind.
