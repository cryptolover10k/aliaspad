// Complete the graduated ADEMO demo on BSC Testnet (chain 97).
// 31 shielded buys across 7 fresh SEEDED demo aliases (5,5,5,5,5,5,1) on top of
// the existing 1 ticket / 1 alias, final buy triggers Flap launch, then 3 ZK
// reserve claims to fresh recipients submitted relayer-style by the deployer.
// Demo aliases are seeded by us — never present as organic users.
// Resumable: progress + demo secrets in .demo-complete-state.json (0600, gitignored).
import { createRequire } from "module";
import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { randomBytes } from "crypto";
const require = createRequire("/home/hatch/workspace/aliaspad/frontend/package.json");
const { ethers } = require("ethers");
const snarkjs = require("snarkjs");
const { buildPoseidon } = require("circomlibjs");

const ROOT = "/home/hatch/workspace/aliaspad";
const RPC = "https://bsc-testnet-dataseed.bnbchain.org";
const LOG_RPC = "https://bsc-testnet-rpc.publicnode.com";
const EXPECTED_DEPLOYER = "0x33c1Fb2CC778898066f59Ec07cCD8E9f25f79c63";
const LAUNCHER = "0x4F5fdf2A96125367dD615Ca5c7F45DF27a9De675";
const POOL = "0xd636933CE0D07C96Fb8660784939A1d47cfDD6ED";
const PREDICTED_TOKEN = "0x80f35397b82FC93Cd8060BB6dfd84a75E1f57777";
const LAUNCH_ID = 1n;
const DENOM = ethers.parseEther("0.1");
const GAS = { gasPrice: 100000000n };
const DEPTH = 20;
const PLAN = [5, 5, 5, 5, 5, 5, 1]; // 31 tickets, 7 fresh seeded aliases

const env = readFileSync(`${ROOT}/.env`, "utf8");
const keyMatch = env.match(/(?:PRIVATE_KEY|DEPLOYER_PRIVATE_KEY|KEY)\s*=\s*(0x[0-9a-fA-F]{64})/) || env.match(/(0x[0-9a-fA-F]{64})/);
if (!keyMatch) throw new Error("deployer key not found in .env");
const provider = new ethers.JsonRpcProvider(RPC, 97);
const logProvider = new ethers.JsonRpcProvider(LOG_RPC, 97);
const wallet = new ethers.Wallet(keyMatch[1], provider);
if (wallet.address !== EXPECTED_DEPLOYER) throw new Error(`deployer mismatch ${wallet.address}`);

const poseidon = await buildPoseidon();
const F = poseidon.F;
const H = (...xs) => F.toObject(poseidon(xs.map(BigInt)));
const rnd = () => BigInt("0x" + randomBytes(31).toString("hex"));

class Tree {
  constructor(leaves = []) {
    this.zeros = [0n];
    for (let i = 0; i < DEPTH; i++) this.zeros.push(H(this.zeros[i], this.zeros[i]));
    this.leaves = [];
    this.root = this.zeros[DEPTH];
    for (const l of leaves) this.insert(l);
  }
  insert(leaf) {
    let idx = this.leaves.length; this.leaves.push(leaf);
    let cur = leaf; const filled = this.filled || (this.filled = [...this.zeros]);
    for (let i = 0; i < DEPTH; i++) {
      if (idx % 2 === 0) { filled[i] = cur; cur = H(cur, this.zeros[i]); }
      else cur = H(filled[i], cur);
      idx = Math.floor(idx / 2);
    }
    this.root = cur; return this.leaves.length - 1;
  }
  path(index) {
    let level = [...this.leaves]; const elems = [], idxs = []; let idx = index;
    for (let i = 0; i < DEPTH; i++) {
      const sib = idx % 2 === 0 ? idx + 1 : idx - 1;
      elems.push((sib < level.length ? level[sib] : this.zeros[i]).toString());
      idxs.push(idx % 2);
      const next = [];
      for (let j = 0; j < level.length; j += 2)
        next.push(H(level[j], j + 1 < level.length ? level[j + 1] : this.zeros[i]));
      level = next.length ? next : [this.zeros[i + 1]];
      idx = Math.floor(idx / 2);
    }
    return { pathElements: elems, pathIndices: idxs };
  }
}

