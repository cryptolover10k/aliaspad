# AliasPad frontend

Static site. **BSC Testnet only (chain 97)** — labelled in the header, hero,
every launch card, and the footer. No backend, no analytics, no accounts.
Tagline: “Launch under an alias.” Look: flat geometric A mark
(`public/aliaspad-logo.svg`, used as supplied), violet `#8b7cf0` on
near-black `#14161f`, one accent, no gradients.

## Stack

- Vite + vanilla JS (no framework), ethers v6, snarkjs + circomlibjs
  **lazy-loaded only when proving** (Join / Claim / self-test). The main
  bundle does not include the prover; wasm/zkey are fetched at prove time.
- Wallet: injected EIP-1193 (MetaMask-style), forced to chain 97
  (switch/add network). RPC is user-chosen in My notes
  (default `https://bsc-testnet-rpc.publicnode.com` — the bnbchain dataseed caps `eth_getLogs`; log queries are chunked at 9,000 blocks with an alias-registry read fallback).
- Notes/identity: `localStorage` only (`aliaspad.v1`), export/import backup
  JSON, erase-all. Secrets never leave the device.

## Build / preview

```bash
cd ~/workspace/aliaspad/frontend
npm install
npm run build      # -> dist/ (static; ~18 MB, mostly zk artifacts)
npm run preview    # local preview on 127.0.0.1:4173
node scripts/measure-and-screenshot.mjs   # headless Chromium screenshots + proving measure
```

`screenshots/` holds the review shots (Launches, launch detail, Create,
Join privately, My notes, mobile Launches) against **live BSC Testnet
reads**: demo launch #1 at 0.1/3.2 tBNB, 1 alias, anonymity set 1 with the
small-set warning; refund demo #2 at 0.01/0.02, refunds open.

## Integration — done 2026-12-30, config is live

Everything chain-facing is runtime config, no code change needed for the
normal path. Edit `public/config.json` and rebuild, or edit
`dist/config.json` directly on the deployed static host:

1. `contracts.shieldedPool` — real ShieldedPool (chain 97). Unlocks
   deposits, anonymity-set reads (`depositCount()`), deposit-tree rebuild
   from `Deposit` events.
2. `contracts.privateLauncherFactory` + `create.mode: "portal-newLauncher"`
   — unlocks Create submission via Flap Portal `newLauncher(factory, data)`
   with the salt-lock fee.
3. `launches[]` — optional explicit list; if empty and the factory is set,
   launches are enumerated from `PrivateLauncherCreated` events. One entry per launch:
   `{launchId, launcher, token?, pool?, name?, symbol?, targetTbnb?, epochEndsAt?, status?}`.
   With `launcher` set, the UI reads name/symbol/creator/target/raised/
   deadline/currentEpoch/cap/token/pool from chain and builds the alias
   list from `TicketBought` events. (Factory enumeration can replace this
   list later if an interface doc adds it.)
4. `create.tokenDeployer` + `create.tokenInitCodeHash` — set: Portal +
   EIP-1167 clone init-code hash of Flap token impl
   `0x7777c57ff7dc441c1715b2e36fa581c48B782222` (verified against the spike
   token address), so salt-mining predictions are final.
5. `zk/*` artifacts — the **fresh single-contribution ceremony** wasm/zkey
   (2026-12-30), hash-matched to `zk/manifest.json` and the deployed
   verifiers. Not spike artifacts. Single-contribution limit disclosed in
   `../docs/ceremony.md`.
6. `relayerUrl` (optional) — POST endpoint accepting
   `{chainId, kind, to, data, value, ...}`. Empty = copy-payload /
   self-submit only, which already works.

ABIs live in `public/abi/*.json`, aligned 2026-12-30 first to
`contracts/src`, then rechecked against `~/workspace/aliaspad/docs/contract-interface.md`
when it landed the same day (factory enumeration via `PrivateLauncherCreated`
+ `launcherOf`, custom-error decoding, live `SALT_LOCK_FEE` read,
`public/zk/manifest.json`, target = exact multiple of 0.1 ticket,
1.6 creation / 3.2 graduation floors, hard-cap/no-pro-rata copy):

- `shieldedPool.json` — `deposit`, `depositCount`, `Deposit`/`NoteSpent`/
  `LaunchRegistered` events.
- `privateLauncher.json` — `buy(pA,pB,pC,root,nullifierHash,aliasId,epoch)`,
  `claimTokens` / `claimRefund(pA,pB,pC,buyRoot,claimNullifier,recipient)`,
  getters, `TicketBought` event. Buy/claim target the **launcher**, not the
  pool; launchId is supplied by the launcher contract.
- Create tuple matches `PrivateLauncherConfig`:
  `(name, symbol, meta, salt, targetRaise, saleDuration, epochDuration,
  capPerAlias, launchId, shieldedPool)` — see `encodeCreateConfig` in
  `src/chain.js`. Reads are per-field try/catch, so
  renamed getters degrade to config/sample values instead of crashing.

## Honest state (2026-12-30, deployed)

- **Real and measured:** live chain reads (raised/aliases/anonymity set/
  proof panel from chain, zero console errors headless), local
  identity/note generation, Poseidon commitments, alias derivation, salt
  mining (7777, final prediction), in-browser Groth16 proving with the
  deployed ceremony artifacts (buy 3.08–3.65 s, claim 2.92–3.30 s headless
  Chromium on a throttled VM), backup export/import, wallet connect +
  chain-97 enforcement code path. Deposit/buy/refund were exercised on real
  BSC Testnet via `../scripts/deploy-and-seed.mjs` with the same artifacts.
- **Sample data** remains in `src/sample.js` only as a fallback if config
  launches are ever emptied; it is labelled SAMPLE DATA and is not shown in
  the deployed configuration.
- **Not yet exercised:** a wallet-signed transaction from this UI itself,
  relayer POST (no relayer deployed; copy-payload/self-submit labelled),
  in-browser IPFS upload/pinning (Create defaults to real metadata pinned via Flap gateway, paste-your-own CID override; ADEMO/AREF demo launches carry an immutable placeholder CID from before pinning), phone proving time.
- Privacy copy is deliberately honest: creator address public on Flap,
  small-anonymity-set warning under 20 deposits, timing/Sybil limits stated
  where they bite, “privacy-preserving, not 100% privacy.”
