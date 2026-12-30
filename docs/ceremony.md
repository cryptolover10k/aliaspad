# AliasPad — Groth16 setup ceremony disclosure

Date: 2026-12-30. Circuits: `alias_buy`, `alias_claim` (BN254, Poseidon, depth 20).

## What was done

- **Phase 1:** Hermez `powersOfTau28_hez_final_14.ptau` (public multi-party powers-of-tau
  ceremony file, carried from the spike build). SHA-256 in `ceremony-transcript.json`.
- **Phase 2:** a **fresh contribution per circuit**, generated for this build
  (`scripts/ceremony-and-fixtures.mjs`): `newZKey` from r1cs + ptau, then one
  `zKey.contribute` with entropy from `crypto.randomBytes` generated in-process, never
  printed or stored. The spike zkeys were **not** reused.
- **Verification:** `snarkjs.zKey.verifyFromR1cs` returned true for both final zkeys
  (recorded in the transcript). Solidity verifiers exported from the final zkeys.
- Circuits, r1cs and wasm are byte-identical to the spike (circuit design unchanged);
  SHA-256 of source, r1cs, wasm, initial/final zkey, verification key and verifier
  contract are all in `docs/ceremony-transcript.json`.

## Honest limit — single-contribution phase 2

Phase 2 had **one contributor: the builder**. Groth16 security needs at least one honest
contributor who destroys their toxic waste. Here that trust rests entirely on the builder's
entropy having been generated and discarded as described. Anyone who retained it could forge
buy/claim proofs (spend notes they don't own / claim reserve). This is acceptable only for a
testnet hackathon demo with no real funds. **Before any mainnet or real-value use, run a
multi-party phase-2 ceremony** (several independent contributors + a public beacon) and
redeploy verifiers. Frontend/README copy must carry this disclosure.
