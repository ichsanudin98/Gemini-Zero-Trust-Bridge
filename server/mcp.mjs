import '../extension/core/command-policy.js';
import '../extension/core/redaction.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { workspace, hash, diff } from './lib/workspace.mjs';
import { skillLibrary, defaultSkillRoots } from './lib/skills.mjs';
import { workspaceProgress } from './lib/progress.mjs';
import { commands, TOOLCHAINS } from './lib/commands.mjs';
import { clip, runReadTool } from './lib/file-tools.mjs';

const MCP_TOOLS = [
  { name: 'list_files', description: 'List workspace files and folders respecting jail and secret filters.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', properties: { dir: { type: 'string' }, depth: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'read_file', description: 'Read a UTF-8 workspace file page (~100 lines / ~2150 chars) with SHA256.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', required: ['filePath'], properties: { filePath: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, numbered: { type: 'boolean' }, knownHash: { type: 'string' } } } },
  { name: 'read_files', description: 'Read up to 10 workspace files with per-page budget.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'object', required: ['filePath'], properties: { filePath: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, numbered: { type: 'boolean' }, knownHash: { type: 'string' } } } } } } },
  { name: 'file_outline', description: 'Extract compact symbol/heading outline with line numbers.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', required: ['filePath'], properties: { filePath: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'search_text', description: 'Search workspace text with optional extensions, excludeDirs, safe regex, and paging.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, dir: { type: 'string' }, extensions: { type: 'array', items: { type: 'string' } }, excludeDirs: { type: 'array', items: { type: 'string' } }, regex: { type: 'boolean' }, caseSensitive: { type: 'boolean' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'list_skills', description: 'List available local SKILL.md metadata.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'read_skill', description: 'Read a local skill file by catalog skillId.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', required: ['skillId'], properties: { skillId: { type: 'string' }, path: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, knownHash: { type: 'string' } } } },
  { name: 'read_progress', description: 'Read shared workspace progress journal.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, inputSchema: { type: 'object', properties: { sinceCursor: { type: 'object' } } } },
  { name: 'update_progress', description: 'Record workspace summary/decisions/next steps with CAS baseCursor.', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, inputSchema: { type: 'object', required: ['baseCursor', 'summary'], properties: { baseCursor: { type: 'object' }, summary: { type: 'string' }, goal: { type: 'string' }, decisions: { type: 'array', items: { type: 'string' } }, next: { type: 'array', items: { type: 'string' } } } } },
  { name: 'patch_file', description: 'Patch an existing file guarded by expectedHash (supports dryRun).', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, inputSchema: { type: 'object', required: ['filePath', 'expectedHash'], properties: { filePath: { type: 'string' }, expectedHash: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' }, edits: { type: 'array', items: { type: 'object' } }, dryRun: { type: 'boolean' } } } },
  { name: 'write_file', description: 'Create/overwrite a file guarded by expectedHash ("missing" for new file).', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, inputSchema: { type: 'object', required: ['filePath', 'content', 'expectedHash'], properties: { filePath: { type: 'string' }, content: { type: 'string' }, expectedHash: { type: 'string' }, dryRun: { type: 'boolean' } } } },
  { name: 'move_file', description: 'Move/rename a workspace file guarded by expectedHash (dryRun in read-only mode).', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }, inputSchema: { type: 'object', required: ['filePath', 'targetPath', 'expectedHash'], properties: { filePath: { type: 'string' }, targetPath: { type: 'string' }, expectedHash: { type: 'string' }, targetExpectedHash: { type: 'string' }, dryRun: { type: 'boolean' } } } },
  { name: 'delete_file', description: 'Delete a workspace file guarded by expectedHash (dryRun in read-only mode).', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }, inputSchema: { type: 'object', required: ['filePath', 'expectedHash'], properties: { filePath: { type: 'string' }, expectedHash: { type: 'string' }, dryRun: { type: 'boolean' } } } },
  { name: 'undo_edit', description: 'Rollback a previous MCP file edit by undoId when the target hash still matches.', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }, inputSchema: { type: 'object', required: ['undoId'], properties: { undoId: { type: 'string' } } } },
  { name: 'run_command', description: 'Run an allowlisted command (git/ls + enabled toolchains) with output redaction.', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }, inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } } } },
];

