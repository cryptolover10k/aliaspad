# AliasPad — design decisions (contracts, 2026-12-30)

BSC Testnet only (chain 97). No mainnet, no real funds. Flap track, BNB Chain Privacy Hackathon.

## Denominations: two ShieldedPool instances (0.01 / 0.1 tBNB)

The `alias_buy` circuit is denomination-agnostic: a note is a note. Instead of changing the
proven circuit, denomination separation is by **separate pool instances with separate Merkle
trees**. A 0.01 note's commitment is not in the 0.1 tree, so it can never be spent as a 0.1
ticket. Each launch binds to exactly one pool instance, so every ticket in a launch has equal
value and reserve claims are equal per ticket (`RESERVE_TOKEN / totalTickets`, floor; dust
stays in the launcher).

- 0.1 tBNB pool = main/demo ticket. Target must be an exact multiple of the denomination:
  e.g. **3.2 tBNB = 32 tickets** clears Flap's 3.125 tBNB graduation floor at 80% pool share
  ($600/tBNB, spike-verified); **1.6 tBNB = 16 tickets** clears the 1.5625 creation floor.
- 0.01 tBNB pool = small/demo launches and cheap anonymity-set seeding. Note honestly: a
  0.01-ticket launch still needs a target above Flap's USD floors to actually launch on the
  real Portal (160 tickets for creation floor), so small launches are for flow demos / refund
  path unless ticket count is large.
- Anonymity set is per-denomination (deposit count of that pool). UI must show it per pool.

Rejected alternative: denomination-tagged notes in one tree. It needs a circuit change
(commitment + claim leaf binding the value), re-proving the spike, and mixed-value tickets in
one launch complicate claim math. Two instances keep the proven circuits byte-identical.

## Oversubscription: hard cap, no pro-rata (explicit decision)

Buys are capped so the raise can **never exceed the target**: the buy that fills the target
launches in the same transaction; later buys revert `TargetFull` and the excess note is
**simply not spent** — it stays in the pool and can be used in another launch with a fresh
proof. No refund-of-excess, no change-note circuit.

Tradeoff vs pro-rata epoch clearing (the original sketch): within an epoch, allocation is
first-come-until-full rather than pro-rata, so a fast buyer can still take the last tickets
(per-alias cap limits how many one alias can take; Sybil aliases remain possible — stated
honest limit). Pro-rata would need either partial-fill refund notes (new circuit) or
claim-time proportional math with excess held in the launcher (breaks the "raise == poolQuote"
exactness and adds a second settlement path). For the hackathon MVP the hard cap is simpler,
exact, and every state is fully backed: launcher balance always equals `raised`, refunds are
1:1, reserve per ticket is exact up to floor dust.

Epochs therefore bound proof lifetime (a proof made for epoch e cannot be submitted in e+1)
and batch the creator dashboard; they are **not** an auction/clearing mechanism. Frontend copy
must not claim pro-rata or anti-sniper clearing beyond the per-alias cap + fixed denomination.

## Launch/settlement semantics

- Target met → `_launch()` inside the filling buy: `Portal.launchTaxTokenV2` with
  `poolQuote = targetRaise`, `poolToken = 80%`, reserve 20% routed back to the launcher via
  distribution strategy callback. If the Portal call reverts, the whole buy (including the
  note spend) reverts — the ticket is not consumed and the buy can be retried.
- Claims: `claimTokens` with alias_claim mode 3, per ticket, recipient bound in proof,
  relayer-submittable, alias never revealed.
- Missed target: after `saleDeadline`, `claimRefund` mode 4 returns exactly one denomination
  per ticket to a fresh recipient. Claim XOR refund via contract state + mode-separated
  claim nullifiers.
- Creator address is public (Flap `encodeCreator`); participant privacy is the claim.
- Guardian upgrade path: Launcher implementation is beacon-proxy upgradeable only by the Flap
  Guardian. AliasPad cannot rug via upgrade; the Guardian theoretically can. Pool owner can
  only authorize factories (no fund powers) and can renounce after setup.

## Retired spike deployer

The spike deployer `0x11B0A4B35A6a01287e5733D437aa7C0488ACa384` is **retired/compromised**
(key appeared in a tool error log during the spike). Leftover tBNB was swept 2026-12-30 to a
fresh disposable testnet deployer (see build log). Historical spike transactions reference the
old address as history only; never fund or use it again.
