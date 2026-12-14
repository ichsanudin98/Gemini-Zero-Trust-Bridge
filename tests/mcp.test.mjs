import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMcpServer } from '../server/mcp.mjs';

test('MCP server supports initialize, tools/list, read/outline, dryRun, and read-only guard', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-mcp-'));
  const root = path.join(temp, 'project'), stateDir = path.join(temp, 'state');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'app.js'), 'export function greet(name) {\n  return `hi ${name}`;\n}\n');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=123\n');
  let ro, rw;
  t.after(async () => {
    await ro?.close().catch(() => {});
    await rw?.close().catch(() => {});
    fs.rmSync(temp, { recursive: true, force: true });
  });

  ro = createMcpServer({ workspacePath: root, progressDirectory: stateDir });

  const init = await ro.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'zero-trust-bridge');

  const list = await ro.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert(list.result.tools.some(tool => tool.name === 'file_outline'));
  assert(list.result.tools.some(tool => tool.name === 'delete_file'));
  assert(list.result.tools.some(tool => tool.name === 'move_file'));

  const outline = await ro.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'file_outline', arguments: { filePath: 'app.js' } } });
  assert.equal(outline.result.isError, undefined);
  assert.match(outline.result.content[0].text, /L1: fn greet/);

  const envDenied = await ro.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: '.env' } } });
  assert.equal(envDenied.result.isError, true);

  const readRes = await ro.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: 'app.js' } } });
  const hash = /SHA256:([a-f0-9]{64})/.exec(readRes.result.content[0].text)[1];

  const dry = await ro.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'patch_file', arguments: { filePath: 'app.js', oldText: 'hi', newText: 'hello', expectedHash: hash, dryRun: true } } });
  assert.equal(dry.result.isError, undefined);
  assert.match(dry.result.content[0].text, /\[DRY_RUN patch_file\]/);
  assert.match(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), /hi/);

  const roBlocked = await ro.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'patch_file', arguments: { filePath: 'app.js', oldText: 'hi', newText: 'hello', expectedHash: hash } } });
  assert.equal(roBlocked.result.isError, true);
  assert.match(roBlocked.result.content[0].text, /read-only/);
  await ro.close();

  rw = createMcpServer({ workspacePath: root, progressDirectory: stateDir, allowEdit: true, toolchains: ['node'] });
  const applied = await rw.handleMessage({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'patch_file', arguments: { filePath: 'app.js', oldText: 'hi', newText: 'hello', expectedHash: hash } } });
  assert.equal(applied.result.isError, undefined);
  assert.match(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), /hello/);

  fs.writeFileSync(path.join(root, 'leak.mjs'), 'console.log("Authorization: Bearer topSecret123");\n');
  const cmd = await rw.handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'run_command', arguments: { command: 'node', args: ['leak.mjs'] } } });
  assert.equal(cmd.result.isError, undefined);
  assert.doesNotMatch(cmd.result.content[0].text, /topSecret123/);
  assert.match(cmd.result.content[0].text, /\[redacted\]/);
});

test('MCP stdio entrypoint responds to NDJSON requests and closes cleanly on EOF', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-mcp-stdio-'));
  const root = path.join(temp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'hello.txt'), 'world\n');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const script = fileURLToPath(new URL('../server/mcp.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, '--workspace', root], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: 'hello.txt' } } })}\n`);
  child.stdin.end();
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(code, 0);
  const responses = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(responses.length, 2);
  assert.equal(responses[0].id, 1);
  assert.match(responses[1].result.content[0].text, /world/);
});