const MCP_RESOURCES = [
  { uri: 'ztbridge://workspace/overview', name: 'Workspace Overview', description: 'Workspace name, Git branch, dirty file count, and depth-1 entries.', mimeType: 'application/json' },
  { uri: 'ztbridge://workspace/progress', name: 'Shared Progress Journal', description: 'Latest workspace progress cursor, checkpoint, and recent events.', mimeType: 'application/json' },
  { uri: 'ztbridge://skills/catalog', name: 'Local Skills Catalog', description: 'Discovered local SKILL.md metadata entries.', mimeType: 'application/json' },
];

const MCP_RESOURCE_TEMPLATES = [
  { uriTemplate: 'ztbridge://skills/{skillId}', name: 'Local Skill Content', description: 'Read SKILL.md for a discovered local skill ID.', mimeType: 'text/markdown' },
];

const MCP_PROMPTS = [
  { name: 'handoff', description: 'Continue work from shared workspace progress and .ai-handoff.md.', arguments: [{ name: 'notes', description: 'Optional task notes', required: false }] },
  { name: 'second-opinion', description: 'Audit code or recent edits critically without modifying files.', arguments: [{ name: 'focus', description: 'Target files or concern to inspect', required: false }] },
  { name: 'review-diff', description: 'Review dirty workspace changes, propose fixes, and verify.', arguments: [{ name: 'target', description: 'Optional file or test scope', required: false }] },
];

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const MUTATIONS = new Set(['patch_file', 'write_file', 'move_file', 'delete_file']);

