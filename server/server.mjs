import http from 'node:http';
import '../extension/core/command-policy.js';
import '../extension/core/protocol.js';
import '../extension/core/redaction.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { workspace, hash, diff } from './lib/workspace.mjs';
import { skillLibrary, defaultSkillRoots } from './lib/skills.mjs';
import { workspaceProgress, sameCursor } from './lib/progress.mjs';
import { commands, PROFILES, TOOLCHAINS, PROFILE_CHAINS, allowedCommands } from './lib/commands.mjs';

const TOOLS = new Set(['list_files', 'read_file', 'read_files', 'search_text', 'patch_file', 'write_file', 'run_command', 'list_skills', 'read_skill', 'read_progress', 'update_progress']);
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
    if (selected.length && length + item.length + 1 > 2200) break;
    selected.push(item); length += item.length + 1;
  }
  const next = items.length > offset + selected.length ? offset + selected.length : null;
  const offsetLimited = next !== null && next > 1000;
  const nextOffset = offsetLimited ? null : next;
  return { output: selected.join('\n') || '(tidak ada hasil)', page: { offset, limit, nextOffset, scanLimited: scanLimited || offsetLimited },
    warning: (scanLimited || offsetLimited) && nextOffset === null ? '\n[Batas pemindaian tercapai; persempit dir/query.]' : '' };
}

