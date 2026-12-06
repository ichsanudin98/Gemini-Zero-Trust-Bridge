import http from 'node:http';
import '../extension/core/command-policy.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { workspace, hash, diff } from './lib/workspace.mjs';
import { skillLibrary, defaultSkillRoots } from './lib/skills.mjs';
import { commands, PROFILES, TOOLCHAINS, PROFILE_CHAINS, allowedCommands } from './lib/commands.mjs';

const TOOLS = new Set(['list_files', 'read_file', 'search_text', 'patch_file', 'write_file', 'run_command', 'list_skills', 'read_skill']);
const EDITS = new Set(['patch_file', 'write_file']);
const PROVIDERS = new Set(['gemini', 'chatgpt', 'claude']);
const MAX_BODY = 2 * 1024 * 1024;
const clip = (text) => text.length <= 14000 ? text : `${text.slice(0, 4200)}\n... [OUTPUT DIPOTONG; persempit query atau baca per baris] ...\n${text.slice(-9800)}`;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
function pageBounds(args, fallback, maximum) {
  const limit = args.limit ?? fallback, offset = args.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum || !Number.isInteger(offset) || offset < 0 || offset > 1000) throw new Error(`limit harus 1-${maximum}, offset 0-1000 (integer). Persempit dir/query untuk hasil lebih jauh.`);
  return { limit, offset };
}
function resultPage(items, bounds, scanLimited) {
  const { offset, limit } = bounds, selected = [];
  let length = 0;
  for (const item of items.slice(offset, offset + limit)) {
    if (length + item.length + 1 > 12000) break;
    selected.push(item); length += item.length + 1;
  }
  const next = items.length > offset + selected.length ? offset + selected.length : null;
  const offsetLimited = next !== null && next > 1000;
  const nextOffset = offsetLimited ? null : next;
  return { output: selected.join('\n') || '(tidak ada hasil)', page: { offset, limit, nextOffset, scanLimited: scanLimited || offsetLimited },
    warning: (scanLimited || offsetLimited) && nextOffset === null ? '\n[Batas pemindaian tercapai; persempit dir/query.]' : '' };
}

