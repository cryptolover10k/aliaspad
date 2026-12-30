// Chain layer: runtime config.json + ABI JSON files, ethers v6,
// injected EIP-1193 wallet, user-chosen RPC. BSC Testnet (97) only.
import { ethers } from 'ethers';

let cfg = null;
const abiCache = {};

export async function loadConfig() {
  if (cfg) return cfg;
  const r = await fetch('config.json');
  cfg = await r.json();
  return cfg;
}
export function config() { return cfg; }
export async function loadAbi(name) {
  if (!abiCache[name]) abiCache[name] = await (await fetch(`abi/${name}.json`)).json();
  return abiCache[name];
}
export function rpcUrl(store) { return (store && store.rpcUrl) || cfg.rpcUrl; }
export function readProvider(store) { return new ethers.JsonRpcProvider(rpcUrl(store), cfg.chainId); }
export const isAddr = a => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0+$/.test(a);
export const fromBlock = () => Number(cfg.deployBlock || 0);
export const poolConfigured = () => isAddr(cfg.contracts.shieldedPool);
export const short = (s, n = 6) => !s ? '—' : (String(s).length > n * 2 + 1 ? `${String(s).slice(0, n)}…${String(s).slice(-4)}` : String(s));

// ---- wallet (EIP-1193) ----
export async function connectWallet() {
  if (!window.ethereum) throw new Error('No injected wallet found. Install MetaMask (or another EIP-1193 wallet), then reload.');
  const provider = new ethers.BrowserProvider(window.ethereum);
  const accounts = await provider.send('eth_requestAccounts', []);
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== cfg.chainId) {
    try {
      await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x61' }] }); // 97
    } catch (e) {
      if (e.code === 4902) {
        await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [{
          chainId: '0x61', chainName: 'BSC Testnet',
          nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
          rpcUrls: [cfg.rpcUrl], blockExplorerUrls: [cfg.explorerUrl],
        }]});
      } else throw new Error('Please switch your wallet to BSC Testnet (chain 97). AliasPad never uses mainnet.');
    }
  }
  const signer = await new ethers.BrowserProvider(window.ethereum).getSigner();
  return { address: accounts[0], signer };
}


// Chunked eth_getLogs: public BSC testnet RPCs cap log ranges.
export async function queryChunked(contract, filter, store) {
  const provider = readProvider(store);
  const latest = await provider.getBlockNumber();
  const out = []; const CHUNK = 9000;
  for (let from = fromBlock(); from <= latest; from += CHUNK) {
    const to = Math.min(latest, from + CHUNK - 1);
    out.push(...await contract.queryFilter(filter, from, to));
  }
  return out;
}

// ---- reads ----
async function tryCall(contract, fn, ...args) {
  try { return await contract[fn](...args); } catch { return undefined; }
}

