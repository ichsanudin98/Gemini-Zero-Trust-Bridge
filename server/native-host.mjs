#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const NATIVE_HOST_NAME = 'com.zerotrustbridge.host';
const MAX_MESSAGE_BYTES = 1024 * 1024;
const SERVER_ENTRY = fileURLToPath(new URL('./server.mjs', import.meta.url));
const HOST_ENTRY = fileURLToPath(import.meta.url);
const DEFAULT_STATE_DIR = path.join(os.homedir(), '.local', 'state', 'zero-trust-bridge');

export function encodeNativeMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  if (payload.length > MAX_MESSAGE_BYTES) throw new Error('Pesan native melebihi 1 MB.');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

export function createNativeReader(onMessage) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length === 0 || length > MAX_MESSAGE_BYTES) {
        buffer = Buffer.alloc(0);
        throw new Error('Panjang pesan native tidak valid.');
      }
      if (buffer.length < 4 + length) return;
      const body = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = buffer.subarray(4 + length);
      onMessage(JSON.parse(body));
    }
  };
}

function pidStore(stateDir = DEFAULT_STATE_DIR) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync(stateDir);
  const file = path.join(root, 'native-pids.json');
  const read = () => {
    if (!fs.existsSync(file)) return {};
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).nlink !== 1) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  };
  const write = next => {
    if (fs.existsSync(file) && (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).nlink !== 1)) return;
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(temp, file); } catch (err) { fs.rmSync(temp, { force: true }); throw err; }
  };
  return {
    record(port, info) { const cur = read(); cur[String(port)] = info; write(cur); },
    get(port) { return read()[String(port)] || null; },
    remove(port) { const cur = read(); if (Object.hasOwn(cur, String(port))) { delete cur[String(port)]; write(cur); } },
  };
}

function findAvailablePort(preferred = 43110) {
  const tryPort = port => new Promise(resolve => {
    const srv = net.createServer();
    srv.once('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => {
      const bound = srv.address().port;
      srv.close(() => resolve(bound));
    });
  });
  return (async () => {
    const base = Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535 ? preferred : 43110;
    for (let p = base; p < Math.min(65535, base + 25); p++) {
      const free = await tryPort(p);
      if (free) return free;
    }
    const ephemeral = await tryPort(0);
    if (!ephemeral) throw new Error('Tidak ada port lokal 127.0.0.1 yang tersedia.');
    return ephemeral;
  })();
}

export async function launchWorkspaceServer({ workspacePath, extensionId, port, dockerImage, commandTimeout, stateDir = DEFAULT_STATE_DIR, spawnFn = spawn } = {}) {
  if (!/^[a-p]{32}$/.test(String(extensionId || ''))) throw new Error('Extension ID tidak valid.');
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) throw new Error('Path workspace wajib diisi.');
  const expanded = workspacePath.trim().replace(/^~(?=$|[/\\])/, os.homedir());
  const resolved = path.resolve(expanded);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error(`Folder workspace tidak ditemukan: ${resolved}`);
  const realWorkspace = fs.realpathSync(resolved);
  const chosenPort = await findAvailablePort(port);

  const args = [SERVER_ENTRY, '--workspace', realWorkspace, '--ext-id', extensionId, '--port', String(chosenPort)];
  if (typeof dockerImage === 'string' && dockerImage.trim()) args.push('--docker', dockerImage.trim());
  if (Number.isInteger(commandTimeout) && commandTimeout >= 100 && commandTimeout <= 300000) args.push('--command-timeout', String(commandTimeout));

  const child = spawnFn(process.execPath, args, {
    cwd: realWorkspace,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '', done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
      finish(reject, new Error(stderr.trim() || 'Timeout menunggu server Zero Trust Bridge aktif.'));
    }, 10000);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
      const match = /Koneksi\s*:\s*ztbridge:v1:(\d+):([a-f0-9]{64})/.exec(stdout);
      if (!match) return;
      const boundPort = Number(match[1]);
      try { pidStore(stateDir).record(boundPort, { pid: child.pid, workspace: realWorkspace, startedAt: Date.now() }); } catch { /* tracking best-effort */ }
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      finish(resolve, { ok: true, port: boundPort, token: match[2], workspace: path.basename(realWorkspace), pid: child.pid });
    });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.once('error', err => finish(reject, err));
    child.once('exit', code => {
      finish(reject, new Error(stderr.trim() || stdout.trim() || `Server berhenti lebih awal (exit ${code}).`));
    });
  });
}

