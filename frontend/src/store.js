// Local-only note/identity storage. Secrets never leave this device:
// no backend, no analytics, no accounts. localStorage only.
const KEY = 'aliaspad.v1';

export function loadStore() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { identitySecret: null, notes: [], rpcUrl: null, createdAt: null };
}
export function saveStore(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
export function clearStore() { localStorage.removeItem(KEY); }

// 31 random bytes -> field-safe secret (< BN254 scalar field), as decimal string.
export function randomSecret() {
  const b = new Uint8Array(31);
  crypto.getRandomValues(b);
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return n.toString();
}
export function ensureIdentity(store) {
  if (!store.identitySecret) {
    store.identitySecret = randomSecret();
    store.createdAt = new Date().toISOString();
    saveStore(store);
  }
  return store.identitySecret;
}
export function exportBackup(store) {
  return JSON.stringify({
    app: 'aliaspad-backup', version: 1, chainId: 97,
    exportedAt: new Date().toISOString(),
    warning: 'Contains identity + note secrets. Anyone with this file can spend your tickets. Losing it can mean losing your tickets.',
    identitySecret: store.identitySecret, notes: store.notes,
  }, null, 2);
}
export function importBackup(text) {
  const d = JSON.parse(text);
  if (d.app !== 'aliaspad-backup' || !d.identitySecret || !Array.isArray(d.notes)) {
    throw new Error('Not an AliasPad backup file.');
  }
  const store = loadStore();
  store.identitySecret = String(d.identitySecret);
  const seen = new Set(store.notes.map(n => n.commitment));
  for (const n of d.notes) if (n.commitment && !seen.has(n.commitment)) store.notes.push(n);
  saveStore(store);
  return store;
}