export function createBridge({ workspacePath, extensionIds, port = 43110, dockerImage = null, log = console.log, commandTimeout = 30000, skillsRoots, progressDirectory } = {}) {
  const ws = workspace(workspacePath);
  const skills = skillLibrary({ workspacePath: ws.root, roots: skillsRoots });
  if (!extensionIds?.length || extensionIds.some(id => !/^[a-p]{32}$/.test(id))) throw new Error('Extension ID harus 32 karakter a-p.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port tidak valid.');
  if (!Number.isInteger(commandTimeout) || commandTimeout < 100 || commandTimeout > 300000) throw new Error('commandTimeout harus 100-300000 ms.');
  const serverId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(`Bearer ${token}`);
  const origins = new Set(extensionIds.map(id => `chrome-extension://${id}`));
  const cli = commands(ws, dockerImage, { timeout: commandTimeout });
  const progress = workspaceProgress(ws.id, { directory: progressDirectory, owner: serverId });
  let profile = 'strict', toolchains = [], allowGitWrite = false, readTimestamps = [], actionTimestamps = [], tail = Promise.resolve();
  // Never evict execution IDs: at capacity fail closed until server restart.
  const requests = new Map(), previews = new Map(), undos = [];
  let undoBytes = 0;
  const status = () => ({ ok: true, protocolVersion: 2, workspace: path.basename(ws.root), workspaceId: ws.id, serverId,
    progressCursor: progress.cursor(), progress: true, skills: true, profile, toolchains: [...toolchains], allowGitWrite, allowedCommands: allowedCommands({ toolchains }), dockerMode: Boolean(dockerImage), commandTimeout });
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
      let tracked = false;
      try {
        const mutating = EDITS.has(body.tool) || (body.tool === 'run_command' && ZT.commandKind(body) !== 'read');
        if (mutating && !sameCursor(body.progressCursor, progress.cursor())) return { ok: false, needsSync: true,
          error: 'Konteks chat tertinggal. Sinkronkan progres workspace sebelum menjalankan aksi ini.', progress: progress.snapshot(body.progressCursor, context) };
        let output, extra = {};
        const args = body.args;
        switch (body.tool) {
          case 'read_progress': {
            const snapshot = progress.snapshot(body.args.sinceCursor, context);
            const packed = { ...snapshot, events: [] };
            for (const event of [...snapshot.events].reverse()) {
              const compact = { ...event, author: { provider: event.author.provider } };
              if (JSON.stringify(packed).length + JSON.stringify(compact).length > 12500) break;
              packed.events.push(compact);
            }
            packed.omitted += snapshot.events.length - packed.events.length;
            output = JSON.stringify(packed); extra.progressCursor = snapshot.cursor;
            break;
          }
          case 'update_progress': return progress.update(context, body.args);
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
          case 'read_file':
          case 'read_files': {
            const readSingleFile = item => {
              if (!object(item) || typeof item.filePath !== 'string' || !item.filePath) throw new Error('filePath wajib diisi.');
              const target = ws.resolve(item.filePath), text = ws.read(target, 512 * 1024), lines = text.split(/\r?\n/);
              const start = Math.max(1, Math.floor(Number(item.startLine)) || 1);
              const requestedEnd = Math.floor(Number(item.endLine)) || (start + 99);
              const maxEnd = Math.min(lines.length, start + 199, Math.max(start, requestedEnd));
              if (item.numbered !== undefined && typeof item.numbered !== 'boolean') throw new Error('numbered harus boolean.');
              const fileHash = hash(text);
              if (item.knownHash !== undefined && (typeof item.knownHash !== 'string' || !/^[a-f0-9]{64}$/.test(item.knownHash))) throw new Error('knownHash harus SHA256 dari hasil baca sebelumnya.');
              if (item.knownHash === fileHash) {
                return { fileHash, unchanged: true, output: `[${item.filePath} SHA256:${fileHash}]\nTidak berubah. Gunakan isi yang sudah tersedia dalam konteks. Untuk bagian yang belum dibaca, baca tanpa knownHash.` };
              }
              const formattedLines = [];
              let used = 0;
              for (let idx = start - 1; idx < maxEnd; idx++) {
                const formattedLine = item.numbered ? `${idx + 1}: ${lines[idx]}` : lines[idx];
                const addLen = (formattedLines.length ? 1 : 0) + formattedLine.length;
                if (formattedLines.length && used + addLen > 2150) break;
                formattedLines.push(formattedLine);
                used += addLen;
              }
              const actualEnd = Math.min(lines.length, start + Math.max(formattedLines.length, 1) - 1);
              return {
                fileHash,
                unchanged: false,
                output: `[${item.filePath}:${start}-${actualEnd}/${lines.length} SHA256:${fileHash}]\n`
                  + formattedLines.join('\n')
                  + (actualEnd < lines.length ? `\n[next startLine=${actualEnd + 1}]` : ''),
              };
            };
            if (body.tool === 'read_file') {
              const single = readSingleFile(args);
              output = single.output;
              extra.fileHash = single.fileHash;
              if (single.unchanged) extra.unchanged = true;
              break;
            }
            if (!Array.isArray(args.files) || args.files.length < 1 || args.files.length > 10) {
              throw new Error('files harus array 1-10 item.');
            }
            const parts = [], fileHashes = {};
            let totalLen = 0, nextIndex = null;
            for (const [index, item] of args.files.entries()) {
              const single = readSingleFile(item);
              const sep = parts.length ? 2 : 0;
              if (parts.length && totalLen + sep + single.output.length > 2300) {
                nextIndex = index;
                break;
              }
              parts.push(single.output);
              totalLen += sep + single.output.length;
              fileHashes[item.filePath] = single.fileHash;
            }
            extra.fileHashes = fileHashes;
            if (nextIndex !== null) extra.nextIndex = nextIndex;
            output = parts.join('\n\n') + (nextIndex !== null ? `\n\n[nextIndex=${nextIndex}]` : '');
            break;
          }
          case 'search_text': {
            if (typeof args.query !== 'string' || args.query.length < 2) throw new Error('Query minimal dua karakter.');
            if (args.caseSensitive !== undefined && typeof args.caseSensitive !== 'boolean') throw new Error('caseSensitive harus boolean.');
            let exts = null;
            if (args.extensions !== undefined) {
              if (!Array.isArray(args.extensions) || args.extensions.length < 1 || args.extensions.length > 20
                || args.extensions.some(e => typeof e !== 'string' || !/^\.?[a-zA-Z0-9_-]{1,20}$/.test(e))) {
                throw new Error('extensions harus array 1-20 ekstensi file yang valid.');
              }
              exts = new Set(args.extensions.map(e => (e.startsWith('.') ? e : `.${e}`).toLowerCase()));
            }
            const bounds = pageBounds(args, 20, 100), targetCount = bounds.offset + bounds.limit + 1;
            const results = [], query = args.caseSensitive ? args.query : args.query.toLowerCase();
            const entries = ws.walk(args.dir || '.', { depth: 30, limit: 10000 });
            for (const entry of entries) {
              if (entry.directory) continue;
              if (exts && !exts.has(path.extname(entry.relative).toLowerCase())) continue;
              let text;
              try { text = ws.read(entry.full, 256 * 1024); } catch { continue; }
              const haystack = args.caseSensitive ? text : text.toLowerCase();
              if (!haystack.includes(query)) continue;
              const lines = text.split(/\r?\n/), needles = args.caseSensitive ? lines : haystack.split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                if (needles[i].includes(query)) {
                  const trimmed = lines[i].trim();
                  results.push(`${entry.relative}:${i + 1}: ${trimmed.slice(0, 220)}${trimmed.length > 220 ? '…' : ''}`);
                  if (results.length >= targetCount) break;
                }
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
            progress.record(context, { tool: body.tool, target: args.filePath.slice(0, 300), status: 'running', requestId: context.requestId }); tracked = true;
            ws.apply(approved.plan);
            const undoId = crypto.randomUUID();
            const entry = { undoId, filePath: args.filePath, target: approved.plan.target, before: approved.plan.before,
              baseHash: approved.plan.baseHash, newHash: approved.plan.newHash, bytes: Buffer.byteLength(approved.plan.before) };
            undos.push(entry); undoBytes += entry.bytes;
            while (undos.length > 25 || (undos.length > 1 && undoBytes > 5 * 1024 * 1024)) { undoBytes -= undos.shift().bytes; }
            extra.fileHash = approved.plan.newHash; extra.undoId = undoId;
            output = `Berhasil ${body.tool}: ${args.filePath}\nSHA256: ${extra.fileHash}`;
            break;
          }
          case 'run_command': {
            if (typeof args.command !== 'string') throw new Error('command wajib diisi.');
            if (mutating) { progress.record(context, { tool: body.tool, target: [args.command, ...(args.args || [])].join(' ').slice(0, 300), status: 'running', requestId: context.requestId }); tracked = true; }
            const result = await cli.execute(args.command, args.args || [], { profile, toolchains, allowGitWrite });
            if (tracked) { extra.progressCursor = progress.finish(context, context.requestId, { status: result.code === 0 ? 'ok' : 'error', exitCode: result.code }); tracked = false; }
            extra.exitCode = result.code;
            output = `Exit code: ${result.code}\n${ZT.redactText(result.output || '(tanpa output)')}`;
            if (result.code !== 0) return { ok: false, error: clip(output), ...extra };
            break;
          }
        }
        if (tracked) { extra.progressCursor = progress.finish(context, context.requestId, { status: 'ok', ...(extra.fileHash ? { fileHash: extra.fileHash } : {}) }); tracked = false; }
        audit('TOOL_OK', { tool: body.tool, requestId: context.requestId });
        return { ok: true, output: clip(output), ...extra };
      } catch (err) {
        if (tracked) {
          try { progress.finish(context, context.requestId, { status: 'uncertain' }); }
          catch { return { ok: false, uncertain: true, error: 'Aksi sudah dimulai tetapi pencatatan progres gagal. Periksa keadaan workspace; jangan ulang aksi otomatis.' }; }
        }
        const safeErr = body.tool === 'run_command' ? ZT.redactText(err.message) : err.message;
        audit('TOOL_FAIL', { tool: body.tool, requestId: context.requestId, error: safeErr });
        return { ok: false, error: safeErr };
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
  const READ_ROUTES = new Set(['/health', '/progress', '/skills', '/result', '/diagnostics/delivery', '/handoff-context']);
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== `127.0.0.1:${server.address()?.port}` || !origins.has(req.headers.origin)) return send(res, 403, { ok: false, error: 'Host/Origin ditolak.' });
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Gunakan POST.' });
      const auth = Buffer.from(req.headers.authorization || '');
      if (auth.length !== tokenBuf.length || !crypto.timingSafeEqual(auth, tokenBuf)) return send(res, 401, { ok: false, error: 'Token tidak valid.' });
      const now = Date.now();
      if (READ_ROUTES.has(req.url)) {
        readTimestamps = readTimestamps.filter(t => now - t < 60000);
        if (readTimestamps.length >= 300) return send(res, 429, { ok: false, error: 'Batas 300 request baca/menit tercapai.' });
        readTimestamps.push(now);
      } else {
        actionTimestamps = actionTimestamps.filter(t => now - t < 60000);
        if (actionTimestamps.length >= 120) return send(res, 429, { ok: false, error: 'Batas 120 request/menit tercapai.' });
        actionTimestamps.push(now);
      }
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
      if (req.url === '/diagnostics/delivery') {
        const context = validateCall({ ...body, tool: 'read_progress', args: {} });
        audit('DELIVERY_DIAGNOSTIC', { provider: context.provider, ...ZT.cleanDeliveryDiagnostic(body.diagnostic) });
        return send(res, 200, { ok: true });
      }
      if (req.url === '/progress/report') {
        const context = validateCall({ ...body, tool: 'update_progress', args: body.args });
        const job = tail.then(() => progress.update(context, body.args)); tail = job.catch(() => {});
        return send(res, 200, await job);
      }
      if (req.url === '/progress') {
        validateCall({ ...body, tool: 'read_progress', args: {} });
        return send(res, 200, { ok: true, ...progress.snapshot(body.sinceCursor, body.context) });
      }
      if (req.url === '/handoff-context') {
        validateCall({ ...body, tool: 'read_progress', args: {} });
        return send(res, 200, { ok: true, dirtyFiles: await cli.dirtyFiles() });
      }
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
      if (req.url === '/undo') {
        const context = validateCall({ ...body, tool: 'patch_file', args: { filePath: 'undo' } });
        if (typeof body.undoId !== 'string' || !body.undoId) throw new Error('undoId wajib diisi.');
        const job = tail.then(async () => {
          const idx = undos.findIndex(entry => entry.undoId === body.undoId);
          if (idx < 0) throw new Error('Data rollback tidak ditemukan atau sudah dipakai.');
          const entry = undos[idx];
          progress.record(context, { tool: 'undo_edit', target: entry.filePath.slice(0, 300), status: 'running', requestId: context.requestId });
          try {
            ws.rollback(entry);
            undos.splice(idx, 1); undoBytes -= entry.bytes;
            const progressCursor = progress.finish(context, context.requestId, { status: 'ok', fileHash: entry.baseHash });
            audit('UNDO_OK', { filePath: entry.filePath, undoId: entry.undoId });
            return { ok: true, filePath: entry.filePath, fileHash: entry.baseHash, deleted: entry.baseHash === 'missing', progressCursor };
          } catch (err) {
            try { progress.finish(context, context.requestId, { status: 'error' }); } catch { /* ignore */ }
            audit('UNDO_FAIL', { filePath: entry.filePath, undoId: entry.undoId, error: err.message });
            return { ok: false, error: err.message };
          }
        });
        tail = job.catch(() => {});
        return send(res, 200, await job);
      }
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
  return { server, token, status, preflight: () => cli.preflight(), close: async () => {
    await cli.shutdown(); progress.close(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }, listen: () => new Promise((resolve, reject) => {
    const failed = error => { progress.close(); reject(error); };
    server.once('error', failed);
    server.once('close', () => progress.close());
    server.listen(port, '127.0.0.1', () => { server.removeListener('error', failed); resolve(server.address()); });
  }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const get = (flag, fallback = null) => { const i = process.argv.indexOf(flag); return i < 0 ? fallback : process.argv[i + 1]; };
  let bridge;
  try {
    const root = get('--workspace'), ids = get('--ext-id');
    if (!root || !ids) throw new Error('Usage: node server/server.mjs --workspace <PATH> --ext-id <ID[,ID]> [--port 43110] [--docker IMAGE] [--command-timeout 30000] [--skills-dir PATH]');
    const workspacePath = root.replace(/^~(?=$|[/\\])/, os.homedir()), extraSkills = [];
    for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === '--skills-dir') {
      const dir = process.argv[++i];
      if (!dir || dir.startsWith('--')) throw new Error('--skills-dir memerlukan path direktori.');
      extraSkills.push(path.resolve(dir.replace(/^~(?=$|[/\\])/, os.homedir())));
    }
    const commandTimeout = Number(get('--command-timeout', '30000'));
    bridge = createBridge({ workspacePath, extensionIds: ids.split(',').map(x => x.trim()).filter(Boolean),
      port: Number(get('--port', '43110')), dockerImage: get('--docker'), commandTimeout,
      skillsRoots: extraSkills.length ? [...defaultSkillRoots(workspacePath), ...extraSkills] : undefined });
    await bridge.preflight();
    const address = await bridge.listen();
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; await bridge.close(); };
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
    console.log(`\nZERO TRUST BRIDGE v2 AKTIF\n  Bind       : http://127.0.0.1:${address.port}\n  Workspace  : ${fs.realpathSync(root.replace(/^~(?=$|[/\\])/, os.homedir()))}\n  Default    : strict | git READ-ONLY\n  Timeout    : ${commandTimeout} ms\n  Docker     : ${get('--docker') || 'OFF (build tools execute trusted project code on host)'}\n  Token      : ${bridge.token}\n  Koneksi    : ztbridge:v1:${address.port}:${bridge.token}\n`);
  } catch (err) {
    if (bridge) await bridge.close().catch(() => {});
    const msg = err.code === 'EADDRINUSE'
      ? `EADDRINUSE: Port ${get('--port', '43110')} sudah dipakai proses lain. Gunakan --port lain atau hentikan server sebelumnya.`
      : err.message;
    console.error(msg); process.exitCode = 1;
  }
}