export async function stopWorkspaceServer({ port, stateDir = DEFAULT_STATE_DIR } = {}) {
  const numPort = Number(port);
  if (!Number.isInteger(numPort) || numPort < 1024 || numPort > 65535) throw new Error('Port tidak valid.');
  const store = pidStore(stateDir);
  const entry = store.get(numPort);
  if (!entry || !Number.isInteger(entry.pid) || entry.pid < 1) {
    throw new Error(`Port ${numPort} tidak tercatat dijalankan oleh launcher ekstensi. Hentikan dari terminal jika masih berjalan.`);
  }
  let alive = true;
  try { process.kill(entry.pid, 0); } catch (err) { if (err.code === 'ESRCH') alive = false; }
  if (!alive) {
    store.remove(numPort);
    return { ok: true, port: numPort, alreadyStopped: true, stopped: false };
  }
  if (process.platform !== 'win32') {
    const check = spawnSync('ps', ['-p', String(entry.pid), '-o', 'args='], { encoding: 'utf8' });
    if (check.status === 0 && !String(check.stdout || '').includes(SERVER_ENTRY)) {
      store.remove(numPort);
      throw new Error('PID server berubah; hentikan manual di terminal.');
    }
  }
  process.kill(entry.pid, 'SIGTERM');
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    try { process.kill(entry.pid, 0); } catch (err) { if (err.code === 'ESRCH') { alive = false; break; } }
  }
  if (alive) {
    try { process.kill(entry.pid, 'SIGKILL'); } catch { /* ignore */ }
  }
  store.remove(numPort);
  return { ok: true, port: numPort, pid: entry.pid, stopped: true };
}

export function buildManifest({ extensionIds, hostPath = HOST_ENTRY } = {}) {
  const validIds = (extensionIds || []).map(x => x.trim()).filter(id => /^[a-p]{32}$/.test(id));
  if (!validIds.length) throw new Error('Minimal satu Extension ID (32 karakter a-p) wajib diisi.');
  return {
    name: NATIVE_HOST_NAME,
    description: 'Zero Trust Bridge local workspace launcher',
    path: hostPath,
    type: 'stdio',
    allowed_origins: validIds.map(id => `chrome-extension://${id}/`),
  };
}

export function installNativeManifest({
  extensionIds,
  configHome,
  hostPath = HOST_ENTRY,
  platform = process.platform,
  writeRegistry = platform === 'win32',
} = {}) {
  if (platform !== 'win32') fs.chmodSync(hostPath, 0o755);
  const written = [];
  if (platform === 'win32') {
    const baseDir = configHome || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const targetDir = path.join(baseDir, 'ZeroTrustBridge');
    fs.mkdirSync(targetDir, { recursive: true });
    const cmdPath = path.join(targetDir, 'native-host-launcher.cmd');
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${hostPath}" %*\r\n`);
    const manifest = buildManifest({ extensionIds, hostPath: cmdPath });
    const manifestFile = path.join(targetDir, `${NATIVE_HOST_NAME}.json`);
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    written.push(cmdPath, manifestFile);
    if (writeRegistry) {
      for (const key of [
        `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
        `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      ]) {
        spawnSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestFile, '/f'], { encoding: 'utf8' });
      }
    }
    return { manifest, written };
  }
  const manifest = buildManifest({ extensionIds, hostPath });
  const home = os.homedir();
  const root = configHome || (platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(home, '.config'));
  const browsers = platform === 'darwin'
    ? ['Google/Chrome', 'Chromium', 'BraveSoftware/Brave-Browser', 'Microsoft Edge']
    : ['google-chrome', 'chromium', 'BraveSoftware/Brave-Browser', 'microsoft-edge'];
  const alwaysWrite = platform === 'darwin' ? new Set(['Google/Chrome', 'Chromium']) : new Set(['google-chrome', 'chromium']);
  for (const browser of browsers) {
    const browserDir = path.join(root, browser);
    if (!alwaysWrite.has(browser) && !fs.existsSync(browserDir)) continue;
    const targetDir = path.join(browserDir, 'NativeMessagingHosts');
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o755 });
    const file = path.join(targetDir, `${NATIVE_HOST_NAME}.json`);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
    written.push(file);
  }
  return { manifest, written };
}