async function prove(name, input) {
  const t = Date.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input, `${ROOT}/frontend/public/zk/${name}.wasm`, `${ROOT}/frontend/public/zk/${name}.zkey`);
  const vk = JSON.parse(readFileSync(`${ROOT}/frontend/public/zk/${name}_vk.json`, "utf8"));
  const ok = await snarkjs.groth16.verify(vk, publicSignals, proof);
  const ms = Date.now() - t;
  if (!ok) throw new Error(`proof verify failed ${name}`);
  const raw = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  return { calldata: JSON.parse("[" + raw + "]"), ms };
}

const artifact = (name) => JSON.parse(readFileSync(`${ROOT}/contracts/out/${name}.sol/${name}.json`, "utf8"));
const launcher = new ethers.Contract(LAUNCHER, artifact("PrivateLauncher").abi, wallet);
const pool = new ethers.Contract(POOL, artifact("ShieldedPool").abi, wallet);
const poolLog = new ethers.Contract(POOL, artifact("ShieldedPool").abi, logProvider);
const launcherLog = new ethers.Contract(LAUNCHER, artifact("PrivateLauncher").abi, logProvider);

const recordPath = `${ROOT}/docs/deploy-record.json`;
const record = JSON.parse(readFileSync(recordPath, "utf8"));
const saveRecord = () => writeFileSync(recordPath, JSON.stringify(record, null, 1));

const statePath = `${ROOT}/.demo-complete-state.json`;
let state;
if (existsSync(statePath)) {
  state = JSON.parse(readFileSync(statePath, "utf8"));
  console.log("resuming state: aliases", state.aliases.map(a => `${a.bought}/${a.planned}`).join(","), "claims", state.claims.length);
} else {
  state = {
    note: "AliasPad ADEMO completion seeded demo alias secrets. Private, gitignored, never commit/print. Aliases seeded by us, not organic users.",
    aliases: PLAN.map(planned => ({ id: rnd().toString(), planned, bought: 0, notes: [], pending: null })),
    claims: [],
  };
}
const saveState = () => { writeFileSync(statePath, JSON.stringify(state, null, 1), { mode: 0o600 }); chmodSync(statePath, 0o600); };
saveState();

async function send(label, txPromise) {
  const tx = await txPromise;
  const rc = await tx.wait();
  if (rc.status !== 1) throw new Error(`${label} reverted ${tx.hash}`);
  if (!record.txs.some(t => t.hash === tx.hash)) {
    record.txs.push({ label, hash: tx.hash, block: rc.blockNumber, gasUsed: rc.gasUsed.toString() });
    saveRecord();
  }
  console.log(`${label}: ${tx.hash} block=${rc.blockNumber} gas=${rc.gasUsed}`);
  return rc;
}

// Sync trees from chain events.
async function queryChunked(contract, filter, fromBlock) {
  const latest = await logProvider.getBlockNumber();
  const out = [];
  for (let start = fromBlock; start <= latest; start += 9000) {
    out.push(...await contract.queryFilter(filter, start, Math.min(start + 8999, latest)));
  }
  return out;
}

async function syncTrees() {
  const depEvents = await queryChunked(poolLog, poolLog.filters.Deposit(), 151480584);
  depEvents.sort((a, b) => Number(a.args.leafIndex) - Number(b.args.leafIndex));
  const poolTree = new Tree(depEvents.map(e => e.args.commitment));
  const chainRoot = await pool.currentRoot();
  if (poolTree.root !== chainRoot) throw new Error(`pool root mismatch local=${poolTree.root} chain=${chainRoot} leaves=${depEvents.length}`);
  const buyEvents = await queryChunked(launcherLog, launcherLog.filters.TicketBought(), 151480584);
  buyEvents.sort((a, b) => Number(a.args.buyLeafIndex) - Number(b.args.buyLeafIndex));
  const buyTree = new Tree(buyEvents.map(e => H(e.args.aliasId, 1n)));
  const chainBuyRoot = await launcher.buyRoot();
  if (buyTree.root !== chainBuyRoot) throw new Error(`buy root mismatch local=${buyTree.root} chain=${chainBuyRoot} leaves=${buyEvents.length}`);
  console.log(`trees synced: poolLeaves=${depEvents.length} buyLeaves=${buyEvents.length}`);
  return { poolTree, buyTree, buyEvents };
}

const balStart = await provider.getBalance(wallet.address);
console.log("deployer", wallet.address, "balance", ethers.formatEther(balStart), "tBNB");
console.log("launcher raised", ethers.formatEther(await launcher.raised()), "tickets", (await launcher.ticketsSold()).toString(),
  "aliases", (await launcher.aliasCount()).toString(), "launched", await launcher.launched());

let { poolTree, buyTree } = await syncTrees();