export async function fetchLaunches(store) {
  // Returns {launches, source: 'chain'|'config'|'sample', anonymitySet}
  const { SAMPLE_LAUNCHES } = await import('./sample.js');
  let anonymitySet = null;
  if (poolConfigured()) {
    try {
      const pool = new ethers.Contract(cfg.contracts.shieldedPool, await loadAbi('shieldedPool'), readProvider(store));
      anonymitySet = Number(await pool.depositCount());
    } catch {}
  }
  let entries = cfg.launches || [];
  if (entries.length === 0 && isAddr(cfg.contracts.privateLauncherFactory)) {
    try {
      const f = new ethers.Contract(cfg.contracts.privateLauncherFactory, await loadAbi('privateLauncherFactory'), readProvider(store));
      const evs = await queryChunked(f, f.filters.PrivateLauncherCreated(), store);
      entries = evs.map(ev => ({ launchId: Number(ev.args.launchId), launcher: ev.args.launcher, creator: ev.args.creator }));
    } catch {}
  }
  if (entries.length === 0) {
    return { launches: SAMPLE_LAUNCHES.map(l => ({ ...l, anonymitySet: anonymitySet ?? l.anonymitySet, anonymityFromChain: anonymitySet !== null })), source: 'sample', anonymitySet };
  }
  const launches = [];
  for (const entry of entries) {
    const l = { sample: false, capPerAlias: cfg.capPerAlias, epoch: 1, status: 'open', aliases: [], anonymitySet, anonymityFromChain: anonymitySet !== null, ...entry };
    if (isAddr(entry.launcher)) {
      try {
        const c = new ethers.Contract(entry.launcher, await loadAbi('privateLauncher'), readProvider(store));
        const [name, symbol, creator, target, raised, deadline, launched, epoch, tickets, cap, token, poolAddr, startTime, epochDuration, ticketValue, launchPool] = await Promise.all([
          tryCall(c, 'name'), tryCall(c, 'symbol'), tryCall(c, 'creator'), tryCall(c, 'targetRaise'),
          tryCall(c, 'raised'), tryCall(c, 'saleDeadline'), tryCall(c, 'launched'),
          tryCall(c, 'currentEpoch'), tryCall(c, 'ticketsSold'), tryCall(c, 'capPerAlias'),
          tryCall(c, 'token'), tryCall(c, 'pool'), tryCall(c, 'startTime'), tryCall(c, 'epochDuration'), tryCall(c, 'ticketValue'), tryCall(c, 'shieldedPool'),
        ]);
        if (name) l.name = name; if (symbol) l.symbol = symbol; if (creator) l.creator = creator;
        if (target !== undefined) l.targetTbnb = Number(ethers.formatEther(target));
        if (raised !== undefined) l.raisedTbnb = Number(ethers.formatEther(raised));
        if (deadline !== undefined) l.epochEndsAt = Number(deadline);
        if (epoch !== undefined) l.epoch = Number(epoch);
        if (tickets !== undefined) l.ticketsSold = Number(tickets);
        if (cap !== undefined) l.capPerAlias = Number(cap);
        if (token && isAddr(token)) l.token = token;
        if (poolAddr && isAddr(poolAddr)) l.pool = poolAddr;
        if (startTime !== undefined && epochDuration !== undefined && epoch !== undefined)
          l.epochEndsAt = Number(startTime) + Number(epoch) * Number(epochDuration);
        if (ticketValue !== undefined) l.ticketTbnb = ethers.formatEther(ticketValue);
        if (launchPool && isAddr(launchPool)) {
          l.shieldedPool = launchPool;
          try {
            const pc = new ethers.Contract(launchPool, await loadAbi('shieldedPool'), readProvider(store));
            l.anonymitySet = Number(await pc.depositCount()); l.anonymityFromChain = true;
          } catch {}
        }
        l.status = launched ? 'launched' : (l.epochEndsAt && Date.now() / 1000 > (Number(deadline) || Infinity)) ? 'refunding' : 'open';
        l.chainRead = true;
      } catch { l.chainRead = false; }
    }
    // Alias list from TicketBought events on the launcher (IDs + counts only)
    if (isAddr(entry.launcher)) {
      try {
        const lc = new ethers.Contract(entry.launcher, await loadAbi('privateLauncher'), readProvider(store));
        const events = await queryChunked(lc, lc.filters.TicketBought(BigInt(l.launchId)), store);
        const counts = new Map();
        for (const ev of events) {
          const id = ev.args.aliasId.toString();
          counts.set(id, (counts.get(id) || 0) + 1);
        }
        l.aliases = [...counts.entries()].map(([aliasId, tickets]) => ({ aliasId, tickets }));
        if (l.aliases.length === 0) {
          const n = Number(await lc.aliasCount().catch(() => 0));
          for (let i = 0; i < n; i++) {
            const id = await lc.aliasIds(i);
            l.aliases.push({ aliasId: id.toString(), tickets: Number(await lc.aliasTickets(id)) });
          }
        }
        l.raisedTbnb = l.raisedTbnb ?? events.length * Number(cfg.ticketDenomTbnb);
      } catch {}
    }
    launches.push(l);
  }
  return { launches, source: poolConfigured() ? 'chain' : 'config', anonymitySet };
}

export async function fetchProofPanel(store, launch) {
  // Proof panel values read from chain when token/launcher configured; else sample/config text labelled.
  const p = { ...(launch.proof || {}) };
  let fromChain = false;
  if (isAddr(launch.launcher) && !p.supply) {
    try {
      const lc = new ethers.Contract(launch.launcher, await loadAbi('privateLauncher'), readProvider(store));
      const [supply, poolTok, reserveTok, ticket] = await Promise.all([
        lc.TOTAL_SUPPLY(), lc.POOL_TOKEN(), lc.RESERVE_TOKEN(), lc.ticketValue()]);
      p.supply = `${Number(ethers.formatEther(supply)).toLocaleString()} fixed supply (Launcher constant, read from chain)`;
      p.split = `${Number(ethers.formatEther(poolTok)).toLocaleString()} pool (80%) / ${Number(ethers.formatEther(reserveTok)).toLocaleString()} reserve (20%) for alias claims`;
      p.lp = launch.status === 'launched' ? 'LP burned to dead address at launch' : 'LP will be burned to dead address in the launching buy';
      p.refund = `Target missed by deadline → full ${ethers.formatEther(ticket)} tBNB refund per ticket (ZK claim, mode 4)`;
      fromChain = true;
    } catch {}
  }
  if (isAddr(launch.token)) {
    try {
      const t = new ethers.Contract(launch.token, await loadAbi('erc20'), readProvider(store));
      const [supply, decimals] = await Promise.all([t.totalSupply(), t.decimals().catch(() => 18)]);
      p.supply = `${Number(ethers.formatUnits(supply, decimals)).toLocaleString()} total supply (read from token contract)`;
      fromChain = true;
      if (isAddr(launch.pool)) {
        const bal = await t.balanceOf(launch.pool).catch(() => undefined);
        if (bal !== undefined) p.split = `Pool holds ${Number(ethers.formatUnits(bal, decimals)).toLocaleString()} tokens (read from chain); remainder is reserve for alias claims`;
      }
      const dead = await t.balanceOf('0x000000000000000000000000000000000000dEaD').catch(() => undefined);
      if (dead !== undefined && dead > 0n) p.lp = `Dead address holds ${Number(ethers.formatUnits(dead, decimals)).toLocaleString()} tokens (read from chain)`;
    } catch {}
  }
  p.fromChain = fromChain;
  return p;
}

