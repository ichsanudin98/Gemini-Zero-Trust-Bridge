import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const SUITES = [
  '/tests/browser-tests.html?provider=gemini',
  '/tests/browser-tests.html?provider=chatgpt',
  '/tests/browser-tests.html?provider=claude',
  '/tests/popup-tests.html',
  '/tests/draft-roundtrip.html',
  '/tests/adapter-recovery.html',
  '/tests/delivery-receipts.html',
  '/tests/permission-automation.html',
  '/tests/progress-sync.html',
];

function findBrowser() {
  const candidates = [
    process.env.CHROME_BIN,
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'brave-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (path.isAbsolute(bin) && fs.existsSync(bin)) return bin;
    const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' });
    if (probe.status === 0 && probe.stdout.trim()) return probe.stdout.trim().split(/\r?\n/)[0];
  }
  return null;
}

function startServer() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!/^\/(tests|extension)\//.test(pathname)) { res.writeHead(404); return res.end(); }
    if (pathname === '/tests/fixtures/popup.html') {
      const html = fs.readFileSync(path.join(root, 'extension/popup.html'), 'utf8')
        .replace('<head>', '<head><base href="/extension/"><script src="/tests/fixtures/popup-mock.js"></script>');
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      return res.end(html);
    }
    const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.css') ? 'text/css' : file.endsWith('.ttf') ? 'font/ttf'
      : file.endsWith('.png') ? 'image/png' : 'text/plain';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function launchCdp(browserBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-chrome-'));
  const args = [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank',
  ];
  const child = spawn(browserBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Timeout menunggu DevTools browser:\n${stderr}`)), 10000);
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Browser keluar lebih awal (${code}):\n${stderr}`)); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
    else resolve(msg.result);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const close = async () => {
    try { ws.close(); } catch {}
    try { child.kill('SIGKILL'); } catch {}
    await new Promise(resolve => child.once('exit', resolve));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };
  return { send, close };
}

const filter = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const selected = filter.length ? SUITES.filter(s => filter.some(f => s.includes(f))) : SUITES;
if (!selected.length) { console.error('Tidak ada suite browser yang cocok.'); process.exit(1); }
if (typeof WebSocket !== 'function') { console.error('Memerlukan Node.js 22+ dengan built-in WebSocket.'); process.exit(1); }

const browserBin = findBrowser();
if (!browserBin) {
  console.error('Chrome/Chromium tidak ditemukan. Set CHROME_BIN atau gunakan `node tests/serve-fixtures.mjs` lalu buka runner di browser.');
  process.exit(1);
}

const { server, port } = await startServer();
const cdp = await launchCdp(browserBin);
let failedSuites = 0;

try {
  for (const suite of selected) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}${suite}` }, sessionId);

    const deadline = Date.now() + 180000;
    let outcome = null, lastParsed = {};
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 250));
      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: 'JSON.stringify({ result: document.body?.dataset?.result || "", text: document.getElementById("results")?.textContent || "", title: document.title })',
        returnByValue: true,
      }, sessionId);
      const parsed = JSON.parse(evalRes.result?.value || '{}');
      lastParsed = parsed;
      if (parsed.result === 'pass' || parsed.result === 'fail') { outcome = parsed; break; }
    }

    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    if (!outcome) {
      failedSuites++;
      console.error(`TIMEOUT ${suite} -> ${lastParsed.text?.split('\n')[0] || lastParsed.title || 'no output'}`);
      continue;
    }
    const lines = outcome.text.split('\n');
    console.log(`${outcome.result.toUpperCase()} ${suite} -> ${lines[0] || outcome.title}`);
    if (outcome.result !== 'pass') {
      failedSuites++;
      for (const line of lines.filter(l => l.startsWith('FAIL '))) console.error(`  ${line}`);
    }
  }
} finally {
  await cdp.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

if (failedSuites > 0) process.exitCode = 1;