// Interleaved buy order: round-robin across aliases with remaining tickets.
function nextAliasIdx() {
  // pick alias with smallest bought/planned ratio that still needs tickets,
  // ties broken by index — gives a natural interleaving.
  let best = -1, bestRatio = Infinity;
  state.aliases.forEach((a, i) => {
    if (a.bought < a.planned) {
      const r = a.bought / a.planned;
      if (r < bestRatio) { bestRatio = r; best = i; }
    }
  });
  return best;
}

while (true) {
  const ai = nextAliasIdx();
  if (ai === -1) break;
  const alias = state.aliases[ai];
  const id = BigInt(alias.id);
  const aliasId = H(id, LAUNCH_ID);
  let note = alias.pending;
  if (!note) {
    const k = rnd(), s = rnd();
    const commitment = H(k, s);
    const depRc = await send(`seeded alias#${ai + 1} ticket ${alias.bought + 1}/${alias.planned} deposit`,
      pool.deposit(commitment, { value: DENOM, ...GAS }));
    const leafIndex = poolTree.insert(commitment);
    const chainRoot = await pool.currentRoot();
    if (poolTree.root !== chainRoot) throw new Error("pool root mismatch after deposit");
    note = { k: k.toString(), s: s.toString(), commitment: commitment.toString(), leafIndex, depositTx: depRc.hash };
    alias.pending = note; saveState();
  } else {
    // Resumed pending note: ensure tree includes it (sync already did if deposit landed).
    console.log(`resuming pending note alias#${ai + 1} leaf=${note.leafIndex}`);
    ({ poolTree, buyTree } = await syncTrees());
  }
  const k = BigInt(note.k), s = BigInt(note.s);
  const epoch = await launcher.currentEpoch();
  const root = poolTree.root;
  const { calldata, ms } = await prove("alias_buy", {
    root: root.toString(), nullifierHash: H(k, 1n).toString(), aliasId: aliasId.toString(),
    launchId: LAUNCH_ID.toString(), epoch: epoch.toString(),
    k: k.toString(), s: s.toString(), id: id.toString(), ...poolTree.path(note.leafIndex),
  });
  const [pA, pB, pC] = calldata;
  const buyRc = await send(`seeded alias#${ai + 1} ticket ${alias.bought + 1}/${alias.planned} buy (prove ${ms}ms)`,
    launcher.buy(pA, pB, pC, root, H(k, 1n), aliasId, epoch, GAS));
  const buyLeafIndex = buyTree.insert(H(aliasId, 1n));
  if (buyTree.root !== await launcher.buyRoot()) throw new Error("buy root mismatch after buy");
  alias.notes.push({ ...note, buyLeafIndex, buyTx: buyRc.hash, proveMs: ms });
  alias.bought += 1;
  alias.pending = null;
  saveState();
  console.log(`  alias#${ai + 1} now ${alias.bought}/${alias.planned}; raised=${ethers.formatEther(await launcher.raised())} tickets=${await launcher.ticketsSold()} aliases=${await launcher.aliasCount()} launched=${await launcher.launched()}`);
}

// Verify launch.
const launched = await launcher.launched();
const tokenAddr = await launcher.token();
const poolAddr = await launcher.pool();
console.log("LAUNCHED", launched, "token", tokenAddr, "pool", poolAddr);
if (!launched) throw new Error("not launched after 32 tickets");
if (tokenAddr.toLowerCase() !== PREDICTED_TOKEN.toLowerCase()) throw new Error(`token mismatch ${tokenAddr} != ${PREDICTED_TOKEN}`);

const erc20Abi = [
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
];
const pairAbi = [
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];
const token = new ethers.Contract(tokenAddr, erc20Abi, provider);
const pair = new ethers.Contract(poolAddr, pairAbi, provider);
const [t0, t1, reserves] = [await pair.token0(), await pair.token1(), await pair.getReserves()];
const reserveHeld = await token.balanceOf(LAUNCHER);
console.log("token", await token.name(), await token.symbol(), "supply", ethers.formatUnits(await token.totalSupply(), 18));
console.log("pair token0", t0, "token1", t1, "reserves", reserves[0].toString(), reserves[1].toString());
console.log("launcher reserve balance", ethers.formatUnits(reserveHeld, 18), "reservePerTicket", ethers.formatUnits(await launcher.reservePerTicket(), 18));
const dead = "0x000000000000000000000000000000000000dEaD";
console.log("LP totalSupply", (await pair.totalSupply()).toString(), "LP at dead", (await pair.balanceOf(dead)).toString(),
  "LP at launcher", (await pair.balanceOf(LAUNCHER)).toString(), "LP at deployer", (await pair.balanceOf(wallet.address)).toString());

