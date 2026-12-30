pragma circom 2.1.6;
include "../node_modules/circomlib/circuits/poseidon.circom";

// alias_claim: claim (or refund) one ticket without revealing which alias.
// Buy inserted leaf Poseidon(aliasId, 1) into a per-launch buy tree.
// Public:  buyRoot, claimNullifier, launchId, recipient, mode
//          mode 3 = token claim after launch, 4 = shielded refund on miss
// Private: id (identity secret), Merkle path to buy leaf
//   aliasId        = Poseidon(id, launchId)  (never revealed here)
//   claimNullifier = Poseidon(id, launchId, mode, leafIndex)  (per ticket;
//                                                  contract state picks which)
//   recipient bound as public input: relayer cannot redirect payout.
template AliasClaim(depth) {
    signal input buyRoot;
    signal input claimNullifier;
    signal input launchId;
    signal input recipient;
    signal input mode;
    signal input id;
    signal input pathElements[depth];
    signal input pathIndices[depth];

    component alias = Poseidon(2);
    alias.inputs[0] <== id;
    alias.inputs[1] <== launchId;

    component leaf = Poseidon(2);
    leaf.inputs[0] <== alias.out;
    leaf.inputs[1] <== 1;

    // leaf index derived from path bits: one nullifier per ticket leaf,
    // so multiple tickets under one alias can each claim exactly once.
    signal indexBits[depth + 1];
    indexBits[0] <== 0;
    var pow = 1;
    for (var i = 0; i < depth; i++) {
        indexBits[i + 1] <== indexBits[i] + pathIndices[i] * pow;
        pow = pow * 2;
    }
    component nullifier = Poseidon(4);
    nullifier.inputs[0] <== id;
    nullifier.inputs[1] <== launchId;
    nullifier.inputs[2] <== mode;
    nullifier.inputs[3] <== indexBits[depth];
    claimNullifier === nullifier.out;

    signal cur[depth + 1];
    signal left[depth];
    signal right[depth];
    signal diff[depth];
    component node[depth];
    cur[0] <== leaf.out;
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
    buyRoot === cur[depth];

    // Bind recipient + mode into the proof (mode also enters nullifier).
    signal recipientSq <== recipient * recipient;
}
component main {public [buyRoot, claimNullifier, launchId, recipient, mode]} = AliasClaim(20);
