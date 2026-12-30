import './style.css';
import { ethers } from 'ethers';
import { loadStore, saveStore, clearStore, randomSecret, ensureIdentity, exportBackup, importBackup } from './store.js';
import * as chain from './chain.js';

const app = document.getElementById('app');
let store = loadStore();
let wallet = null; // {address, signer}
let launchData = { launches: [], source: 'sample', anonymitySet: null };
let cfg = null;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 4) => Number(n ?? 0).toLocaleString(undefined, { maximumFractionDigits: d });
function toast(msg, ms = 4200) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
async function copyText(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(label); }
  catch { prompt('Copy this:', text); }
}
function countdown(unix) {
  const s = unix - Math.floor(Date.now() / 1000);
  if (!unix) return '—';
  if (s <= 0) return 'epoch ended';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h > 0 ? `${h}h ${m}m left in epoch` : `${m}m ${sec}s left in epoch`;
}
function anonymityWarning(l) {
  const set = l.anonymitySet;
  if (set === null || set === undefined) return `<div class="callout warn"><b>Anonymity set unknown.</b> Pool not configured in <span class="mono">config.json</span>, so the deposit count cannot be read from chain. Privacy depends on how many deposits exist — never join a tiny set expecting strong privacy.</div>`;
  if (set < cfg.smallAnonymitySetThreshold)
    return `<div class="callout warn"><b>Small anonymity set: ${set} deposit${set === 1 ? '' : 's'}.</b> Timing correlation is a real risk below ~${cfg.smallAnonymitySetThreshold} deposits. Waiting for more deposits, or depositing well before you buy, protects you more than any proof does.</div>`;
  return '';
}
function whoSeesWhat() {
  return `<div class="strip">
    <div class="card"><h4>Creator sees</h4><p>Alias IDs, tickets per alias, totals. <b>Wallets shown to creator: none.</b> The creator's own address <i>is</i> public on Flap — participant privacy is the claim, not creator anonymity.</p></div>
    <div class="card"><h4>Chain sees</h4><p>Fixed 0.1 tBNB deposits (commitments), nullifiers, alias IDs, epoch totals. Deposits cannot be walked back to buys or claims from chain data.</p></div>
    <div class="card"><h4>AliasPad sees</h4><p>The same public data as everyone else. Static site, no backend, no analytics, no accounts. Secrets are generated and kept on your device; you choose your RPC and relayer.</p></div>
  </div>`;
}
function launchCard(l) {
  const pct = Math.min(100, l.targetTbnb ? (l.raisedTbnb / l.targetTbnb) * 100 : 0);
  const aliases = (l.aliases || []).slice(0, 6).map(a =>
    `<li><span class="mono">${esc(String(a.aliasId).length > 24 ? chain.short(a.aliasId, 8) : a.aliasId)}</span><span>${a.tickets} ticket${a.tickets === 1 ? '' : 's'}</span></li>`).join('');
  return `<div class="card">
    <div class="row" style="justify-content:space-between">
      <h3>${esc(l.name)} <span class="sym">$${esc(l.symbol)}</span></h3>
      ${l.sample ? '<span class="badge sample">SAMPLE DATA</span>' : '<span class="badge live">BSC TESTNET</span>'}
    </div>
    <p class="muted small" style="margin:8px 0 0">${l.status === 'launched' ? 'Launched — claims open' : l.status === 'refunding' ? 'Target missed — refunds open' : `Epoch ${l.epoch} · ${countdown(l.epochEndsAt)}`} · cap ${l.capPerAlias} tickets / alias</p>
    ${l.demo ? '<p class="muted small" style="margin:4px 0 0">Demo launch — aliases seeded by the builder to complete the raise, not organic users. Its on-chain metadata is a placeholder CID (launched before real metadata was pinned; immutable).</p>' : ''}
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="kv"><span>Raised / target</span><b>${fmt(l.raisedTbnb)} / ${fmt(l.targetTbnb)} tBNB</b></div>
    <div class="kv"><span>Anonymity set (pool deposits)</span><b>${l.anonymitySet ?? 'unknown'}${l.anonymityFromChain ? ' · from chain' : l.sample ? ' · sample' : ''}</b></div>
    <div class="kv"><span>Wallets shown to creator</span><b>none</b></div>
    <ul class="aliaslist">${aliases || '<li><span class="muted">No aliases yet</span><span></span></li>'}</ul>
    <div class="row" style="margin-top:14px">
      <a class="btn small" href="#/launch/${l.launchId}" style="text-decoration:none">View launch</a>
      ${l.status === 'open' ? `<a class="btn ghost small" href="#/join/${l.launchId}" style="text-decoration:none">Join privately</a>` : ''}
    </div>
  </div>`;
}