// ZK claims: 1 ticket each for seeded aliases #1,#2,#3 to fresh recipients,
// submitted by deployer (relayer-style; recipient bound in proof).
({ poolTree, buyTree } = await syncTrees());
for (const ai of [0, 1, 2]) {
  const alias = state.aliases[ai];
  const id = BigInt(alias.id);
  const note = alias.notes[0];
  const leafIndex = note.buyLeafIndex;
  const claimNullifier = H(id, LAUNCH_ID, 3n, BigInt(leafIndex));
  let claim = state.claims.find(c => c.aliasIdx === ai);
  if (claim && claim.tx) { console.log(`claim alias#${ai + 1} already done ${claim.tx}`); continue; }
  if (await launcher.spentClaimNullifier(claimNullifier)) {
    console.log(`claim alias#${ai + 1} nullifier already spent on chain, skipping`);
    continue;
  }
  if (!claim) {
    const recipientWallet = ethers.Wallet.createRandom();
    claim = { aliasIdx: ai, buyLeafIndex: leafIndex, recipient: recipientWallet.address, recipientKey: recipientWallet.privateKey, tx: null };
    state.claims.push(claim); saveState();
  }
  const buyRoot = buyTree.root;
  const { calldata, ms } = await prove("alias_claim", {
    buyRoot: buyRoot.toString(), claimNullifier: claimNullifier.toString(),
    launchId: LAUNCH_ID.toString(), recipient: BigInt(claim.recipient).toString(), mode: "3",
    id: id.toString(), ...buyTree.path(leafIndex),
  });
  const [pA, pB, pC] = calldata;
  const rc = await send(`seeded alias#${ai + 1} ZK claim 1 ticket -> ${claim.recipient} (prove ${ms}ms)`,
    launcher.claimTokens(pA, pB, pC, buyRoot, claimNullifier, claim.recipient, GAS));
  claim.tx = rc.hash; claim.proveMs = ms;
  claim.amountTokens = ethers.formatUnits(await token.balanceOf(claim.recipient), 18);
  saveState();
  console.log(`  recipient balance ${claim.amountTokens} ADEMO`);
}

const balEnd = await provider.getBalance(wallet.address);
const summary = {
  seededDemo: true,
  note: "ADEMO completion aliases seeded by us (7 fresh aliases 5/5/5/5/5/5/1 + original 1/1 alias = 8 aliases, 32 tickets). Not organic users.",
  launched: true,
  token: tokenAddr,
  pool: poolAddr,
  pairToken0: t0, pairToken1: t1,
  reservesRaw: [reserves[0].toString(), reserves[1].toString()],
  raisedTbnb: ethers.formatEther(await launcher.raised()),
  ticketsSold: (await launcher.ticketsSold()).toString(),
  aliasCount: (await launcher.aliasCount()).toString(),
  anonymitySetPool01: (await pool.depositCount()).toString(),
  reservePerTicketTokens: ethers.formatUnits(await launcher.reservePerTicket(), 18),
  launcherReserveAfterClaimsTokens: ethers.formatUnits(await token.balanceOf(LAUNCHER), 18),
  claimsPaid: (await launcher.claimsPaid()).toString(),
  claims: state.claims.map(c => ({ aliasIdx: c.aliasIdx, buyLeafIndex: c.buyLeafIndex, recipient: c.recipient, tx: c.tx, amountTokens: c.amountTokens })),
  aliasTickets: state.aliases.map((a, i) => ({ seededAlias: i + 1, tickets: a.bought, depositTxs: a.notes.map(n => n.depositTx), buyTxs: a.notes.map(n => n.buyTx) })),
  deployerBalanceStartTbnb: ethers.formatEther(balStart),
  deployerBalanceEndTbnb: ethers.formatEther(balEnd),
  completedAtUtc: new Date().toISOString(),
};
record.demoCompletion = summary;
record.demoLaunch.raisedTbnb = summary.raisedTbnb;
record.demoLaunch.ticketsSold = summary.ticketsSold;
record.demoLaunch.aliasCount = summary.aliasCount;
record.demoLaunch.anonymitySetPool01Final = summary.anonymitySetPool01;
record.endBalanceTbnb = summary.deployerBalanceEndTbnb;
delete record.fundingToCompleteDemo;
saveRecord();
console.log("SUMMARY", JSON.stringify(summary, null, 1));
process.exit(0);
