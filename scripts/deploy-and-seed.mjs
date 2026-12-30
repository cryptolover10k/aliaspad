// AliasPad BSC Testnet (chain 97) deploy + demo seed. Testnet only, no real funds.
// Deployer key: ~/workspace/aliaspad/.env (0600, gitignored) — never printed.
// Demo note/identity secrets: ~/workspace/aliaspad/.demo-secrets.json (0600, gitignored).
// Public record (addresses/tx hashes only): docs/deploy-record.json, rewritten after each tx.
import { createRequire } from "module";
import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { randomBytes } from "crypto";
const require = createRequire("/home/hatch/workspace/aliaspad/frontend/package.json");
const { ethers } = require("ethers");
const snarkjs = require("snarkjs");
const { buildPoseidon } = require("circomlibjs");

const ROOT = "/home/hatch/workspace/aliaspad";
const RPC = "https://bsc-testnet-dataseed.bnbchain.org";
const PORTAL = "0x000042108465206185A077Edc3F3fd2b49060000";
const GUARDIAN = "0x00004d58290854c5E9880F4b5B1993c6Ad8b0000";
const EXPECTED_DEPLOYER = "0x33c1Fb2CC778898066f59Ec07cCD8E9f25f79c63";
const PLACEHOLDER_CID = "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq"; // labelled placeholder, NOT pinned AliasPad metadata
const GAS = { gasPrice: 100000000n }; // 0.1 gwei, BSC testnet minimum tip
const DEPTH = 20;

const env = readFileSync(`${ROOT}/.env`, "utf8");
const keyMatch = env.match(/(?:PRIVATE_KEY|DEPLOYER_PRIVATE_KEY|KEY)\s*=\s*(0x[0-9a-fA-F]{64})/) || env.match(/(0x[0-9a-fA-F]{64})/);
if (!keyMatch) { console.error("no key found in .env"); process.exit(1); }
const provider = new ethers.JsonRpcProvider(RPC, 97);
const wallet = new ethers.Wallet(keyMatch[1], provider);
if (wallet.address !== EXPECTED_DEPLOYER) { console.error("deployer mismatch", wallet.address); process.exit(1); }

const poseidon = await buildPoseidon();
const F = poseidon.F;
const H = (...xs) => F.toObject(poseidon(xs.map(BigInt)));
const rnd = () => BigInt("0x" + randomBytes(31).toString("hex"));

class Tree {
  constructor() {
    this.zeros = [0n];
    for (let i = 0; i < DEPTH; i++) this.zeros.push(H(this.zeros[i], this.zeros[i]));
    this.filled = [...this.zeros]; this.leaves = []; this.root = this.zeros[DEPTH];
  }
  insert(leaf) {
    let idx = this.leaves.length; this.leaves.push(leaf);
    let cur = leaf;
    for (let i = 0; i < DEPTH; i++) {
      if (idx % 2 === 0) { this.filled[i] = cur; cur = H(cur, this.zeros[i]); }
      else cur = H(this.filled[i], cur);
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
  // Fresh ceremony artifacts exactly as shipped to the frontend.
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input, `${ROOT}/frontend/public/zk/${name}.wasm`, `${ROOT}/frontend/public/zk/${name}.zkey`);
  const vk = JSON.parse(readFileSync(`${ROOT}/frontend/public/zk/${name}_vk.json`, "utf8"));
  const ok = await snarkjs.groth16.verify(vk, publicSignals, proof);
  const ms = Date.now() - t;
  console.log(`prove ${name}: ${ms}ms verify=${ok}`);
  if (!ok) throw new Error(`proof verify failed ${name}`);
  const raw = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  return { calldata: JSON.parse("[" + raw + "]"), publicSignals, ms };
}

const recordPath = `${ROOT}/docs/deploy-record.json`;
const record = existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, "utf8")) : { chainId: 97, deployer: EXPECTED_DEPLOYER, txs: [] };
const save = () => writeFileSync(recordPath, JSON.stringify(record, null, 1));
async function send(label, txPromise) {
  const tx = await txPromise;
  const rc = await tx.wait();
  if (rc.status !== 1) throw new Error(`${label} reverted ${tx.hash}`);
  record.txs.push({ label, hash: tx.hash, block: rc.blockNumber, gasUsed: rc.gasUsed.toString(), contractAddress: rc.contractAddress || undefined });
  save();
  console.log(`${label}: ${tx.hash} block=${rc.blockNumber} gas=${rc.gasUsed}${rc.contractAddress ? " addr=" + rc.contractAddress : ""}`);
  return rc;
}
const artifact = (name) => JSON.parse(readFileSync(`${ROOT}/contracts/out/${name}.sol/${name}.json`, "utf8"));
async function deploy(label, name, args = []) {
  const a = artifact(name);
  const f = new ethers.ContractFactory(a.abi, a.bytecode.object, wallet);
  const c = await f.deploy(...args, GAS);
  const rc = await send(label, Promise.resolve(c.deploymentTransaction()));
  return { contract: c, address: await c.getAddress(), receipt: rc };
}