export function createMcpServer({
  workspacePath,
  allowEdit = false,
  toolchains = [],
  allowGitWrite = false,
  dockerImage = null,
  commandTimeout = 30000,
  skillsRoots,
  progressDirectory,
  log = () => {},
} = {}) {
  const validChains = [...new Set((toolchains || []).filter(name => Object.hasOwn(TOOLCHAINS, name)))];
  const ws = workspace(workspacePath);
  const skills = skillLibrary({ workspacePath: ws.root, roots: skillsRoots });
  const serverId = crypto.randomUUID();
  const cli = commands(ws, dockerImage, { timeout: commandTimeout });
  const progress = workspaceProgress(ws.id, { directory: progressDirectory, owner: serverId });
  let tail = Promise.resolve();
  let seq = 0;
  const undos = [];
  let undoBytes = 0;
  const ctx = () => ({ provider: 'mcp', conversationId: serverId, requestId: `mcp-${++seq}` });
  const audit = (event, detail) => log(`[${new Date().toISOString()}] ${event} ${JSON.stringify(detail)}`);

  async function callTool(name, rawArgs) {
    const args = rawArgs === undefined ? {} : rawArgs;
    if (!object(args)) throw new Error('arguments harus object.');
    if (['list_files', 'read_file', 'read_files', 'file_outline', 'search_text'].includes(name)) {
      return runReadTool(ws, name, args).output;
    }
    if (name === 'list_skills') return JSON.stringify(skills.list(args));
    if (name === 'read_skill') return skills.read(args).output;
    if (name === 'read_progress') return JSON.stringify(progress.snapshot(args.sinceCursor, ctx()));
    if (name === 'update_progress') {
      if (!allowEdit) throw new Error('MCP server dalam mode read-only. Jalankan dengan --allow-edit untuk update_progress.');
      const res = await (tail = tail.then(() => progress.update(ctx(), args)));
      if (!res.ok) throw new Error(res.error || 'update_progress ditolak (periksa baseCursor).');
      return JSON.stringify(res);
    }
    if (name === 'undo_edit') {
      if (!allowEdit) throw new Error('MCP server dalam mode read-only. Jalankan dengan --allow-edit untuk undo_edit.');
      if (typeof args.undoId !== 'string' || !args.undoId) throw new Error('undoId wajib diisi.');
      const c = ctx();
      const job = tail.then(async () => {
        const idx = undos.findIndex(entry => entry.undoId === args.undoId);
        if (idx < 0) throw new Error('Data rollback tidak ditemukan atau sudah dipakai.');
        const entry = undos[idx];
        progress.record(c, { tool: 'undo_edit', target: entry.filePath.slice(0, 300), status: 'running', requestId: c.requestId });
        try {
          ws.rollback(entry);
          undos.splice(idx, 1); undoBytes -= entry.bytes;
          const cursor = progress.finish(c, c.requestId, { status: 'ok', fileHash: entry.baseHash });
          audit('MCP_UNDO_OK', { filePath: entry.filePath, undoId: entry.undoId });
          return `Berhasil undo_edit: ${entry.filePath}${entry.targetPath ? ` <- ${entry.targetPath}` : ''}\nSHA256: ${entry.baseHash}\nCursor: ${JSON.stringify(cursor)}`;
        } catch (err) {
          try { progress.finish(c, c.requestId, { status: 'uncertain' }); } catch { /* ignore */ }
          throw err;
        }
      });
      tail = job.catch(() => {});
      return job;
    }
    if (MUTATIONS.has(name)) {
      if (typeof args.filePath !== 'string' || !args.filePath) throw new Error('filePath wajib diisi.');
      if (!args.dryRun && !allowEdit) throw new Error('MCP server dalam mode read-only. Jalankan dengan --allow-edit atau gunakan dryRun=true.');
      const plan = ws.edit(name, args);
      const previewDiff = name === 'delete_file'
        ? diff(plan.before, '', args.filePath)
        : name === 'move_file'
          ? `rename from ${args.filePath}\nrename to ${args.targetPath}${plan.destBaseHash !== 'missing' ? `\n${diff(plan.destBefore, plan.after, args.targetPath)}` : ''}`
          : diff(plan.before, plan.after, args.filePath);
      if (args.dryRun) return `[DRY_RUN ${name}]\n${clip(previewDiff)}`;
      const c = ctx();
      const job = tail.then(async () => {
        progress.record(c, { tool: name, target: (name === 'move_file' ? `${args.filePath} -> ${args.targetPath}` : args.filePath).slice(0, 300), status: 'running', requestId: c.requestId });
        try {
          ws.apply(plan);
          let undoLine = '';
          const beforeBytes = Buffer.byteLength(plan.before || '') + Buffer.byteLength(plan.destBefore || '');
          if (beforeBytes <= 1024 * 1024) {
            const undoId = crypto.randomUUID();
            undos.push({ undoId, op: plan.op, filePath: args.filePath, targetPath: args.targetPath || null, target: plan.target, before: plan.before, baseHash: plan.baseHash, newHash: plan.newHash, destBaseHash: plan.destBaseHash, destBefore: plan.destBefore, bytes: beforeBytes });
            undoBytes += beforeBytes;
            while (undos.length > 20 || undoBytes > 2 * 1024 * 1024) undoBytes -= undos.shift().bytes;
            undoLine = `\nUndo ID: ${undoId}`;
          }
          const cursor = progress.finish(c, c.requestId, { status: 'ok', fileHash: plan.newHash });
          audit('MCP_EDIT_OK', { tool: name, filePath: args.filePath });
          return `Berhasil ${name}: ${args.filePath}${name === 'move_file' ? ` -> ${args.targetPath}` : ''}\nSHA256: ${plan.newHash}${undoLine}\nCursor: ${JSON.stringify(cursor)}`;
        } catch (err) {
          try { progress.finish(c, c.requestId, { status: 'uncertain' }); } catch { /* ignore */ }
          throw err;
        }
      });
      tail = job.catch(() => {});
      return job;
    }
    if (name === 'run_command') {
      if (typeof args.command !== 'string' || !args.command) throw new Error('command wajib diisi.');
      const c = ctx();
      const job = tail.then(async () => {
        const mutating = ZT.commandKind({ tool: 'run_command', args }) !== 'read';
        if (mutating) progress.record(c, { tool: 'run_command', target: [args.command, ...(args.args || [])].join(' ').slice(0, 300), status: 'running', requestId: c.requestId });
        try {
          const result = await cli.execute(args.command, args.args || [], { toolchains: validChains, allowGitWrite });
          if (mutating) progress.finish(c, c.requestId, { status: result.code === 0 ? 'ok' : 'error', exitCode: result.code });
          const text = clip(`Exit code: ${result.code}\n${ZT.redactText(result.output || '(tanpa output)')}`);
          if (result.code !== 0) {
            const err = new Error(text);
            err.isToolFailure = true;
            throw err;
          }
          return text;
        } catch (err) {
          if (mutating) try { progress.finish(c, c.requestId, { status: 'uncertain' }); } catch { /* ignore */ }
          throw new Error(ZT.redactText(err.message));
        }
      });
      tail = job.catch(() => {});
      return job;
    }
    throw new Error(`Tool tidak dikenal: ${name}`);
  }

  async function readResource(uri) {
    if (uri === 'ztbridge://workspace/overview') {
      const [branch, dirty] = await Promise.all([cli.branchName(), cli.dirtyFiles()]);
      const topEntries = ws.walk('.', { depth: 1, limit: 25 }).map(entry => entry.relative + (entry.directory ? '/' : ''));
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ workspace: path.basename(ws.root), workspaceId: ws.id, branch, dirtyCount: dirty.length, topEntries }) }] };
    }
    if (uri === 'ztbridge://workspace/progress') {
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(progress.snapshot(undefined, ctx())) }] };
    }
    if (uri === 'ztbridge://skills/catalog') {
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(skills.list({})) }] };
    }
    const skillMatch = /^ztbridge:\/\/skills\/(skill-[a-f0-9]{24})$/.exec(uri);
    if (skillMatch) {
      const res = skills.read({ skillId: skillMatch[1] });
      return { contents: [{ uri, mimeType: 'text/markdown', text: res.output }] };
    }
    return null;
  }

  function getPrompt(name, rawArgs) {
    const args = object(rawArgs) ? rawArgs : {};
    const clean = (val) => ZT.redactText(String(val || '').trim().slice(0, 500));
    if (name === 'handoff') {
      const notes = clean(args.notes);
      return {
        description: MCP_PROMPTS[0].description,
        messages: [{ role: 'user', content: { type: 'text', text: `Lanjutkan pekerjaan di workspace ${path.basename(ws.root)}. Baca resource/tool read_progress dan .ai-handoff.md terlebih dahulu lalu verifikasi status file/Git sebelum mengedit.${notes ? `\nCatatan: ${notes}` : ''}` } }],
      };
    }
    if (name === 'second-opinion') {
      const focus = clean(args.focus);
      return {
        description: MCP_PROMPTS[1].description,
        messages: [{ role: 'user', content: { type: 'text', text: `Berikan Second Opinion & audit kritis untuk workspace ${path.basename(ws.root)}: cari bug, race condition, edge-case, atau celah keamanan berurut prioritas. Jangan ubah file.${focus ? `\nFokus: ${focus}` : ''}` } }],
      };
    }
    if (name === 'review-diff') {
      const target = clean(args.target);
      return {
        description: MCP_PROMPTS[2].description,
        messages: [{ role: 'user', content: { type: 'text', text: `Tinjau perubahan lokal pada workspace ${path.basename(ws.root)}, identifikasi bug paling kritis, ajukan perbaikan aman dengan preview/hash check, lalu verifikasi dengan test terkait.${target ? `\nScope: ${target}` : ''}` } }],
      };
    }
    return null;
  }

  async function handleMessage(msg) {
    if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && msg.id !== undefined) return { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } };
      return null;
    }
    const isNotification = msg.id === undefined;
    try {
      if (msg.method === 'notifications/initialized' || isNotification) return null;
      if (msg.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: 'zero-trust-bridge', version: '2.8.2' },
          },
        };
      }
      if (msg.method === 'ping') return { jsonrpc: '2.0', id: msg.id, result: {} };
      if (msg.method === 'tools/list') return { jsonrpc: '2.0', id: msg.id, result: { tools: MCP_TOOLS } };
      if (msg.method === 'tools/call') {
        const params = object(msg.params) ? msg.params : {};
        if (typeof params.name !== 'string') return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'params.name wajib diisi.' } };
        try {
          const text = await callTool(params.name, params.arguments);
          return { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(text) }] } };
        } catch (err) {
          return { jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: err.message }] } };
        }
      }
      if (msg.method === 'resources/list') {
        const catalog = skills.list({ limit: 30 });
        const skillResources = (catalog.skills || []).map(s => ({
          uri: `ztbridge://skills/${s.id}`,
          name: `Skill: ${s.name}`,
          description: s.description || 'Local SKILL.md bundle',
          mimeType: 'text/markdown',
        }));
        return { jsonrpc: '2.0', id: msg.id, result: { resources: [...MCP_RESOURCES, ...skillResources] } };
      }
      if (msg.method === 'resources/templates/list') return { jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: MCP_RESOURCE_TEMPLATES } };
      if (msg.method === 'resources/read') {
        const uri = msg.params?.uri;
        if (typeof uri !== 'string' || !uri) return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'params.uri wajib diisi.' } };
        const result = await readResource(uri);
        if (!result) return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Resource tidak dikenal: ${uri}` } };
        return { jsonrpc: '2.0', id: msg.id, result };
      }
      if (msg.method === 'prompts/list') return { jsonrpc: '2.0', id: msg.id, result: { prompts: MCP_PROMPTS } };
      if (msg.method === 'prompts/get') {
        const name = msg.params?.name;
        if (typeof name !== 'string' || !name) return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'params.name wajib diisi.' } };
        const result = getPrompt(name, msg.params?.arguments);
        if (!result) return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Prompt tidak dikenal: ${name}` } };
        return { jsonrpc: '2.0', id: msg.id, result };
      }
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    } catch (err) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err.message } };
    }
  }

  return {
    handleMessage,
    preflight: () => cli.preflight(),
    close: async () => { await cli.shutdown(); progress.close(); },
    status: () => ({ workspace: path.basename(ws.root), workspaceId: ws.id, allowEdit, toolchains: validChains, allowGitWrite, dockerMode: Boolean(dockerImage) }),
  };
}