// Deposit commitments in leaf order (for Merkle path reconstruction).
export async function fetchDepositLeaves(store) {
  const pool = new ethers.Contract(cfg.contracts.shieldedPool, await loadAbi('shieldedPool'), readProvider(store));
  const events = await queryChunked(pool, pool.filters.Deposit(), store);
  return events
    .map(ev => ({ commitment: ev.args.commitment.toString(), leafIndex: Number(ev.args.leafIndex) }))
    .sort((a, b) => a.leafIndex - b.leafIndex)
    .map(x => x.commitment);
}
// Buy leaves for a launch in leaf order: leaf = Poseidon(aliasId, 1), computed in zk.js.
export async function fetchBuyEvents(store, launch) {
  const lc = new ethers.Contract(launch.launcher, await loadAbi('privateLauncher'), readProvider(store));
  const events = await queryChunked(lc, lc.filters.TicketBought(BigInt(launch.launchId)), store);
  return events
    .map(ev => ({ aliasId: ev.args.aliasId.toString(), buyLeafIndex: Number(ev.args.buyLeafIndex) }))
    .sort((a, b) => a.buyLeafIndex - b.buyLeafIndex);
}

export async function poolContract(store, signer) {
  return new ethers.Contract(cfg.contracts.shieldedPool, await loadAbi('shieldedPool'), signer || readProvider(store));
}
export async function encodeLauncherCall(fn, args) {
  const iface = new ethers.Interface(await loadAbi('privateLauncher'));
  return iface.encodeFunctionData(fn, args);
}

// Create-launch payload, matching PrivateLauncherConfig in contracts/src
// (read 2026-12-30; contract-interface.md not yet present — recheck at integration):
// Portal.newLauncher(factory, abi.encode((name,symbol,meta,salt,targetRaise,
//   saleDuration,epochDuration,capPerAlias,launchId,shieldedPool)))
export function encodeCreateConfig({ name, symbol, meta, salt, targetTbnb, saleDurationSec, epochDurationSec, capPerAlias, launchId }) {
  const coder = ethers.AbiCoder.defaultAbiCoder();
  return coder.encode(
    ['tuple(string,string,string,bytes32,uint256,uint256,uint256,uint256,uint256,address)'],
    [[name, symbol, meta, salt, ethers.parseEther(String(targetTbnb)), BigInt(saleDurationSec),
      BigInt(epochDurationSec || 3600), BigInt(capPerAlias || cfg.capPerAlias), BigInt(launchId || 1),
      cfg.contracts.shieldedPool || ethers.ZeroAddress]],
  );
}
export async function submitCreate(signer, form) {
  const portal = new ethers.Contract(cfg.contracts.flapPortal, await loadAbi('flapPortal'), signer);
  const data = encodeCreateConfig(form);
  let fee = ethers.parseEther(cfg.create.saltLockFeeTbnb || '0.005');
  try { fee = await portal.SALT_LOCK_FEE(); } catch {} // read live, config is fallback
  return portal.newLauncher(cfg.contracts.privateLauncherFactory, data, { value: fee });
}

// Salt mining: CREATE2 predicted address must end in 7777 (16-bit suffix,
// ~65,536 expected tries, ~0.35s). Chunked so the UI stays responsive.
export async function mineSalt({ deployer, initCodeHash, onProgress }) {
  const dep = isAddr(deployer) ? deployer : cfg.contracts.flapPortal;
  const ich = /^0x[0-9a-fA-F]{64}$/.test(initCodeHash || '') ? initCodeHash : ethers.ZeroHash;
  const finalPrediction = isAddr(deployer) && /^0x[0-9a-fA-F]{64}$/.test(initCodeHash || '');
  const t0 = performance.now();
  let tries = 0;
  // Raw CREATE2 preimage: 0xff ++ deployer(20) ++ salt(32) ++ initCodeHash(32).
  // Check last 2 bytes directly — avoids ethers checksum/hex overhead per try.
  const pre = new Uint8Array(85);
  pre[0] = 0xff;
  pre.set(ethers.getBytes(dep), 1);
  pre.set(ethers.getBytes(ich), 53);
  while (true) {
    for (let i = 0; i < 8000; i++) {
      crypto.getRandomValues(pre.subarray(21, 53));
      const hash = ethers.getBytes(ethers.keccak256(pre));
      tries++;
      if (hash[30] === 0x77 && hash[31] === 0x77) {
        const salt = ethers.hexlify(pre.subarray(21, 53));
        return { salt, predicted: ethers.getAddress(ethers.hexlify(hash.subarray(12))), tries, ms: Math.round(performance.now() - t0), finalPrediction, deployer: dep, initCodeHash: ich };
      }
    }
    if (onProgress) onProgress(tries);
    await new Promise(r => setTimeout(r, 0));
  }
}
