import '../extension/core/command-policy.js';
import '../extension/core/redaction.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { workspace, hash, diff } from './lib/workspace.mjs';
import { skillLibrary, defaultSkillRoots } from './lib/skills.mjs';
import { workspaceProgress } from './lib/progress.mjs';
import { commands, TOOLCHAINS } from './lib/commands.mjs';
import { clip, runReadTool } from './lib/file-tools.mjs';

const MCP_TOOLS = [
  { name: 'list_files', description: 'List workspace files and folders respecting jail and secret filters.', inputSchema: { type: 'object', properties: { dir: { type: 'string' }, depth: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'read_file', description: 'Read a UTF-8 workspace file page (~100 lines / ~2150 chars) with SHA256.', inputSchema: { type: 'object', required: ['filePath'], properties: { filePath: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, numbered: { type: 'boolean' }, knownHash: { type: 'string' } } } },
  { name: 'read_files', description: 'Read up to 10 workspace files with per-page budget.', inputSchema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'object', required: ['filePath'], properties: { filePath: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, numbered: { type: 'boolean' }, knownHash: { type: 'string' } } } } } } },
  { name: 'file_outline', description: 'Extract compact symbol/heading outline with line numbers.', inputSchema: { type: 'object', required: ['filePath'], properties: { filePath: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'search_text', description: 'Search workspace text with optional extensions filter and paging.', inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, dir: { type: 'string' }, extensions: { type: 'array', items: { type: 'string' } }, caseSensitive: { type: 'boolean' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'list_skills', description: 'List available local SKILL.md metadata.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } } },
  { name: 'read_skill', description: 'Read a local skill file by catalog skillId.', inputSchema: { type: 'object', required: ['skillId'], properties: { skillId: { type: 'string' }, path: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, knownHash: { type: 'string' } } } },
  { name: 'read_progress', description: 'Read shared workspace progress journal.', inputSchema: { type: 'object', properties: { sinceCursor: { type: 'object' } } } },
  { name: 'update_progress', description: 'Record workspace summary/decisions/next steps with CAS baseCursor.', inputSchema: { type: 'object', required: ['baseCursor', 'summary'], properties: { baseCursor: { type: 'object' }, summary: { type: 'string' }, goal: { type: 'string' }, decisions: { type: 'array', items: { type: 'string' } }, next: { type: 'array', items: { type: 'string' } } } } },
  { name: 'patch_file', description: 'Patch an existing file guarded by expectedHash (supports dryRun).', inputSchema: { type: 'object', required: ['filePath', 'expectedHash'], properties: { filePath: { type: 'string' }, expectedHash: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' }, edits: { type: 'array', items: { type: 'object' } }, dryRun: { type: 'boolean' } } } },
  { name: 'write_file', description: 'Create/overwrite a file guarded by expectedHash ("missing" for new file).', inputSchema: { type: 'object', required: ['filePath', 'content', 'expectedHash'], properties: { filePath: { type: 'string' }, content: { type: 'string' }, expectedHash: { type: 'string' }, dryRun: { type: 'boolean' } } } },
  { name: 'move_file', description: 'Move/rename a workspace file guarded by expectedHash.', inputSchema: { type: 'object', required: ['filePath', 'targetPath', 'expectedHash'], properties: { filePath: { type: 'string' }, targetPath: { type: 'string' }, expectedHash: { type: 'string' }, targetExpectedHash: { type: 'string' }, dryRun: { type: 'boolean' } } } },
  { name: 'delete_file', description: 'Delete a workspace file guarded by expectedHash.', inputSchema: { type: 'object', required: ['filePath', 'expectedHash'], properties: { filePath: { type: 'string' }, expectedHash: { type: 'string' }, dryRun: { type: 'boolean' } } } },
  { name: 'run_command', description: 'Run an allowlisted command (git/ls + enabled toolchains) with output redaction.', inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } } } },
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
          const cursor = progress.finish(c, c.requestId, { status: 'ok', fileHash: plan.newHash });
          audit('MCP_EDIT_OK', { tool: name, filePath: args.filePath });
          return `Berhasil ${name}: ${args.filePath}${name === 'move_file' ? ` -> ${args.targetPath}` : ''}\nSHA256: ${plan.newHash}\nCursor: ${JSON.stringify(cursor)}`;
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
            capabilities: { tools: {} },
            serverInfo: { name: 'zero-trust-bridge', version: '2.7.4' },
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

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const get = (flag, fallback = null) => { const i = process.argv.indexOf(flag); return i < 0 ? fallback : process.argv[i + 1]; };
  let mcp;
  try {
    const root = get('--workspace');
    if (!root) throw new Error('Usage: node server/mcp.mjs --workspace <PATH> [--allow-edit] [--toolchain node,python,go,gradle] [--git-write] [--docker IMAGE] [--command-timeout 30000] [--skills-dir PATH]');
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
    const stop = async () => { if (stopping) return; stopping = true; rl.close(); await mcp.close(); };
    rl.once('close', stop);
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch (err) {
    if (mcp) await mcp.close().catch(() => {});
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}