// Salt mining: token = EIP-1167 clone of TOKEN_IMPL deployed by Portal (fork/spike verified).
const TOKEN_IMPL = "0x7777c57ff7dc441c1715b2e36fa581c48B782222";
const initCode = "0x3d602d80600a3d3981f3363d3d373d3d3d363d73" + TOKEN_IMPL.slice(2).toLowerCase() + "5af43d82803e903d91602b57fd5bf3";
const tokenInitCodeHash = ethers.keccak256(initCode);
function mineSalt() {
  const t = Date.now(); let tries = 0;
  while (true) {
    const salt = ethers.hexlify(randomBytes(32)); tries++;
    const predicted = ethers.getCreate2Address(PORTAL, salt, tokenInitCodeHash);
    if (predicted.toLowerCase().endsWith("7777")) return { salt, predicted, tries, ms: Date.now() - t };
  }
}

const bal0 = await provider.getBalance(wallet.address);
console.log("deployer", wallet.address, "balance", ethers.formatEther(bal0), "tBNB, block", await provider.getBlockNumber());
record.startBalanceTbnb = ethers.formatEther(bal0);
record.tokenDeployer = PORTAL; record.tokenInitCodeHash = tokenInitCodeHash; record.tokenImpl = TOKEN_IMPL;
save();

// 1. PoseidonHasher (circomlibjs bytecode)
const hasherBytecode = readFileSync(`${ROOT}/circuits/build/PoseidonHasher.bytecode.hex`, "utf8").trim();
const hasherTx = await wallet.sendTransaction({ data: hasherBytecode, ...GAS });
const hasherRc = await send("deploy PoseidonHasher", Promise.resolve(hasherTx));
const hasher = hasherRc.contractAddress;
record.poseidonHasher = hasher; save();

// 2. Verifiers (fresh ceremony)
const buyV = await deploy("deploy BuyVerifier", "BuyVerifier");
const claimV = await deploy("deploy ClaimVerifier", "ClaimVerifier");
record.buyVerifier = buyV.address; record.claimVerifier = claimV.address; save();

// 3. Pools
const pool01 = await deploy("deploy ShieldedPool 0.1", "ShieldedPool", [hasher, buyV.address, ethers.parseEther("0.1")]);
const pool001 = await deploy("deploy ShieldedPool 0.01", "ShieldedPool", [hasher, buyV.address, ethers.parseEther("0.01")]);
record.shieldedPool01 = pool01.address; record.shieldedPool001 = pool001.address; save();

// 4. Factory
const factory = await deploy("deploy PrivateLauncherFactory", "PrivateLauncherFactory", [PORTAL, GUARDIAN, claimV.address, hasher]);
record.privateLauncherFactory = factory.address; save();

// 5. Authorize factory on both pools
await send("pool0.1 authorizeFactory", pool01.contract.authorizeFactory(factory.address, true, GAS));
await send("pool0.01 authorizeFactory", pool001.contract.authorizeFactory(factory.address, true, GAS));

// Verify reads
const reads = {
  pool01Denom: ethers.formatEther(await pool01.contract.DENOM()),
  pool001Denom: ethers.formatEther(await pool001.contract.DENOM()),
  pool01DepositCount: (await pool01.contract.depositCount()).toString(),
  pool001DepositCount: (await pool001.contract.depositCount()).toString(),
  factoryHub: await factory.contract.hub(),
  factoryGuardian: await factory.contract.guardian(),
  factoryBeacon: await factory.contract.beacon(),
  factoryClaimVerifier: await factory.contract.claimVerifier(),
  factoryHasher: await factory.contract.hasher(),
  launcherCount: (await factory.contract.launcherCount()).toString(),
  pool01FactoryAuthorized: await pool01.contract.authorizedFactory(factory.address),
  pool001FactoryAuthorized: await pool001.contract.authorizedFactory(factory.address),
};
console.log("reads", reads); record.readsAfterDeploy = reads; save();

const portalAbi = ["function newLauncher(address,bytes) payable returns (address)", "function SALT_LOCK_FEE() view returns (uint256)", "function getLauncher(address) view returns (address)"];
const portal = new ethers.Contract(PORTAL, portalAbi, wallet);
const saltFee = await portal.SALT_LOCK_FEE();
console.log("SALT_LOCK_FEE", ethers.formatEther(saltFee));
record.saltLockFeeTbnb = ethers.formatEther(saltFee); save();