function shell(route, body) {
  const nav = [['#/launches', 'Launches'], ['#/create', 'Create'], ['#/notes', 'My notes']];
  app.innerHTML = `
  <header><div class="hbar">
    <a class="brand" href="#/launches"><img src="aliaspad-logo.svg" alt="AliasPad logo" />AliasPad</a>
    <nav>${nav.map(([h, t]) => `<a href="${h}" class="${route.startsWith(h.slice(2).split('/')[0]) || (route === '' && h === '#/launches') ? 'active' : ''}">${t}</a>`).join('')}</nav>
    <span class="badge">BSC Testnet · chain 97</span>
    <button class="btn ghost small" id="walletBtn">${wallet ? esc(chain.short(wallet.address)) : 'Connect wallet'}</button>
  </div></header>
  <div class="wrap">${body}
    <footer>
      AliasPad — launch under an alias. <b>BSC Testnet only (chain 97); tBNB has no value; never use mainnet funds.</b>
      Privacy-preserving, not “100% privacy”: totals and clearing terms are public, timing and anonymity-set size are residual leaks shown in the UI.
      Static frontend, client-side proving, no backend, no analytics, no accounts.
      ${chain.poolConfigured() ? '' : 'Contracts are not configured in <span class="mono">config.json</span> yet — launches shown are labelled sample data and deposits/buys are disabled until addresses are set.'}
    </footer>
  </div>`;
  document.getElementById('walletBtn').onclick = async () => {
    try { wallet = await chain.connectWallet(); toast(`Connected ${chain.short(wallet.address)} on BSC Testnet`); render(); }
    catch (e) { toast(e.message, 6000); }
  };
}

// ---------- Screens ----------
function screenLaunches() {
  shell('launches', `
    <section class="hero">
      <h1>Launch under an <span class="a">alias.</span></h1>
      <p>Join token launches on BSC Testnet without showing your wallet — to the creator, to other buyers, or to us. Deposit a fixed 0.1 tBNB ticket into a shielded pool, buy under a per-launch alias with a zero-knowledge proof, claim to a fresh address.</p>
      <div class="row">
        <a class="btn" href="#/create" style="text-decoration:none">Create a launch</a>
        <a class="btn ghost" href="#/notes" style="text-decoration:none">My notes</a>
        ${launchData.source === 'sample' ? '<span class="badge sample">SAMPLE DATA — contracts not configured</span>' : '<span class="badge live">LIVE CHAIN READS · BSC TESTNET</span>'}
      </div>
    </section>
    ${whoSeesWhat()}
    <h2 class="page">Launches</h2>
    <p class="muted">${launchData.source === 'sample'
      ? 'Sample launches for layout review. Real launches appear here from chain reads once contract addresses are set in config.json.'
      : 'Read from BSC Testnet via your chosen RPC. Alias lists show IDs and ticket counts only — that is all anyone can see.'}</p>
    <div class="grid">${launchData.launches.map(launchCard).join('')}</div>`);
}

async function screenLaunchDetail(id) {
  const l = launchData.launches.find(x => String(x.launchId) === String(id)) || launchData.launches[0];
  if (!l) { shell('launches', '<p>No launch found.</p>'); return; }
  const proof = await chain.fetchProofPanel(store, l);
  const pct = Math.min(100, l.targetTbnb ? (l.raisedTbnb / l.targetTbnb) * 100 : 0);
  shell('launches', `
    <p style="margin-top:28px"><a href="#/launches">← All launches</a></p>
    <div class="row" style="justify-content:space-between">
      <h2 class="page" style="margin:0">${esc(l.name)} <span style="color:var(--accent)">$${esc(l.symbol)}</span></h2>
      ${l.sample ? '<span class="badge sample">SAMPLE DATA</span>' : '<span class="badge live">BSC TESTNET · chain 97</span>'}
    </div>
    <p class="muted">${l.status === 'launched' ? 'Launched — reserve claims open.' : l.status === 'refunding' ? 'Target missed — refunds open.' : `Epoch ${l.epoch} · ${countdown(l.epochEndsAt)} · same ticket terms for everyone; the raise is hard-capped at target — the filling buy launches, later buys revert and notes stay unspent (no pro-rata).`}</p>
    ${l.demo ? '<p class="muted small">Demo launch — the aliases below were seeded by the builder to complete the raise, not organic users. Every deposit, buy and claim is a real BSC Testnet transaction. Its on-chain metadata is a placeholder CID: it launched before real metadata was pinned and the meta field is immutable, so it may look broken in the Flap UI. New launches default to the real pinned metadata CID (see Create).</p>' : ''}
    ${anonymityWarning(l)}
    <div class="two">
      <div class="card">
        <h3>Raise</h3>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="kv"><span>Raised / target</span><b>${fmt(l.raisedTbnb)} / ${fmt(l.targetTbnb)} tBNB</b></div>
        <div class="kv"><span>Ticket</span><b>${esc(l.ticketTbnb || cfg.ticketDenomTbnb)} tBNB fixed denomination</b></div>
        <div class="kv"><span>Cap per alias</span><b>${l.capPerAlias} tickets</b></div>
        <p class="muted small">Sybil limit, stated plainly: one person can hold many aliases — the cap raises cost, it does not prove uniqueness.</p>
        <div class="kv"><span>Anonymity set</span><b>${l.anonymitySet ?? 'unknown'} deposits${l.anonymityFromChain ? ' (from chain)' : ''}</b></div>
        <div class="kv"><span>Creator address</span><b class="mono">${esc(chain.short(l.creator || '—', 8))} (public on Flap)</b></div>
        ${l.launcher ? `<div class="kv"><span>Launcher</span><b class="mono"><a href="${cfg.explorerUrl}/address/${esc(l.launcher)}" target="_blank" rel="noopener">${esc(chain.short(l.launcher, 8))}</a></b></div>` : ''}
        <div class="row" style="margin-top:16px">
          ${l.status === 'open' ? `<a class="btn" href="#/join/${l.launchId}" style="text-decoration:none">Join privately</a>` : `<a class="btn" href="#/notes" style="text-decoration:none">Claim / refund from My notes</a>`}
        </div>
      </div>
      <div class="card">
        <h3>Aliases in this launch</h3>
        <p class="muted small">IDs and ticket counts only. <b>Wallets shown to creator: none.</b> The same person gets a different, unlinkable alias in every launch.</p>
        <ul class="aliaslist">${(l.aliases || []).map(a => `<li><span class="mono">${esc(String(a.aliasId).length > 24 ? chain.short(a.aliasId, 10) : a.aliasId)}</span><span>${a.tickets} ticket${a.tickets === 1 ? '' : 's'}</span></li>`).join('') || '<li><span class="muted">No aliases yet</span></li>'}</ul>
      </div>
    </div>
    <div class="card" style="margin-top:18px">
      <h3>Proof panel ${proof.fromChain ? '<span class="badge live">READ FROM CHAIN</span>' : '<span class="badge sample">SAMPLE / CONFIG VALUES — not yet read from chain</span>'}</h3>
      <div class="kv"><span>Supply</span><b>${esc(proof.supply || '—')}</b></div>
      <div class="kv"><span>Pool / reserve split</span><b>${esc(proof.split || '—')}</b></div>
      <div class="kv"><span>Liquidity</span><b>${esc(proof.lp || '—')}</b></div>
      <div class="kv"><span>Refund terms</span><b>${esc(proof.refund || '—')}</b></div>
      <p class="muted small">Anti-rug by contract, not by trust: fixed supply, no mint, LP burned at launch, reserve held by the Launcher for alias claims. Verify every value on <a href="${cfg.explorerUrl}" target="_blank" rel="noopener">BSC Testnet explorer</a> — do not trust this page.</p>
    </div>
    ${whoSeesWhat()}`);
}

