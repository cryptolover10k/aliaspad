// Headless Chromium: screenshots of key screens + browser proving measurement.
// Uses Playwright + Chromium already installed for the ZK spike (no new download).
// Serves ../dist statically. Usage: node scripts/measure-and-screenshot.mjs
import { createRequire } from 'module';
import { createServer } from 'http';
import { readFile } from 'fs/promises';
import { extname, join, normalize } from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('/home/hatch/workspace/aliaspad-zk-spike/node_modules/playwright')); }

const dist = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dist');
const shots = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'screenshots');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.zkey': 'application/octet-stream' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const file = join(dist, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = process.env.ALIASPAD_BASE_URL || `http://127.0.0.1:${server.address().port}`;
console.log('serving', base);

const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY;
let proxy;
if (proxyUrl) { const u = new URL(proxyUrl); proxy = { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; }
const browser = await chromium.launch(proxy ? { proxy } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// VM Chromium cannot tunnel to the public RPC through the egress proxy; forward
// RPC JSON-RPC through Node (which can) so the UI still renders real chain data.
await page.route(/bsc-testnet.*|aliaspad\.govmind\.xyz.*|aliaspad.*\.vercel\.app.*/, async route => {
  try {
    const req = route.request();
    const res = await fetch(req.url(), { method: req.method(), headers: { 'content-type': 'application/json' }, body: req.postData() || undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('content-type') || 'application/octet-stream', body: Buffer.from(await res.arrayBuffer()) });
  } catch (e) { await route.abort(); }
});
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push(String(e)));

const screens = [
  ['#/launches', '01-launches.png'],
  ['#/launch/1', '02-launch-detail.png'],
  ['#/create', '03-create.png'],
  ['#/join/1', '04-join-privately.png'],
  ['#/notes', '05-my-notes.png'],
];
for (const [hash, file] of screens) {
  await page.goto(base + '/' + hash, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);
  await page.screenshot({ path: join(shots, file), fullPage: true });
  console.log('screenshot', file);
}
// Salt mining measure
const salt = await page.evaluate(() => window.__aliaspadMineSalt());
console.log('salt mining:', JSON.stringify(salt));
// Browser proving self-test (first run includes wasm/zkey fetch from local server)
let t0 = Date.now();
const first = await page.evaluate(() => window.__aliaspadProveSelfTest());
console.log('proving first run (incl. artifact fetch):', JSON.stringify(first), 'wallMs', Date.now() - t0);
// Second run: artifacts cached by browser HTTP cache / snarkjs in-memory
t0 = Date.now();
const second = await page.evaluate(() => window.__aliaspadProveSelfTest());
console.log('proving second run:', JSON.stringify(second), 'wallMs', Date.now() - t0);
// Mobile viewport shot
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(base + '/#/launches', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);
await page.screenshot({ path: join(shots, '06-launches-mobile.png'), fullPage: true });
console.log('screenshot 06-launches-mobile.png');
console.log('launches text:', (await page.evaluate(() => document.body.innerText)).slice(0,2000));
console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
server.close();