const launcherAbi = artifact("PrivateLauncher").abi;
async function createLaunch({ label, name, symbol, target, saleDuration, epochDuration, cap, launchId, pool }) {
  const mined = mineSalt();
  console.log(label, "salt", mined.salt, "predicted token", mined.predicted, "tries", mined.tries, mined.ms + "ms");
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const data = coder.encode(
    ["tuple(string,string,string,bytes32,uint256,uint256,uint256,uint256,uint256,address)"],
    [[name, symbol, PLACEHOLDER_CID, mined.salt, target, saleDuration, epochDuration, cap, launchId, pool]]);
  const rc = await send(label, portal.newLauncher(factory.address, data, { value: saltFee, ...GAS }));
  const launcherAddr = await factory.contract.launcherOf(launchId);
  const launcher = new ethers.Contract(launcherAddr, launcherAbi, wallet);
  const info = {
    label, name, symbol, launchId: launchId.toString(), launcher: launcherAddr,
    salt: mined.salt, predictedToken: mined.predicted, saltTries: mined.tries,
    targetTbnb: ethers.formatEther(target), saleDurationSec: saleDuration, epochDurationSec: epochDuration,
    capPerAlias: cap, shieldedPool: pool, meta: PLACEHOLDER_CID, metaIsPlaceholder: true,
    createTx: rc.hash, startTime: Number(await launcher.startTime()), saleDeadline: Number(await launcher.saleDeadline()),
    creator: await launcher.creator(), portalFactory: await portal.getLauncher(launcherAddr),
  };
  console.log(label, info);
  return { launcher, info };
}

async function depositAndBuy({ label, poolContract, denom, launcher, launchId }) {
  const id = rnd(), k = rnd(), s = rnd();
  const commitment = H(k, s);
  const depRc = await send(`${label} deposit`, poolContract.deposit(commitment, { value: denom, ...GAS }));
  const tree = new Tree(); tree.insert(commitment);
  const root = await poolContract.currentRoot();
  if (root !== tree.root) throw new Error(`${label} root mismatch chain=${root} local=${tree.root}`);
  const epoch = await launcher.currentEpoch();
  const aliasId = H(id, launchId);
  const { calldata, ms } = await prove("alias_buy", {
    root: root.toString(), nullifierHash: H(k, 1n).toString(), aliasId: aliasId.toString(),
    launchId: launchId.toString(), epoch: epoch.toString(),
    k: k.toString(), s: s.toString(), id: id.toString(), ...tree.path(0),
  });
  const [pA, pB, pC] = calldata;
  const buyRc = await send(`${label} buy`, launcher.buy(pA, pB, pC, root, H(k, 1n), aliasId, epoch, GAS));
  const buyTree = new Tree(); buyTree.insert(H(aliasId, 1n));
  const chainBuyRoot = await launcher.buyRoot();
  if (chainBuyRoot !== buyTree.root) throw new Error(`${label} buyRoot mismatch`);
  return { id, k, s, aliasId, commitment, epoch, proveMs: ms, depositTx: depRc.hash, buyTx: buyRc.hash, buyTree };
}

// Demo launch: 3.2 tBNB graduation target, 14 days, 1-day epochs, cap 5.
const demo = await createLaunch({
  label: "create demo launch (ADEMO)", name: "AliasPad Demo", symbol: "ADEMO",
  target: ethers.parseEther("3.2"), saleDuration: 14 * 86400, epochDuration: 86400,
  cap: 5, launchId: 1n, pool: pool01.address,
});
record.demoLaunch = demo.info; save();

const demoBuy = await depositAndBuy({
  label: "demo", poolContract: pool01.contract, denom: ethers.parseEther("0.1"),
  launcher: demo.launcher, launchId: 1n,
});
record.demoLaunch.aliasId = demoBuy.aliasId.toString();
record.demoLaunch.depositTx = demoBuy.depositTx; record.demoLaunch.buyTx = demoBuy.buyTx;
record.demoLaunch.buyProveMsNode = demoBuy.proveMs;
record.demoLaunch.raisedTbnb = ethers.formatEther(await demo.launcher.raised());
record.demoLaunch.ticketsSold = (await demo.launcher.ticketsSold()).toString();
record.demoLaunch.aliasCount = (await demo.launcher.aliasCount()).toString();
record.demoLaunch.anonymitySetPool01 = (await pool01.contract.depositCount()).toString();
save();
console.log("demo state", record.demoLaunch);