function screenCreate() {
  const configured = cfg.create.mode === 'portal-newLauncher' && chain.isAddr(cfg.contracts.privateLauncherFactory);
  shell('create', `
    <h2 class="page">Create a launch</h2>
    <p class="muted">BSC Testnet (chain 97) via Flap Pool Launch. Participants will join under aliases; you will see alias IDs and totals, never their wallets.</p>
    <div class="callout warn"><b>Honest limit:</b> Flap requires the real creator address at launch, so <b>your creator address is public</b> on-chain and in Flap's UI. AliasPad protects participants, not the creator. Marketing the launch from a known account links you by choice.</div>
    ${configured ? '' : '<div class="callout warn"><b>Create is not wired yet:</b> <span class="mono">config.json</span> has no PrivateLauncherFactory / create mode set. You can fill the form and mine a salt locally; submission unlocks when the coordinator sets the real factory address. Nothing is sent anywhere from this page in the meantime.</div>'}
    <div class="card">
      <div class="two">
        <div><label>Token name</label><input id="cName" placeholder="Night Market" maxlength="40" /></div>
        <div><label>Symbol</label><input id="cSymbol" placeholder="NMRKT" maxlength="10" /></div>
      </div>
      <div class="two">
        <div><label>Target raise (tBNB) — must be an exact multiple of the 0.1 ticket — 1.6 clears the Flap creation floor at 80% pool share, 3.2 graduates</label><input id="cTarget" type="number" step="0.0001" min="0.1" value="3.2" step="0.1" /></div>
        <div><label>Epoch length (minutes)</label><input id="cEpoch" type="number" min="1" value="60" /></div>
      </div>
      <div class="two">
        <div><label>Cap per alias (tickets)</label><input id="cCap" type="number" min="1" max="100" value="${cfg.capPerAlias}" /></div>
        <div><label>Sale duration (days)</label><input id="cDays" type="number" min="1" max="90" value="7" /></div>
      </div>
      <div class="two">
        <div><label>Launch ID (unique number; aliases derive from it)</label><input id="cLaunchId" type="number" min="1" value="${Math.floor(Date.now() / 1000)}" /></div>
        <div><label>Shielded pool</label><input value="${esc(cfg.contracts.shieldedPool || '(set in config.json at integration)')}" disabled /></div>
      </div>
      <label>Metadata CID (IPFS) — logo + description</label>
      <input id="cMeta" placeholder="${esc(cfg.create.metadataDefaultCid)}" />
      <p class="muted small">Leave blank to use the default: real AliasPad metadata pinned via the Flap gateway — <a href="https://flap.mypinata.cloud/ipfs/${esc(cfg.create.metadataDefaultCid)}" target="_blank" rel="noopener"><span class="mono">${esc(cfg.create.metadataDefaultCid)}</span></a>. Or paste your own pinned CID to override. <b>Metadata is immutable once the launch is created</b> (set at initialization, no setter) — check your CID before submitting. Note: the ADEMO/AREF demo launches predate pinning and carry a placeholder CID on-chain, so they may look broken in Flap's UI; that cannot be changed.</p>
      <label>Salt (token address must end in 7777)</label>
      <div class="row">
        <button class="btn ghost" id="mineBtn">Mine salt client-side</button>
        <span class="muted small" id="mineStatus">~65,536 expected tries, ~0.35s. Mining happens in your browser.</span>
      </div>
      <div id="mineOut"></div>
      <div class="kv" style="margin-top:14px"><span>Salt-lock fee (forwarded to Flap Portal)</span><b>${esc(cfg.create.saltLockFeeTbnb)} tBNB</b></div>
      <div class="kv"><span>Split</span><b>80% pool / 20% reserve for alias claims · LP burned at launch</b></div>
      <div class="kv"><span>Refund</span><b>Target missed → every ticket refundable in full by ZK proof</b></div>
      <div class="row" style="margin-top:18px">
        <button class="btn" id="createBtn" ${configured ? '' : 'disabled'}>${configured ? 'Create launch on BSC Testnet' : 'Create (awaiting factory config)'}</button>
        <button class="btn ghost" id="payloadBtn">Copy create payload (preview)</button>
      </div>
      <div id="createOut"></div>
    </div>
    ${whoSeesWhat()}`);
  let mined = null;
  const form = () => ({
    name: document.getElementById('cName').value.trim(),
    symbol: document.getElementById('cSymbol').value.trim().toUpperCase(),
    meta: document.getElementById('cMeta').value.trim() || cfg.create.metadataDefaultCid,
    targetTbnb: document.getElementById('cTarget').value,
    epochMinutes: Number(document.getElementById('cEpoch').value),
    capPerAlias: Number(document.getElementById('cCap').value),
    saleDurationSec: Number(document.getElementById('cDays').value) * 86400,
    epochDurationSec: Number(document.getElementById('cEpoch').value) * 60,
    launchId: Number(document.getElementById('cLaunchId').value),
    salt: mined?.salt,
  });
  document.getElementById('mineBtn').onclick = async () => {
    const st = document.getElementById('mineStatus');
    st.textContent = 'Mining…';
    mined = await chain.mineSalt({
      deployer: cfg.create.tokenDeployer, initCodeHash: cfg.create.tokenInitCodeHash,
      onProgress: t => { st.textContent = `Mining… ${t.toLocaleString()} tries`; },
    });
    st.textContent = `Found in ${mined.tries.toLocaleString()} tries, ${mined.ms} ms.`;
    document.getElementById('mineOut').innerHTML = `<div class="callout">
      Salt <span class="mono">${esc(mined.salt)}</span><br/>
      Predicted token <span class="mono">${esc(mined.predicted)}</span> (ends 7777)
      ${mined.finalPrediction ? '' : '<br/><b>Prediction not final:</b> config.json has no tokenDeployer/tokenInitCodeHash yet, so this mined against the Portal address + zero init-code hash. Re-mine after integration config lands.'}
    </div>`;
  };
  document.getElementById('payloadBtn').onclick = () => {
    const f = form();
    if (!f.name || !f.symbol) return toast('Enter name and symbol first.');
    if (!f.salt) return toast('Mine a salt first.');
    let encoded = null;
    try { encoded = chain.encodeCreateConfig(f); } catch {}
    copyText(JSON.stringify({ chainId: 97, portal: cfg.contracts.flapPortal, factory: cfg.contracts.privateLauncherFactory || '(not configured)', valueTbnb: cfg.create.saltLockFeeTbnb, config: f, encodedConfig: encoded, note: 'Preview payload; tuple matches PrivateLauncherConfig in contracts/src as read 2026-12-30. Recheck against contract-interface.md at integration.' }, null, 2), 'Create payload copied');
  };
  document.getElementById('createBtn').onclick = async () => {
    const f = form();
    if (!f.name || !f.symbol || !f.salt) return toast('Name, symbol and a mined salt are required.');
    try {
      if (!wallet) wallet = await chain.connectWallet();
      const tx = await chain.submitCreate(wallet.signer, f);
      document.getElementById('createOut').innerHTML = `<div class="callout">Submitted: <a href="${cfg.explorerUrl}/tx/${tx.hash}" target="_blank" rel="noopener" class="mono">${esc(tx.hash)}</a> — waiting for confirmation…</div>`;
      await tx.wait();
      document.getElementById('createOut').innerHTML = `<div class="callout">Launch created on BSC Testnet. Tx <a href="${cfg.explorerUrl}/tx/${tx.hash}" target="_blank" rel="noopener" class="mono">${esc(tx.hash)}</a></div>`;
    } catch (e) { toast(e.shortMessage || e.message, 7000); }
  };
}

