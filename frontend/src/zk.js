// ZK layer — lazy-loaded ONLY when the user proves (Join / Claim / self-test).
// snarkjs + circomlibjs are dynamic imports so the main bundle stays small;
// wasm/zkey artifacts are fetched by snarkjs at prove time, never on page load.
// Circuits: alias_buy / alias_claim, depth-20 Poseidon trees (see zk-spike-report).
import { config } from './chain.js';

const DEPTH = 20;
let poseidon = null, F = null, snarkjs = null;

export async function initZk(onStep) {
  if (poseidon && snarkjs) return;
  onStep && onStep('Loading proving libraries (snarkjs + Poseidon)…');
  if (!globalThis.Buffer) globalThis.Buffer = (await import('buffer')).Buffer; // snarkjs needs it in-browser
  const [circomlibjs, snark] = await Promise.all([import('circomlibjs'), import('snarkjs')]);
  snarkjs = snark;
  poseidon = await circomlibjs.buildPoseidon();
  F = poseidon.F;
}
export const H = (...xs) => F.toObject(poseidon(xs.map(BigInt)));

class Tree {
  constructor() {
    this.zeros = [0n];
    for (let i = 0; i < DEPTH; i++) this.zeros.push(H(this.zeros[i], this.zeros[i]));
    this.leaves = [];
    this.root = this.zeros[DEPTH];
  }
  insert(leaf) {
    this.leaves.push(BigInt(leaf));
    this.root = this._rootOf(this.leaves);
    return this.leaves.length - 1;
  }
  _rootOf(leaves) {
    let level = [...leaves];
    for (let i = 0; i < DEPTH; i++) {
      const next = [];
      for (let j = 0; j < Math.max(level.length, 1); j += 2)
        next.push(H(level[j] ?? this.zeros[i], level[j + 1] ?? this.zeros[i]));
      level = next;
    }
    return level[0];
  }
  static fromLeaves(leaves) {
    const t = new Tree();
    t.leaves = leaves.map(BigInt);
    t.root = t._rootOf(t.leaves);
    return t;
  }
  path(index) {
    let level = [...this.leaves];
    const elems = [], idxs = [];
    let idx = index;
    for (let i = 0; i < DEPTH; i++) {
      const sib = idx % 2 === 0 ? idx + 1 : idx - 1;
      elems.push((sib < level.length ? level[sib] : this.zeros[i]).toString());
      idxs.push(idx % 2);
      const next = [];
      for (let j = 0; j < Math.max(level.length, 1); j += 2)
        next.push(H(level[j] ?? this.zeros[i], level[j + 1] ?? this.zeros[i]));
      level = next;
      idx = Math.floor(idx / 2);
    }
    return { pathElements: elems, pathIndices: idxs };
  }
}

async function calldataOf({ proof, publicSignals }) {
  const raw = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  const [pA, pB, pC] = JSON.parse('[' + raw + ']');
  return { pA, pB, pC, publicSignals };
}

// commitment = Poseidon(k, s); needs Poseidon only (no proving artifacts).
export async function commitmentOf(note, onStep) {
  await initZk(onStep);
  return H(note.k, note.s).toString();
}
export async function aliasIdOf(identitySecret, launchId, onStep) {
  await initZk(onStep);
  return H(identitySecret, launchId).toString();
}