export function uninstallNativeManifest({
  configHome,
  platform = process.platform,
  writeRegistry = platform === 'win32',
} = {}) {
  const removed = [];
  if (platform === 'win32') {
    const baseDir = configHome || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const targetDir = path.join(baseDir, 'ZeroTrustBridge');
    for (const file of [path.join(targetDir, `${NATIVE_HOST_NAME}.json`), path.join(targetDir, 'native-host-launcher.cmd')]) {
      if (fs.existsSync(file)) { fs.unlinkSync(file); removed.push(file); }
    }
    if (writeRegistry) {
      for (const key of [
        `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
        `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      ]) {
        spawnSync('reg', ['delete', key, '/f'], { encoding: 'utf8' });
      }
    }
    return { removed };
  }
  const home = os.homedir();
  const root = configHome || (platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(home, '.config'));
  const browsers = platform === 'darwin'
    ? ['Google/Chrome', 'Chromium', 'BraveSoftware/Brave-Browser', 'Microsoft Edge']
    : ['google-chrome', 'chromium', 'BraveSoftware/Brave-Browser', 'microsoft-edge'];
  for (const browser of browsers) {
    const file = path.join(root, browser, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`);
    if (fs.existsSync(file)) { fs.unlinkSync(file); removed.push(file); }
  }
  return { removed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes('--install')) {
    const idx = process.argv.indexOf('--ext-id');
    const rawIds = idx >= 0 ? process.argv[idx + 1] : '';
    try {
      const { written } = installNativeManifest({ extensionIds: String(rawIds || '').split(',') });
      console.log(`Native messaging host terpasang untuk ${NATIVE_HOST_NAME}:\n${written.map(f => `  - ${f}`).join('\n')}`);
    } catch (err) {
      console.error(err.message);
      process.exitCode = 1;
    }
  } else if (process.argv.includes('--uninstall')) {
    try {
      const { removed } = uninstallNativeManifest();
      console.log(removed.length
        ? `Native messaging host dihapus:\n${removed.map(f => `  - ${f}`).join('\n')}`
        : `Tidak ada manifest ${NATIVE_HOST_NAME} yang ditemukan.`);
    } catch (err) {
      console.error(err.message);
      process.exitCode = 1;
    }
  } else {
    const originMatch = /^chrome-extension:\/\/([a-p]{32})\/?$/.exec(process.argv[2] || '');
    const callerExtId = originMatch ? originMatch[1] : null;
    const reply = obj => process.stdout.write(encodeNativeMessage(obj));
    const feed = createNativeReader(async msg => {
      try {
        if (msg?.action === 'ping') {
          reply({ ok: true, name: NATIVE_HOST_NAME, version: '2.8.2', platform: process.platform });
          process.exit(0);
        }
        if (msg?.action === 'launch') {
          const extId = callerExtId || (/^[a-p]{32}$/.test(msg.extensionId || '') ? msg.extensionId : null);
          const result = await launchWorkspaceServer({
            workspacePath: msg.workspacePath,
            extensionId: extId,
            port: msg.port ? Number(msg.port) : undefined,
            dockerImage: msg.dockerImage,
            commandTimeout: msg.commandTimeout ? Number(msg.commandTimeout) : undefined,
          });
          reply(result);
          process.exit(0);
        }
        if (msg?.action === 'stop') {
          const result = await stopWorkspaceServer({ port: msg.port });
          reply(result);
          process.exit(0);
        }
        reply({ ok: false, error: 'Aksi native host tidak dikenal.' });
        process.exit(0);
      } catch (err) {
        reply({ ok: false, error: err.message || 'Gagal menjalankan bridge.' });
        process.exit(0);
      }
    });
    process.stdin.on('data', chunk => {
      try { feed(chunk); }
      catch (err) {
        reply({ ok: false, error: err.message });
        process.exit(1);
      }
    });
    process.stdin.once('end', () => process.exit(0));
  }
}