function screenJoin(id) {
  const l = launchData.launches.find(x => String(x.launchId) === String(id)) || launchData.launches[0];
  const notes = store.notes;
  shell('launches', `
    <p style="margin-top:28px"><a href="#/launch/${l?.launchId}">← ${esc(l?.name || 'Launch')}</a></p>
    <h2 class="page">Join privately — ${esc(l?.name)} $${esc(l?.symbol)}</h2>
    <p class="muted">BSC Testnet (chain 97). Three steps: deposit a fixed ${esc(cfg.ticketDenomTbnb)} tBNB ticket, wait for the epoch, buy under your alias with a proof made in this browser.</p>
    ${l ? anonymityWarning(l) : ''}
    ${chain.poolConfigured() ? '' : '<div class="callout warn"><b>Pool not configured:</b> <span class="mono">config.json</span> has no ShieldedPool address yet, so deposits and buys cannot be submitted. You can still generate your identity/note locally and run the local proving self-test below — both are real, on-device, and send nothing anywhere.</div>'}
    <div class="card">
      <h3>1 · Your identity &amp; note (on this device only)</h3>
      <p class="muted small">Your identity secret derives a different alias per launch. Note secrets spend tickets. Neither ever leaves this device — back them up in <a href="#/notes">My notes</a>. <b>Losing them means losing your tickets; nobody can recover them.</b></p>
      <div class="kv"><span>Identity</span><b>${store.identitySecret ? 'generated · stored locally' : 'not generated yet'}</b></div>
      <div class="kv"><span>Notes on this device</span><b>${notes.length} (${notes.filter(n => n.status === 'deposited').length} deposited, ${notes.filter(n => n.status === 'new').length} not deposited, ${notes.filter(n => n.status === 'spent').length} spent)</b></div>
      <div class="row" style="margin-top:12px">
        <button class="btn ghost" id="genBtn">${store.identitySecret ? 'Generate a new note' : 'Generate identity + note'}</button>
        <a class="btn ghost" href="#/notes" style="text-decoration:none">Export backup</a>
      </div>
      <div id="genOut"></div>
    </div>
    <div class="card" style="margin-top:18px">
      <h3>2 · Deposit ${esc(cfg.ticketDenomTbnb)} tBNB ticket</h3>
      <p class="muted small">Fixed denomination kills amount-correlation. The chain sees a commitment hash, not an alias and not a name. Deposit well before you buy — depositing and buying in the same minute is a timing leak no proof can fix. Gas is yours for the deposit; buys/claims can be relayed.</p>
      <label>Note to deposit</label>
      <select id="depNote">${notes.filter(n => n.status === 'new').map((n, i) => `<option value="${esc(n.id)}">Note ${esc(n.id.slice(0, 8))} · commitment ${esc(chain.short(n.commitment || '(computed at deposit)', 8))}</option>`).join('') || '<option value="">No undeposited notes — generate one above</option>'}</select>
      <div class="row" style="margin-top:14px"><button class="btn" id="depBtn" ${chain.poolConfigured() ? '' : 'disabled'}>Deposit ${esc(cfg.ticketDenomTbnb)} tBNB on BSC Testnet</button></div>
      <div id="depOut"></div>
    </div>
    <div class="card" style="margin-top:18px">
      <h3>3 · Buy under your alias (epoch ${l?.epoch ?? '—'}${l?.epochEndsAt ? ` · ${countdown(l.epochEndsAt)}` : ''})</h3>
      <p class="muted small">The alias_buy proof shows “I own an unspent deposit” and reveals only a nullifier plus your per-launch alias. Tickets credit the alias, not the submitter — a relayer (or anyone) can submit it and cannot steal or redirect it. Proving downloads ~7 MB of wasm/zkey once, then runs locally.</p>
      ${l?.epochEndsAt && l.epochEndsAt - Date.now()/1000 < 90 && l.epochEndsAt > Date.now()/1000 ? '<div class="callout warn"><b>Epoch ending soon.</b> A buy proof is bound to one epoch; if the epoch rolls while proving, the buy reverts (EpochMismatch) and must be re-proved. Consider waiting for the next epoch.</div>' : ''}
      <label>Deposited note to spend</label>
      <select id="buyNote">${notes.filter(n => n.status === 'deposited').map(n => `<option value="${esc(n.id)}">Note ${esc(n.id.slice(0, 8))} · leaf ${n.leafIndex ?? '?'}</option>`).join('') || '<option value="">No deposited notes yet</option>'}</select>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="buyBtn" ${chain.poolConfigured() && l && !l.sample && l.launcher ? '' : 'disabled'}>Prove &amp; buy 1 ticket</button>
        <button class="btn ghost" id="selfTestBtn">Run local proving self-test</button>
      </div>
      ${l?.sample ? '<p class="muted small">This is a sample launch, so buying is disabled. The self-test proves the real circuits locally with the deployed ceremony artifacts and sends nothing.</p>' : ''}
      <div id="buyOut"></div>
    </div>
    ${whoSeesWhat()}`);

  const progress = (el, steps) => {
    el.innerHTML = `<ul class="steps">${steps.map(s => `<li class="${s.state}">${esc(s.text)}</li>`).join('')}</ul><div class="progress"><i style="width:${Math.round(steps.filter(s => s.state === 'done').length / steps.length * 100)}%"></i></div>`;
  };
  document.getElementById('genBtn').onclick = async () => {
    ensureIdentity(store);
    const note = { id: crypto.randomUUID(), k: randomSecret(), s: randomSecret(), status: 'new', createdAt: new Date().toISOString() };
    store.notes.push(note); saveStore(store);
    const out = document.getElementById('genOut');
    out.innerHTML = '<p class="muted small">Computing commitment (Poseidon, locally)…</p>';
    try {
      const zk = await import('./zk.js');
      note.commitment = await zk.commitmentOf(note);
      const aliasId = await zk.aliasIdOf(store.identitySecret, l.launchId);
      saveStore(store);
      out.innerHTML = `<div class="callout">Note generated and stored locally.<br/>Commitment <span class="mono">${esc(chain.short(note.commitment, 12))}</span><br/>Your alias in this launch will be <span class="mono">${esc(chain.short(aliasId, 12))}</span> — unlinkable to your alias in any other launch.<br/><b>Export a backup now</b> from My notes before depositing.</div>`;
      setTimeout(render, 1600);
    } catch (e) { out.innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; }
  };
  document.getElementById('depBtn').onclick = async () => {
    const out = document.getElementById('depOut');
    const note = store.notes.find(n => n.id === document.getElementById('depNote').value);
    if (!note) return toast('Generate a note first.');
    try {
      if (!wallet) wallet = await chain.connectWallet();
      const zk = await import('./zk.js');
      note.commitment = note.commitment || await zk.commitmentOf(note);
      const pool = await chain.poolContract(store, wallet.signer);
      out.innerHTML = '<p class="muted">Confirm the deposit in your wallet…</p>';
      const tx = await pool.deposit(BigInt(note.commitment), { value: ethers.parseEther(cfg.ticketDenomTbnb) });
      out.innerHTML = `<p class="muted">Deposit submitted <a class="mono" href="${cfg.explorerUrl}/tx/${tx.hash}" target="_blank" rel="noopener">${esc(chain.short(tx.hash, 10))}</a> — waiting…</p>`;
      const rc = await tx.wait();
      note.status = 'deposited'; note.depositTx = tx.hash; saveStore(store);
      out.innerHTML = `<div class="callout">Deposited in block ${rc.blockNumber}. Wait for the epoch (and ideally for more deposits to grow the anonymity set), then buy below. Back up your notes.</div>`;
      setTimeout(render, 1600);
    } catch (e) { out.innerHTML = `<div class="callout bad">${esc(e.shortMessage || e.message)}</div>`; }
  };
  document.getElementById('buyBtn').onclick = async () => {
    const out = document.getElementById('buyOut');
    const note = store.notes.find(n => n.id === document.getElementById('buyNote').value);
    if (!note) return toast('No deposited note selected.');
    const steps = [
      { text: 'Fetch deposit tree from chain (your RPC)', state: 'now' },
      { text: 'Prove alias_buy in your browser', state: '' },
      { text: 'Submit (wallet) or copy payload for a relayer', state: '' },
    ];
    progress(out, steps);
    try {
      const zk = await import('./zk.js');
      const leaves = await chain.fetchDepositLeaves(store);
      steps[0].state = 'done'; steps[1].state = 'now'; progress(out, steps);
      const res = await zk.proveBuy({
        note, identitySecret: store.identitySecret, launchId: l.launchId, epoch: l.epoch,
        depositLeaves: leaves, onStep: m => { steps[1].text = m; progress(out, steps); },
      });
      steps[1].state = 'done'; steps[1].text = `Proof ready in ${(res.proveMs / 1000).toFixed(1)}s — alias ${chain.short(res.aliasId, 10)}`;
      steps[2].state = 'now'; progress(out, steps);
      const data = await chain.encodeLauncherCall('buy', [res.pA, res.pB, res.pC, res.root, res.nullifierHash, res.aliasId, BigInt(l.epoch)]);
      const payload = { chainId: 97, kind: 'alias_buy', to: l.launcher, data, value: '0', aliasId: res.aliasId, launchId: l.launchId, epoch: l.epoch };
      out.innerHTML += `<div class="callout">Your alias: <span class="mono">${esc(res.aliasId)}</span><br/>
        <div class="row" style="margin-top:10px">
          <button class="btn small" id="buySubmit">Submit via connected wallet</button>
          <button class="btn ghost small" id="buyCopy">Copy relayer payload</button>
          ${cfg.relayerUrl ? '<button class="btn ghost small" id="buyRelay">Send to configured relayer</button>' : ''}
        </div>
        <p class="muted small">Submitting from your deposit wallet links that wallet to this alias by timing/gas. A relayer or fresh wallet avoids that; the proof itself cannot be redirected either way.</p></div>`;
      document.getElementById('buyCopy').onclick = () => copyText(JSON.stringify(payload, null, 2), 'Relayer payload copied');
      document.getElementById('buySubmit').onclick = async () => {
        try {
          if (!wallet) wallet = await chain.connectWallet();
          const tx = await wallet.signer.sendTransaction({ to: payload.to, data: payload.data });
          await tx.wait();
          note.status = 'spent'; note.launchId = l.launchId; note.aliasId = res.aliasId; note.buyTx = tx.hash; saveStore(store);
          toast('Ticket bought under your alias'); render();
        } catch (e) { toast(e.shortMessage || e.message, 7000); }
      };
      const relayBtn = document.getElementById('buyRelay');
      if (relayBtn) relayBtn.onclick = async () => {
        const r = await fetch(cfg.relayerUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        toast(r.ok ? 'Sent to relayer' : `Relayer error ${r.status}`);
        if (r.ok) { note.status = 'spent'; note.launchId = l.launchId; note.aliasId = res.aliasId; saveStore(store); }
      };
    } catch (e) { out.innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; }
  };
  document.getElementById('selfTestBtn').onclick = async () => {
    const out = document.getElementById('buyOut');
    out.innerHTML = '<p class="muted">Running local proving self-test (real circuits, deployed ceremony artifacts, nothing sent)…</p>';
    try {
      const zk = await import('./zk.js');
      const t0 = performance.now();
      const r = await zk.proveSelfTest(m => { out.innerHTML = `<p class="muted">${esc(m)}</p>`; });
      out.innerHTML = `<div class="callout"><b>Local proving self-test passed in this browser.</b><br/>
        alias_buy prove: ${(r.buyMs / 1000).toFixed(2)}s · alias_claim prove: ${(r.claimMs / 1000).toFixed(2)}s · total wall ${(performance.now() - t0) / 1000 >= 0 ? ((performance.now() - t0) / 1000).toFixed(2) : ''}s (includes artifact download on first run).<br/>
        <span class="muted small">${esc(r.note)} Phone proving will be slower — measure on your device before relying on short epochs.</span></div>`;
    } catch (e) { out.innerHTML = `<div class="callout bad">Self-test failed: ${esc(e.message)}</div>`; }
  };
}

function screenNotes() {
  const notes = store.notes;
  shell('notes', `
    <h2 class="page">My notes</h2>
    <p class="muted">Stored only in this browser (localStorage). No account, no server copy. <b>Losing your identity/note secrets means losing your tickets — export a backup and keep it somewhere safe.</b> Anyone with the backup file can spend your tickets.</p>
    <div class="card">
      <div class="kv"><span>Identity secret</span><b>${store.identitySecret ? 'present · never shown in full' : 'not generated'}</b></div>
      <div class="kv"><span>Notes</span><b>${notes.length}</b></div>
      <label>Your RPC (BSC Testnet) — queries go to this endpoint; pick one you trust</label>
      <div class="row"><input id="rpcInput" style="flex:1;min-width:260px" value="${esc(store.rpcUrl || cfg.rpcUrl)}" /><button class="btn ghost" id="rpcSave">Save RPC</button></div>
      <div class="row" style="margin-top:16px">
        <button class="btn" id="exportBtn" ${store.identitySecret ? '' : 'disabled'}>Download backup JSON</button>
        <button class="btn ghost" id="copyBackupBtn" ${store.identitySecret ? '' : 'disabled'}>Copy backup</button>
        <label class="btn ghost" style="margin:0">Import backup<input type="file" id="importFile" accept="application/json" class="hidden" /></label>
        <button class="btn ghost" id="clearBtn">Erase everything on this device</button>
      </div>
      <div id="notesOut"></div>
    </div>
    <div class="card" style="margin-top:18px">
      <h3>Notes</h3>
      ${notes.length ? `<table><tr><th>Note</th><th>Status</th><th>Launch / alias</th><th></th></tr>
        ${notes.map(n => `<tr><td class="mono">${esc(n.id.slice(0, 8))}<br/><span class="muted">${esc(chain.short(n.commitment || '', 8))}</span></td>
          <td>${esc(n.status)}</td>
          <td class="mono">${n.launchId ? `#${n.launchId} · ${esc(chain.short(n.aliasId || '', 8))}` : '—'}</td>
          <td>${n.depositTx ? `<a href="${cfg.explorerUrl}/tx/${esc(n.depositTx)}" target="_blank" rel="noopener">deposit tx</a>` : ''}</td></tr>`).join('')}
      </table>` : '<p class="muted">No notes yet. Generate one from a launch’s “Join privately” page.</p>'}
    </div>
    <div class="card" style="margin-top:18px">
      <h3>Claim / refund</h3>
      <p class="muted small">After a launch succeeds, claim reserve tokens to a <b>fresh address</b> (mode 3). If it missed its target, refund the full ticket (mode 4). The alias_claim proof never reveals your alias, and the recipient is bound into the proof — a relayer cannot redirect payout. Fund the recipient from elsewhere, or let a relayer submit, so gas funding does not link it to your deposit wallet.</p>
      <div class="two">
        <div><label>Launch</label><select id="claimLaunch">${launchData.launches.map(l => `<option value="${l.launchId}" ${l.sample ? 'disabled' : ''}>#${l.launchId} ${esc(l.name)} ($${esc(l.symbol)}) — ${esc(l.status)}${l.sample ? ' · sample' : ''}</option>`).join('')}</select></div>
        <div><label>Mode</label><select id="claimMode"><option value="3">3 · Claim reserve tokens (launched)</option><option value="4">4 · Refund ticket (target missed)</option></select></div>
      </div>
      <label>Fresh recipient address</label>
      <input id="claimRecipient" placeholder="0x… (use a brand-new address)" />
      <div class="row" style="margin-top:14px">
        <button class="btn" id="claimBtn" ${chain.poolConfigured() ? '' : 'disabled'}>Prove &amp; claim</button>
        ${chain.poolConfigured() ? '' : '<span class="muted small">Disabled until ShieldedPool is set in config.json.</span>'}
      </div>
      <div id="claimOut"></div>
    </div>
    ${whoSeesWhat()}`);

  document.getElementById('rpcSave').onclick = () => {
    store.rpcUrl = document.getElementById('rpcInput').value.trim() || null;
    saveStore(store); toast('RPC saved'); refreshLaunches();
  };
  document.getElementById('exportBtn').onclick = () => {
    const blob = new Blob([exportBackup(store)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'aliaspad-backup.json'; a.click();
    URL.revokeObjectURL(a.href);
  };
  document.getElementById('copyBackupBtn').onclick = () => copyText(exportBackup(store), 'Backup copied — store it safely');
  document.getElementById('importFile').onchange = async e => {
    try {
      store = importBackup(await e.target.files[0].text());
      toast('Backup imported'); render();
    } catch (err) { toast(err.message, 6000); }
  };
  document.getElementById('clearBtn').onclick = () => {
    if (confirm('Erase identity + all notes from this device? Without a backup this permanently loses any unspent tickets.')) {
      clearStore(); store = loadStore(); render();
    }
  };
  document.getElementById('claimBtn').onclick = async () => {
    const out = document.getElementById('claimOut');
    const launchId = document.getElementById('claimLaunch').value;
    const mode = Number(document.getElementById('claimMode').value);
    const recipient = document.getElementById('claimRecipient').value.trim();
    if (!store.identitySecret) return toast('No identity on this device — import your backup first.');
    if (!ethers.isAddress(recipient)) return toast('Enter a valid fresh recipient address.');
    if (wallet && recipient.toLowerCase() === wallet.address.toLowerCase() &&
        !confirm('That is your connected wallet. Claiming there may link it to this launch. Use a fresh address instead? Cancel to change it.')) return;
    out.innerHTML = '<p class="muted">Fetching buy tree from chain…</p>';
    try {
      const zk = await import('./zk.js');
      const launch = launchData.launches.find(x => String(x.launchId) === String(launchId));
      if (!launch?.launcher) throw new Error('This launch has no launcher address in config.json.');
      const buyEvents = await chain.fetchBuyEvents(store, launch);
      const res = await zk.proveClaim({
        identitySecret: store.identitySecret, launchId, recipient, mode, buyEvents,
        onStep: m => { out.innerHTML = `<p class="muted">${esc(m)}</p>`; },
      });
      const data = await chain.encodeLauncherCall(mode === 3 ? 'claimTokens' : 'claimRefund', [res.pA, res.pB, res.pC, res.buyRoot, res.claimNullifier, recipient]);
      const payload = { chainId: 97, kind: mode === 3 ? 'alias_claim' : 'alias_refund', to: launch.launcher, data, value: '0', launchId: Number(launchId), recipient, mode };
      out.innerHTML = `<div class="callout">Proof ready in ${(res.proveMs / 1000).toFixed(1)}s. Payout is bound to <span class="mono">${esc(chain.short(recipient, 8))}</span>; your alias is not revealed.
        <div class="row" style="margin-top:10px">
          <button class="btn small" id="claimSubmit">Submit via connected wallet</button>
          <button class="btn ghost small" id="claimCopy">Copy relayer payload</button>
          ${cfg.relayerUrl ? '<button class="btn ghost small" id="claimRelay">Send to configured relayer</button>' : ''}
        </div>
        <p class="muted small">Self-submitting from a wallet linked to your deposit weakens unlinkability. Prefer a relayer or an unrelated gas wallet.</p></div>`;
      document.getElementById('claimCopy').onclick = () => copyText(JSON.stringify(payload, null, 2), 'Relayer payload copied');
      document.getElementById('claimSubmit').onclick = async () => {
        try {
          if (!wallet) wallet = await chain.connectWallet();
          const tx = await wallet.signer.sendTransaction({ to: payload.to, data: payload.data });
          await tx.wait(); toast(mode === 3 ? 'Claim submitted' : 'Refund submitted');
        } catch (e) { toast(e.shortMessage || e.message, 7000); }
      };
      const rb = document.getElementById('claimRelay');
      if (rb) rb.onclick = async () => {
        const r = await fetch(cfg.relayerUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        toast(r.ok ? 'Sent to relayer' : `Relayer error ${r.status}`);
      };
    } catch (e) { out.innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; }
  };
}

// ---------- router ----------
async function refreshLaunches() {
  try { launchData = await chain.fetchLaunches(store); } catch { /* keep sample */ }
}
async function render() {
  const hash = location.hash || '#/launches';
  const [, page, arg] = hash.split('/');
  if (page === 'create') screenCreate();
  else if (page === 'notes') screenNotes();
  else if (page === 'launch') await screenLaunchDetail(arg);
  else if (page === 'join') screenJoin(arg);
  else screenLaunches();
  window.scrollTo(0, 0);
}
(async () => {
  cfg = await chain.loadConfig();
  await refreshLaunches();
  window.addEventListener('hashchange', render);
  // Headless measurement hook (scripts/measure-proving.mjs). Local only.
  window.__aliaspadProveSelfTest = async () => {
    const zk = await import('./zk.js');
    return zk.proveSelfTest();
  };
  window.__aliaspadMineSalt = () => chain.mineSalt({ deployer: cfg.create.tokenDeployer, initCodeHash: cfg.create.tokenInitCodeHash });
  await render();
})();