export function createBridge({ workspacePath, extensionIds, port = 43110, dockerImage = null, log = console.log, commandTimeout = 30000, skillsRoots } = {}) {
  const ws = workspace(workspacePath);
  const skills = skillLibrary({ workspacePath: ws.root, roots: skillsRoots });
  if (!extensionIds?.length || extensionIds.some(id => !/^[a-p]{32}$/.test(id))) throw new Error('Extension ID harus 32 karakter a-p.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port tidak valid.');
  const serverId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(`Bearer ${token}`);
  const origins = new Set(extensionIds.map(id => `chrome-extension://${id}`));
  const cli = commands(ws, dockerImage, { timeout: commandTimeout });
  let profile = 'strict', toolchains = [], allowGitWrite = false, timestamps = [], tail = Promise.resolve();
  // Never evict execution IDs: at capacity fail closed until server restart.
  const requests = new Map(), previews = new Map();
  const status = () => ({ ok: true, protocolVersion: 2, workspace: path.basename(ws.root), workspaceId: ws.id, serverId,
    skills: true, profile, toolchains: [...toolchains], allowGitWrite, allowedCommands: allowedCommands({ toolchains }), dockerMode: Boolean(dockerImage) });
  const audit = (event, detail) => log(`[${new Date().toISOString()}] ${event} ${JSON.stringify(detail)}`);
  function validateCall(body) {
    if (!TOOLS.has(body.tool) || !object(body.args)) throw new Error('Tool atau args tidak valid.');
    if (!object(body.context) || body.context.workspaceId !== ws.id || body.context.serverId !== serverId) throw new Error('Workspace/sesi berubah. Hubungkan ulang dan buat permintaan baru.');
    const c = body.context;
    if (!PROVIDERS.has(c.provider) || typeof c.conversationId !== 'string' || !c.conversationId || c.conversationId.length > 300
      || typeof c.requestId !== 'string' || !/^[\w.-]{1,120}$/.test(c.requestId)) throw new Error('Identitas percakapan/permintaan tidak valid.');
    if (['read_file', 'patch_file', 'write_file'].includes(body.tool) && (typeof body.args.filePath !== 'string' || !body.args.filePath)) throw new Error('filePath wajib diisi.');
    return c;
  }
  function preview(body) {
    const context = validateCall(body);
    if (!EDITS.has(body.tool)) throw new Error('Preview hanya untuk edit file.');
    for (const [key, entry] of previews) if (entry.expires < Date.now()) previews.delete(key);
    if (previews.size >= 100) throw new Error('Terlalu banyak preview. Tunggu preview lama kedaluwarsa.');
    const plan = ws.edit(body.tool, body.args);
    const approvalId = crypto.randomUUID();
    previews.set(approvalId, { fingerprint: hash(JSON.stringify({ tool: body.tool, args: body.args, context })), plan, expires: Date.now() + 5 * 60000 });
    return { ok: true, approvalId, baseHash: plan.baseHash, newHash: plan.newHash,
      diff: diff(plan.before, plan.after, body.args.filePath), expiresInSeconds: 300 };
  }
  async function execute(body) {
    const context = validateCall(body);
    if (body.isAuto && body.tool === 'run_command' && ZT.commandKind(body) === 'manual') throw new Error('Perintah ini memerlukan persetujuan manual.');
    const requestKey = `${context.provider}:${context.conversationId}:${context.requestId}`;
    const fingerprint = hash(JSON.stringify({ tool: body.tool, args: body.args }));
    if (requests.has(requestKey)) {
      const prior = requests.get(requestKey);
      if (prior.fingerprint !== fingerprint) throw new Error('ID permintaan dipakai ulang dengan isi berbeda. Gunakan ID baru.');
      return prior.promise;
    }
    if (requests.size >= 5000) throw new Error('Batas 5000 permintaan sesi tercapai. Restart server dan hubungkan ulang.');
    const promise = tail.then(async () => {
      audit('TOOL_START', { tool: body.tool, requestId: context.requestId, provider: context.provider });
      try {
        let output, extra = {};
        const args = body.args;
        switch (body.tool) {
          case 'list_skills': {
            const catalog = skills.list(args);
            output = JSON.stringify(catalog); extra.page = catalog.page;
            break;
          }
          case 'read_skill': {
            const result = skills.read(args);
            output = result.output; extra = { ...result }; delete extra.output;
            break;
          }
          case 'list_files': {
            const depth = Math.min(Math.max(Math.floor(Number(args.depth)) || 2, 1), 4);
            const bounds = pageBounds(args, 50, 250);
            const entries = ws.walk(args.dir || '.', { depth, limit: bounds.offset + bounds.limit + 1 });
            const page = resultPage(entries.map(e => e.relative + (e.directory ? '/' : '')), bounds, entries.scanLimited);
            output = page.output + page.warning; extra.page = page.page;
            break;
          }
          case 'read_file': {
            const target = ws.resolve(args.filePath), text = ws.read(target, 512 * 1024), lines = text.split(/\r?\n/);
            const start = Math.max(1, Math.floor(Number(args.startLine)) || 1);
            const end = Math.min(lines.length, start + 399, Math.max(start, Math.floor(Number(args.endLine)) || start + 249));
            if (args.numbered !== undefined && typeof args.numbered !== 'boolean') throw new Error('numbered harus boolean.');
            extra.fileHash = hash(text);
            if (args.knownHash !== undefined && (typeof args.knownHash !== 'string' || !/^[a-f0-9]{64}$/.test(args.knownHash))) throw new Error('knownHash harus SHA256 dari hasil baca sebelumnya.');
            if (args.knownHash === extra.fileHash) {
              extra.unchanged = true;
              output = `[${args.filePath} SHA256:${extra.fileHash}]\nTidak berubah. Gunakan isi yang sudah tersedia dalam konteks. Untuk bagian yang belum dibaca, baca tanpa knownHash.`;
              break;
            }
            output = `[${args.filePath}:${start}-${end}/${lines.length} SHA256:${extra.fileHash}]\n`
              + lines.slice(start - 1, end).map((line, i) => args.numbered ? `${start + i}: ${line}` : line).join('\n')
              + (end < lines.length ? `\n[next startLine=${end + 1}]` : '');
            break;
          }
          case 'search_text': {
            if (typeof args.query !== 'string' || args.query.length < 2) throw new Error('Query minimal dua karakter.');
            const bounds = pageBounds(args, 20, 100), targetCount = bounds.offset + bounds.limit + 1;
            const results = [], query = args.query.toLowerCase();
            const entries = ws.walk(args.dir || '.', { depth: 30, limit: 10000 });
            for (const entry of entries) {
              if (entry.directory) continue;
              let text;
              try { text = ws.read(entry.full, 256 * 1024); } catch { continue; }
              for (const [i, line] of text.split(/\r?\n/).entries()) {
                if (line.toLowerCase().includes(query)) results.push(`${entry.relative}:${i + 1}: ${line.trim().slice(0, 220)}${line.trim().length > 220 ? '…' : ''}`);
                if (results.length >= targetCount) break;
              }
              if (results.length >= targetCount) break;
            }
            const page = resultPage(results, bounds, entries.scanLimited || entries.length === 10000);
            output = page.output + page.warning; extra.page = page.page;
            break;
          }
          case 'patch_file': case 'write_file': {
            const approved = previews.get(body.approvalId);
            if (!approved || approved.expires < Date.now() || approved.fingerprint !== hash(JSON.stringify({ tool: body.tool, args, context }))) throw new Error('Preview tidak cocok/kedaluwarsa. Buat preview baru dengan ID permintaan baru.');
            previews.delete(body.approvalId);
            ws.apply(approved.plan);
            extra.fileHash = approved.plan.newHash;
            output = `Berhasil ${body.tool}: ${args.filePath}\nSHA256: ${extra.fileHash}`;
            break;
          }
          case 'run_command': {
            if (typeof args.command !== 'string') throw new Error('command wajib diisi.');
            const result = await cli.execute(args.command, args.args || [], { profile, toolchains, allowGitWrite });
            extra.exitCode = result.code;
            output = `Exit code: ${result.code}\n${result.output || '(tanpa output)'}`;
            if (result.code !== 0) return { ok: false, error: clip(output), ...extra };
            break;
          }
        }
        audit('TOOL_OK', { tool: body.tool, requestId: context.requestId });
        return { ok: true, output: clip(output), ...extra };
      } catch (err) {
        audit('TOOL_FAIL', { tool: body.tool, requestId: context.requestId, error: err.message });
        return { ok: false, error: err.message };
      }
    });
    requests.set(requestKey, { fingerprint, promise });
    tail = promise.catch(() => {});
    return promise;
  }
  function send(res, code, body) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== `127.0.0.1:${server.address()?.port}` || !origins.has(req.headers.origin)) return send(res, 403, { ok: false, error: 'Host/Origin ditolak.' });
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Gunakan POST.' });
      const auth = Buffer.from(req.headers.authorization || '');
      if (auth.length !== tokenBuf.length || !crypto.timingSafeEqual(auth, tokenBuf)) return send(res, 401, { ok: false, error: 'Token tidak valid.' });
      timestamps = timestamps.filter(t => Date.now() - t < 60000);
      if (timestamps.length >= 120) return send(res, 429, { ok: false, error: 'Batas 120 request/menit tercapai.' });
      timestamps.push(Date.now());
      let size = 0, chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) { send(res, 413, { ok: false, error: 'Payload melebihi 2 MB.' }); req.resume(); return; }
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
      catch { return send(res, 400, { ok: false, error: 'JSON tidak valid.' }); }
      if (!object(body)) return send(res, 400, { ok: false, error: 'Body harus object.' });
      if (req.url === '/skills') return send(res, 200, { ok: true, ...skills.list(body) });
      if (req.url === '/health') return send(res, 200, status());
      if (req.url === '/config') {
        if ((body.profile !== undefined && (typeof body.profile !== 'string' || !Object.hasOwn(PROFILES, body.profile))) || (body.allowGitWrite !== undefined && typeof body.allowGitWrite !== 'boolean')) return send(res, 400, { ok: false, error: 'Konfigurasi tidak valid.' });
        if (body.toolchains !== undefined && (!Array.isArray(body.toolchains) || body.toolchains.length > 4
          || body.toolchains.some(name => typeof name !== 'string' || !Object.hasOwn(TOOLCHAINS, name)) || body.profile !== undefined)) return send(res, 400, { ok: false, error: 'Toolchain tidak valid. Pilih Node.js, Python, Go, atau Gradle.' });
        if (body.toolchains !== undefined) {
          toolchains = [...new Set(body.toolchains)];
          profile = Object.keys(PROFILE_CHAINS).find(key => JSON.stringify(PROFILE_CHAINS[key]) === JSON.stringify(toolchains)) || 'custom';
        } else if (body.profile !== undefined) { profile = body.profile; toolchains = [...PROFILE_CHAINS[profile]]; }
        allowGitWrite = body.allowGitWrite ?? allowGitWrite;
        audit('CONFIG', { profile, toolchains, allowGitWrite });
        return send(res, 200, status());
      }
      if (req.url === '/preview') return send(res, 200, preview(body));
      if (req.url === '/result') {
        const c = validateCall(body), prior = requests.get(`${c.provider}:${c.conversationId}:${c.requestId}`);
        if (!prior) return send(res, 200, { ok: false, notFound: true, error: 'ID belum diterima server.' });
        if (prior.fingerprint !== hash(JSON.stringify({ tool: body.tool, args: body.args }))) throw new Error('ID permintaan tidak cocok.');
        return send(res, 200, { ok: true, found: true, result: await prior.promise });
      }
      if (req.url === '/execute') return send(res, 200, await execute(body));
      return send(res, 404, { ok: false, error: 'Endpoint tidak ditemukan.' });
    } catch (err) { send(res, 400, { ok: false, error: err.message }); }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  return { server, token, status, close: async () => {
    await cli.shutdown(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }, listen: () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(server.address()); });
  }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const get = (flag, fallback = null) => { const i = process.argv.indexOf(flag); return i < 0 ? fallback : process.argv[i + 1]; };
  try {
    const root = get('--workspace'), ids = get('--ext-id');
    if (!root || !ids) throw new Error('Usage: node server/server.mjs --workspace <PATH> --ext-id <ID[,ID]> [--port 43110] [--docker IMAGE] [--skills-dir PATH]');
    const workspacePath = root.replace(/^~(?=$|[/\\])/, os.homedir()), extraSkills = [];
    for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === '--skills-dir') {
      const dir = process.argv[++i];
      if (!dir || dir.startsWith('--')) throw new Error('--skills-dir memerlukan path direktori.');
      extraSkills.push(path.resolve(dir.replace(/^~(?=$|[/\\])/, os.homedir())));
    }
    const bridge = createBridge({ workspacePath, extensionIds: ids.split(',').map(x => x.trim()).filter(Boolean),
      port: Number(get('--port', '43110')), dockerImage: get('--docker'),
      skillsRoots: extraSkills.length ? [...defaultSkillRoots(workspacePath), ...extraSkills] : undefined });
    const address = await bridge.listen();
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; await bridge.close(); };
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
    console.log(`\nZERO TRUST BRIDGE v2 AKTIF\n  Bind       : http://127.0.0.1:${address.port}\n  Workspace  : ${fs.realpathSync(root.replace(/^~(?=$|[/\\])/, os.homedir()))}\n  Default    : strict | git READ-ONLY\n  Docker     : ${get('--docker') || 'OFF (build tools execute trusted project code on host)'}\n  Token      : ${bridge.token}\n  Koneksi    : ztbridge:v1:${address.port}:${bridge.token}\n`);
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