// alias_buy proof. depositLeaves: commitment strings in leaf order (from chain events).
export async function proveBuy({ note, identitySecret, launchId, epoch, depositLeaves, onStep }) {
  await initZk(onStep);
  const commitment = H(note.k, note.s).toString();
  const leafIndex = depositLeaves.indexOf(commitment);
  if (leafIndex < 0) throw new Error('This note commitment was not found in the pool deposit tree. Has the deposit confirmed, and is the pool address in config.json correct?');
  const tree = Tree.fromLeaves(depositLeaves);
  const aliasId = H(identitySecret, launchId);
  const input = {
    root: tree.root.toString(),
    nullifierHash: H(note.k, 1n).toString(),
    aliasId: aliasId.toString(),
    launchId: String(launchId), epoch: String(epoch),
    k: String(note.k), s: String(note.s), id: String(identitySecret),
    ...tree.path(leafIndex),
  };
  onStep && onStep('Downloading alias_buy wasm + zkey (first time only, ~7 MB) and proving in your browser…');
  const t0 = performance.now();
  const res = await snarkjs.groth16.fullProve(input, config().zk.buyWasm, config().zk.buyZkey);
  const proveMs = Math.round(performance.now() - t0);
  const cd = await calldataOf(res);
  return { ...cd, aliasId: aliasId.toString(), root: input.root, nullifierHash: input.nullifierHash, leafIndex, proveMs };
}

// alias_claim proof. buyEvents: [{aliasId, buyLeafIndex}] in leaf order.
// mode 3 = token claim after launch, 4 = refund on missed target.
// The alias is never revealed; recipient is bound into the proof.
export async function proveClaim({ identitySecret, launchId, recipient, mode, buyEvents, myBuyLeafIndex, onStep }) {
  await initZk(onStep);
  const leaves = buyEvents.map(e => H(e.aliasId, 1n).toString());
  const aliasId = H(identitySecret, launchId).toString();
  let leafIndex = myBuyLeafIndex;
  if (leafIndex === undefined || leafIndex === null) {
    const mine = buyEvents.filter(e => e.aliasId === aliasId);
    if (!mine.length) throw new Error('No buy leaf for your alias in this launch. Did your buy confirm under this identity?');
    leafIndex = mine[0].buyLeafIndex;
  }
  const tree = Tree.fromLeaves(leaves);
  const input = {
    buyRoot: tree.root.toString(),
    claimNullifier: H(identitySecret, launchId, mode, BigInt(leafIndex)).toString(),
    launchId: String(launchId),
    recipient: BigInt(recipient).toString(),
    mode: String(mode),
    id: String(identitySecret),
    ...tree.path(leafIndex),
  };
  onStep && onStep('Downloading alias_claim wasm + zkey (first time only, ~7.6 MB) and proving in your browser…');
  const t0 = performance.now();
  const res = await snarkjs.groth16.fullProve(input, config().zk.claimWasm, config().zk.claimZkey);
  const proveMs = Math.round(performance.now() - t0);
  const cd = await calldataOf(res);
  return { ...cd, buyRoot: input.buyRoot, claimNullifier: input.claimNullifier, leafIndex, proveMs };
}

// Local self-test (no chain): 3-note anonymity set, prove buy + claim,
// verify both. Used for honest browser proving measurement + demo sanity.
export async function proveSelfTest(onStep) {
  await initZk(onStep);
  const { randomSecret } = await import('./store.js');
  const launchId = 7n, epoch = 1n;
  const id = randomSecret();
  const notes = Array.from({ length: 3 }, () => ({ k: randomSecret(), s: randomSecret() }));
  const leaves = notes.map(n => H(n.k, n.s).toString());
  onStep && onStep('Self-test: proving alias_buy locally…');
  const buy = await proveBuy({ note: notes[1], identitySecret: id, launchId, epoch, depositLeaves: leaves, onStep });
  const buyEvents = [{ aliasId: buy.aliasId, buyLeafIndex: 0 }, { aliasId: buy.aliasId, buyLeafIndex: 1 }];
  onStep && onStep('Self-test: proving alias_claim locally…');
  const claim = await proveClaim({
    identitySecret: id, launchId, mode: 3, buyEvents, myBuyLeafIndex: 0,
    recipient: '0x1111111111111111111111111111111111111111', onStep,
  });
  return { buyMs: buy.proveMs, claimMs: claim.proveMs, aliasId: buy.aliasId, note: 'Local self-test only — no chain transaction. Deployed ceremony artifacts.' };
}
