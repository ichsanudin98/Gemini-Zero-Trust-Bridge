import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMcpServer, startMcpHttp } from '../server/mcp.mjs';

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

test('MCP exposes annotations, supports undo_edit and regex search, and serves authenticated loopback HTTP', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-mcp-http-'));
  const root = path.join(temp, 'project'), stateDir = path.join(temp, 'state');
  fs.mkdirSync(path.join(root, 'skipme'), { recursive: true });
  fs.writeFileSync(path.join(root, 'main.js'), 'const ver = 1;\n');
  fs.writeFileSync(path.join(root, 'skipme', 'ignored.js'), 'const ver = 1;\n');
  const mcp = createMcpServer({ workspacePath: root, progressDirectory: stateDir, allowEdit: true });
  const httpSrv = startMcpHttp({ mcp, port: 0 });
  const info = await httpSrv.listen();
  t.after(async () => {
    await httpSrv.close().catch(() => {});
    await mcp.close().catch(() => {});
    fs.rmSync(temp, { recursive: true, force: true });
  });

  const post = (body, headers = {}, method = 'POST') => new Promise((resolve, reject) => {
    const req = http.request(info.url, { method, headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json', ...headers } }, res => {
      let data = ''; res.on('data', c => data += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    if (body !== null) req.end(JSON.stringify(body)); else req.end();
  });

  const unauth = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer wrong' });
  assert.equal(unauth.status, 401);
  const badOrigin = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.test' });
  assert.equal(badOrigin.status, 403);

  const init = await post({ jsonrpc: '2.0', id: 10, method: 'initialize', params: {} });
  const sid = init.headers['mcp-session-id'];
  assert.ok(sid && init.body.result.capabilities.resources && init.body.result.capabilities.prompts);

  const resList = await post({ jsonrpc: '2.0', id: 11, method: 'resources/list' }, { 'Mcp-Session-Id': sid });
  assert(resList.body.result.resources.some(r => r.uri === 'ztbridge://workspace/overview'));
  const resRead = await post({ jsonrpc: '2.0', id: 12, method: 'resources/read', params: { uri: 'ztbridge://workspace/overview' } }, { 'Mcp-Session-Id': sid });
  assert.equal(JSON.parse(resRead.body.result.contents[0].text).workspace, 'project');

  const promptList = await post({ jsonrpc: '2.0', id: 13, method: 'prompts/list' }, { 'Mcp-Session-Id': sid });
  assert(promptList.body.result.prompts.some(p => p.name === 'second-opinion'));
  const promptGet = await post({ jsonrpc: '2.0', id: 14, method: 'prompts/get', params: { name: 'second-opinion', arguments: { focus: 'auth.js Bearer secretToken123' } } }, { 'Mcp-Session-Id': sid });
  assert.doesNotMatch(promptGet.body.result.messages[0].content.text, /secretToken123/);

  const delSession = await post(null, { 'Mcp-Session-Id': sid }, 'DELETE');
  assert.equal(delSession.status, 200);
  const afterClose = await post({ jsonrpc: '2.0', id: 15, method: 'ping' }, { 'Mcp-Session-Id': sid });
  assert.equal(afterClose.status, 404);

  const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.status, 200);
  const readTool = list.body.result.tools.find(tool => tool.name === 'read_file');
  const delTool = list.body.result.tools.find(tool => tool.name === 'delete_file');
  assert.equal(readTool.annotations?.readOnlyHint, true);
  assert.equal(delTool.annotations?.destructiveHint, true);

  const regexRes = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_text', arguments: { query: 'ver\\s*=\\s*1', regex: true, excludeDirs: ['skipme'] } } });
  assert.match(regexRes.body.result.content[0].text, /main\.js:1:/);
  assert.doesNotMatch(regexRes.body.result.content[0].text, /skipme\/ignored\.js/);

  const readRes = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: 'main.js' } } });
  const h = /SHA256:([a-f0-9]{64})/.exec(readRes.body.result.content[0].text)[1];
  const edited = await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'patch_file', arguments: { filePath: 'main.js', oldText: 'ver = 1', newText: 'ver = 2', expectedHash: h } } });
  const undoId = /Undo ID: ([^\s]+)/.exec(edited.body.result.content[0].text)?.[1];
  assert.ok(undoId, 'missing Undo ID in MCP edit output');
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /ver = 2/);

  const undone = await post({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'undo_edit', arguments: { undoId } } });
  assert.equal(undone.body.result.isError, undefined);
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /ver = 1/);
});