// Claim-proof self-test (mode 3, local only, nothing sent) with fresh artifacts.
const claimSelf = await prove("alias_claim", {
  buyRoot: demoBuy.buyTree.root.toString(),
  claimNullifier: H(demoBuy.id, 1n, 3n, 0n).toString(),
  launchId: "1", recipient: BigInt(wallet.address).toString(), mode: "3",
  id: demoBuy.id.toString(), ...demoBuy.buyTree.path(0),
});
record.claimProveMsNodeSelfTest = claimSelf.ms; save();

// Refund-path demo: 0.01 pool, target 0.02 (2 tickets), short window, buy 1, refund after expiry.
const refund = await createLaunch({
  label: "create refund demo launch (AREF)", name: "AliasPad Refund Demo", symbol: "AREF",
  target: ethers.parseEther("0.02"), saleDuration: 180, epochDuration: 180,
  cap: 5, launchId: 2n, pool: pool001.address,
});
record.refundLaunch = refund.info; save();
const refundBuy = await depositAndBuy({
  label: "refund-demo", poolContract: pool001.contract, denom: ethers.parseEther("0.01"),
  launcher: refund.launcher, launchId: 2n,
});
record.refundLaunch.aliasId = refundBuy.aliasId.toString();
record.refundLaunch.depositTx = refundBuy.depositTx; record.refundLaunch.buyTx = refundBuy.buyTx;
record.refundLaunch.buyProveMsNode = refundBuy.proveMs;
record.refundLaunch.raisedTbnb = ethers.formatEther(await refund.launcher.raised());
save();

// Persist demo secrets privately (needed later to claim demo reserve; refund secret for record).
writeFileSync(`${ROOT}/.demo-secrets.json`, JSON.stringify({
  note: "AliasPad demo note/identity secrets. Private, gitignored, never commit/print. Demo identity claims reserve after graduation; refund identity already refunded.",
  demo: { launchId: "1", id: demoBuy.id.toString(), k: demoBuy.k.toString(), s: demoBuy.s.toString(), aliasId: demoBuy.aliasId.toString(), buyLeafIndex: 0 },
  refund: { launchId: "2", id: refundBuy.id.toString(), k: refundBuy.k.toString(), s: refundBuy.s.toString(), aliasId: refundBuy.aliasId.toString(), buyLeafIndex: 0 },
}, null, 1), { mode: 0o600 });
chmodSync(`${ROOT}/.demo-secrets.json`, 0o600);

const deadline = Number(await refund.launcher.saleDeadline());
const waitMs = Math.max(0, (deadline + 3) * 1000 - Date.now());
console.log(`waiting ${Math.round(waitMs / 1000)}s for refund demo deadline ${new Date(deadline * 1000).toISOString()}`);
await new Promise(r => setTimeout(r, waitMs));
const refundProof = await prove("alias_claim", {
  buyRoot: refundBuy.buyTree.root.toString(),
  claimNullifier: H(refundBuy.id, 2n, 4n, 0n).toString(),
  launchId: "2", recipient: BigInt(wallet.address).toString(), mode: "4",
  id: refundBuy.id.toString(), ...refundBuy.buyTree.path(0),
});
const balBeforeRefund = await provider.getBalance(wallet.address);
const [rpA, rpB, rpC] = refundProof.calldata;
const refundRc = await send("refund-demo claimRefund", refund.launcher.claimRefund(
  rpA, rpB, rpC, refundBuy.buyTree.root, H(refundBuy.id, 2n, 4n, 0n), wallet.address, GAS));
const balAfterRefund = await provider.getBalance(wallet.address);
record.refundLaunch.refundTx = refundRc.hash;
record.refundLaunch.refundProveMsNode = refundProof.ms;
record.refundLaunch.refundRecipient = wallet.address;
record.refundLaunch.launcherBalanceAfterTbnb = ethers.formatEther(await provider.getBalance(refund.info.launcher));
record.refundLaunch.claimsPaid = (await refund.launcher.claimsPaid()).toString();
save();
console.log("refund done, deployer delta tBNB", ethers.formatEther(balAfterRefund - balBeforeRefund));

const balEnd = await provider.getBalance(wallet.address);
record.endBalanceTbnb = ethers.formatEther(balEnd);
record.demoLaunch.anonymitySetPool01Final = (await pool01.contract.depositCount()).toString();
record.refundLaunch.anonymitySetPool001Final = (await pool001.contract.depositCount()).toString();
save();
console.log("END balance", ethers.formatEther(balEnd), "tBNB");
console.log(JSON.stringify(record, null, 1));
process.exit(0);
