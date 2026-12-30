pragma circom 2.1.6;
include "../node_modules/circomlib/circuits/poseidon.circom";

// alias_buy: spend one shielded deposit note (fixed denomination = 1 ticket)
// to buy into a launch under a per-launch alias.
// Public:  root (deposit tree), nullifierHash, aliasId, launchId, epoch
// Private: k (note secret), s (note blinding), Merkle path
//   commitment    = Poseidon(k, s)            (leaf in deposit tree)
//   nullifierHash = Poseidon(k, 1)            (global per note: double-spend guard)
//   aliasId       = Poseidon(id, launchId)  (id = identity secret, distinct
//                                              from per-note secret k)     (unlinkable across launches;
//                                              same alias accumulates tickets
//                                              within one launch for cap/dashboard)
// Front-running a buy proof is harmless: tickets credit the alias, not submitter.
template AliasBuy(depth) {
    signal input root;
    signal input nullifierHash;
    signal input aliasId;
    signal input launchId;
    signal input epoch;
    signal input k;
    signal input s;
    signal input id; // identity secret, reused across notes to accumulate under one alias
    signal input pathElements[depth];
    signal input pathIndices[depth];

    component commitment = Poseidon(2);
    commitment.inputs[0] <== k;
    commitment.inputs[1] <== s;

    component nullifier = Poseidon(2);
    nullifier.inputs[0] <== k;
    nullifier.inputs[1] <== 1;
    nullifierHash === nullifier.out;

    component alias = Poseidon(2);
    alias.inputs[0] <== id;
    alias.inputs[1] <== launchId;
    aliasId === alias.out;

    signal cur[depth + 1];
    signal left[depth];
    signal right[depth];
    signal diff[depth];
    component node[depth];
    cur[0] <== commitment.out;
    for (var i = 0; i < depth; i++) {
        pathIndices[i] * (1 - pathIndices[i]) === 0;
        diff[i] <== pathElements[i] - cur[i];
        left[i] <== cur[i] + pathIndices[i] * diff[i];
        right[i] <== cur[i] + pathElements[i] - left[i];
        node[i] = Poseidon(2);
        node[i].inputs[0] <== left[i];
        node[i].inputs[1] <== right[i];
        cur[i + 1] <== node[i].out;
    }
    root === cur[depth];

    // Bind epoch so a proof cannot be replayed into a later epoch.
    signal epochSq <== epoch * epoch;
}
component main {public [root, nullifierHash, aliasId, launchId, epoch]} = AliasBuy(20);