export function createMcpHttpHandler(mcp, { token = null, expectedHost = null } = {}) {
  const tokenBuf = token ? Buffer.from(`Bearer ${token}`) : null;
  const MAX_HTTP_BODY = 2 * 1024 * 1024;
  const sessions = new Set();
  function send(res, code, body, extraHeaders = {}) {
    if (res.destroyed || res.writableEnded) return;
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders };
    if (body === null) { res.writeHead(code, headers); res.end(); return; }
    res.writeHead(code, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }
  return async (req, res) => {
    try {
      const host = String(req.headers.host || '');
      const port = expectedHost?.();
      if ((port && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || req.headers.origin) {
        return send(res, 403, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Host/Origin ditolak.' } });
      }
      if (tokenBuf) {
        const auth = Buffer.from(req.headers.authorization || '');
        if (auth.length !== tokenBuf.length || !crypto.timingSafeEqual(auth, tokenBuf)) {
          return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Token tidak valid.' } });
        }
      }
      if (req.url !== '/mcp' && req.url !== '/') {
        return send(res, 404, { jsonrpc: '2.0', id: null, error: { code: -32601, message: 'Endpoint tidak ditemukan.' } });
      }
      const reqSessionId = req.headers['mcp-session-id'];
      if (req.method === 'DELETE') {
        if (typeof reqSessionId === 'string' && !sessions.delete(reqSessionId)) {
          return send(res, 404, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Sesi MCP tidak ditemukan.' } });
        }
        return send(res, 200, { jsonrpc: '2.0', result: { closed: true } });
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, DELETE');
        return send(res, 405, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Gunakan POST atau DELETE.' } });
      }
      let size = 0, chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_HTTP_BODY) { send(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload melebihi 2 MB.' } }); req.resume(); return; }
        chunks.push(chunk);
      }
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); }
      catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      let extraHeaders = {};
      if (msg?.method === 'initialize') {
        const sid = crypto.randomUUID();
        sessions.add(sid);
        if (sessions.size > 200) sessions.delete(sessions.values().next().value);
        extraHeaders = { 'Mcp-Session-Id': sid };
      } else if (typeof reqSessionId === 'string' && !sessions.has(reqSessionId)) {
        return send(res, 404, { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Sesi MCP tidak valid atau sudah ditutup.' } });
      } else if (typeof reqSessionId === 'string') {
        extraHeaders = { 'Mcp-Session-Id': reqSessionId };
      }
      const reply = await mcp.handleMessage(msg);
      return reply === null ? send(res, 202, null, extraHeaders) : send(res, 200, reply, extraHeaders);
    } catch (err) {
      return send(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message } });
    }
  };
}

export function startMcpHttp({ mcp, port = 0, token = crypto.randomBytes(24).toString('hex') } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--http-port harus 0-65535.');
  let server;
  const handler = createMcpHttpHandler(mcp, { token, expectedHost: () => server?.address()?.port });
  server = http.createServer(handler);
  server.requestTimeout = 30000;
  server.headersTimeout = 5000;
  return {
    token,
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve({ port: server.address().port, url: `http://127.0.0.1:${server.address().port}/mcp`, token }); });
    }),
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const get = (flag, fallback = null) => { const i = process.argv.indexOf(flag); return i < 0 ? fallback : process.argv[i + 1]; };
  let mcp, httpSrv;
  try {
    const root = get('--workspace');
    if (!root) throw new Error('Usage: node server/mcp.mjs --workspace <PATH> [--allow-edit] [--toolchain node,python,go,gradle,rust] [--git-write] [--docker IMAGE] [--command-timeout 30000] [--skills-dir PATH] [--http-port PORT]');
    const workspacePath = root.replace(/^~(?=$|[/\\])/, os.homedir());
    const extraSkills = [];
    for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === '--skills-dir') {
      const dir = process.argv[++i];
      if (!dir || dir.startsWith('--')) throw new Error('--skills-dir memerlukan path direktori.');
      extraSkills.push(path.resolve(dir.replace(/^~(?=$|[/\\])/, os.homedir())));
    }
    const rawChains = get('--toolchain', '');
    mcp = createMcpServer({
      workspacePath,
      allowEdit: process.argv.includes('--allow-edit'),
      toolchains: rawChains ? rawChains.split(',').map(s => s.trim()).filter(Boolean) : [],
      allowGitWrite: process.argv.includes('--git-write'),
      dockerImage: get('--docker'),
      commandTimeout: Number(get('--command-timeout', '30000')),
      skillsRoots: extraSkills.length ? [...defaultSkillRoots(workspacePath), ...extraSkills] : undefined,
      log: line => process.stderr.write(`${line}\n`),
    });
    await mcp.preflight();
    const httpPortRaw = get('--http-port');
    if (httpPortRaw !== null) {
      const parsedPort = Number(httpPortRaw);
      httpSrv = startMcpHttp({ mcp, port: parsedPort });
      const info = await httpSrv.listen();
      process.stderr.write(`MCP HTTP: ${info.url} (Authorization: Bearer ${info.token})\n`);
    }
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    const write = obj => { if (obj) process.stdout.write(`${JSON.stringify(obj)}\n`); };
    rl.on('line', line => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); }
      catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
      mcp.handleMessage(msg).then(write, err => write({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: err.message } }));
    });
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; rl.close(); if (httpSrv) await httpSrv.close(); await mcp.close(); };
    rl.once('close', stop);
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch (err) {
    if (httpSrv) await httpSrv.close().catch(() => {});
    if (mcp) await mcp.close().catch(() => {});
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}
