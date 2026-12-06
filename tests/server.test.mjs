import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createBridge } from '../server/server.mjs';
import { hash } from '../server/lib/workspace.mjs';
import { run } from '../server/lib/commands.mjs';

async function fixture(t, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-test-')), root = path.join(temp, 'project');
  fs.mkdirSync(root); fs.mkdirSync(path.join(temp, 'outside'));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'alpha\nbeta\n'); fs.writeFileSync(path.join(root, '.env'), 'DUMMY=1');
  fs.writeFileSync(path.join(temp, 'outside', 'marker.txt'), 'outside dummy');
  fs.symlinkSync(path.join(temp, 'outside'), path.join(root, 'escape'));
  fs.symlinkSync(path.join(temp, 'outside', 'missing'), path.join(root, 'dangling'));
  const bridge = createBridge({ workspacePath: root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, ...options });
  const { port } = await bridge.listen();
  t.after(async () => { bridge.server.closeAllConnections(); await new Promise(resolve => bridge.server.close(resolve)); fs.rmSync(temp, { recursive: true, force: true }); });
  let id = 0;
  async function post(route, body = {}, headers = {}) {
    return new Promise((resolve, reject) => {
      const request = http.request(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: {
      Origin: `chrome-extension://${'a'.repeat(32)}`, Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json', ...headers,
      } }, response => {
        let data = ''; response.on('data', chunk => data += chunk); response.on('end', () => resolve({ status: response.statusCode, ...JSON.parse(data) }));
      });
      request.on('error', reject); request.end(JSON.stringify(body));
    });
  }
  const call = (tool, args, requestId = `test_${++id}`) => ({ tool, args, context: { workspaceId: bridge.status().workspaceId,
    serverId: bridge.status().serverId, provider: 'gemini', conversationId: '/app/test', requestId } });
  const execute = (tool, args) => post('/execute', call(tool, args));
  const git = (...args) => { const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  return { root, temp, bridge, post, call, execute, git };
}

test('HTTP authenticates and validates malformed bodies/config without crashing', async t => {
  const f = await fixture(t);
  assert.equal((await f.post('/health')).protocolVersion, 2);
  assert.equal((await f.post('/health', {}, { Origin: 'https://chatgpt.com' })).status, 403);
  assert.equal((await f.post('/health', {}, { Host: 'evil.test' })).status, 403);
  assert.equal((await f.post('/health', {}, { Authorization: 'Bearer bad' })).status, 401);
  assert.equal((await f.post('/config', null)).status, 400);
  assert.equal((await f.post('/config', { profile: 'web', allowGitWrite: 'yes' })).status, 400);
  assert.equal((await f.post('/health')).profile, 'strict', 'config must be atomic');
  assert.equal((await f.post('/execute', { tool: 'read_file', args: null })).ok, false);
  const stale = f.call('list_files', {}); stale.context.serverId = 'stale';
  assert.equal((await f.post('/execute', stale)).ok, false);
});

test('file tools jail paths, symlinks, hardlinks, secrets and return a file version', async t => {
  const f = await fixture(t);
  for (const filePath of ['../outside/marker.txt', 'escape/marker.txt', '.env', 'dangling']) {
    assert.equal((await f.execute('read_file', { filePath })).ok, false, filePath);
  }
  fs.linkSync(path.join(f.temp, 'outside', 'marker.txt'), path.join(f.root, 'hardlink'));
  assert.equal((await f.execute('read_file', { filePath: 'hardlink' })).ok, false);
  const read = await f.execute('read_file', { filePath: 'sample.txt', startLine: 2, endLine: 2 });
  assert.equal(read.fileHash, hash('alpha\nbeta\n')); assert.match(read.output, /\]\nbeta\n\[next startLine=3\]$/);
  assert.match((await f.execute('read_file', { filePath: 'sample.txt', startLine: 2, endLine: 2, numbered: true })).output, /2: beta/);
  const search = await f.execute('search_text', { query: 'DUMMY' }); assert.doesNotMatch(search.output, /\.env/);
  const listing = await f.execute('list_files', { depth: 4 }); assert.doesNotMatch(listing.output, /escape|dangling|hardlink.*outside|\.env/);
});

test('edit requires matching preview and rejects stale read/preview hash', async t => {
  const f = await fixture(t);
  const body = f.call('patch_file', { filePath: 'sample.txt', oldText: 'beta', newText: '$& gamma', expectedHash: hash('alpha\nbeta\n') });
  assert.equal((await f.post('/preview', { ...body, args: { ...body.args, expectedHash: 'stale' } })).ok, false);
  const preview = await f.post('/preview', body); assert.equal(preview.ok, true); assert.match(preview.diff, /-beta\n\+\$& gamma/);
  const applied = await f.post('/execute', { ...body, approvalId: preview.approvalId }); assert.equal(applied.ok, true);
  assert.equal(fs.readFileSync(path.join(f.root, 'sample.txt'), 'utf8'), 'alpha\n$& gamma\n');
  const another = f.call('write_file', { filePath: 'sample.txt', content: 'replace', expectedHash: hash('alpha\n$& gamma\n') });
  const p2 = await f.post('/preview', another); fs.writeFileSync(path.join(f.root, 'sample.txt'), 'external change');
  assert.equal((await f.post('/execute', { ...another, approvalId: p2.approvalId })).ok, false);
  assert.equal(fs.readFileSync(path.join(f.root, 'sample.txt'), 'utf8'), 'external change');
  const missing = f.call('write_file', { filePath: 'new/deep.txt', content: 'new', expectedHash: 'missing' });
  const p3 = await f.post('/preview', missing); assert.equal((await f.post('/execute', { ...missing, approvalId: p3.approvalId })).ok, true);
  const dangling = f.call('write_file', { filePath: 'dangling', content: 'unsafe' }); assert.equal((await f.post('/preview', dangling)).ok, false);
});

test('request deduplication shares in-flight result and rejects changed payload', async t => {
  const f = await fixture(t);
  const body = f.call('write_file', { filePath: 'once.txt', content: 'once', expectedHash: 'missing' }, 'same_id');
  const preview = await f.post('/preview', body);
  const results = await Promise.all([f.post('/execute', { ...body, approvalId: preview.approvalId }), f.post('/execute', { ...body, approvalId: preview.approvalId })]);
  assert.equal(results[0].ok, true); assert.deepEqual(results[0], results[1]);
  assert.equal((await f.post('/execute', { ...body, args: { ...body.args, content: 'twice' } })).ok, false);
  assert.equal(fs.readFileSync(path.join(f.root, 'once.txt'), 'utf8'), 'once');
});

test('strict CLI cannot escape or stage a sensitive file through directory/glob/pathspec', async t => {
  const f = await fixture(t); f.git('init', '-q');
  assert.equal((await f.execute('run_command', { command: 'ls', args: [path.join(f.temp, 'outside')] })).ok, false);
  assert.equal((await f.execute('run_command', { command: 'ls', args: ['escape'] })).ok, false);
  assert.equal((await f.execute('run_command', { command: 'rm', args: ['sample.txt'] })).ok, false);
  assert.equal((await f.execute('run_command', { command: 'git', args: ['push'] })).ok, false);
  assert.equal((await f.execute('run_command', { command: 'git', args: ['add', 'sample.txt'] })).ok, false);
  await f.post('/config', { allowGitWrite: true });
  for (const args of [['add', '.'], ['add', '-A'], ['add', '*.txt'], ['add', ':glob:**'], ['add', '.env'], ['add', 'escape/marker.txt'], ['branch', '-D', 'main'], ['diff', '--output=../stolen'], ['show', 'HEAD:.env']]) {
    assert.equal((await f.execute('run_command', { command: 'git', args })).ok, false, args.join(' '));
  }
  assert.equal((await f.execute('run_command', { command: 'git', args: ['add', '--', 'sample.txt'] })).ok, true);
  assert.equal(f.git('diff', '--cached', '--name-only').trim(), 'sample.txt');
  f.git('add', '.env');
  assert.equal((await f.execute('run_command', { command: 'git', args: ['commit', '-m', 'must reject'] })).ok, false, 'reject pre-staged secret');
  const result = await f.execute('run_command', { command: 'git', args: ['diff', '--cached'] });
  assert.equal(result.ok, true); assert.doesNotMatch(result.output, /DUMMY=1/);
  f.git('rm', '--cached', '.env'); f.git('config', 'user.name', 'Bridge Test'); f.git('config', 'user.email', 'bridge@example.invalid');
  assert.equal((await f.execute('run_command', { command: 'git', args: ['commit', '-m', 'safe explicit files'] })).ok, true);
  assert.equal(f.git('log', '-1', '--format=%s').trim(), 'safe explicit files');
  f.git('config', 'filter.danger.clean', 'echo must-not-execute');
  assert.equal((await f.execute('run_command', { command: 'git', args: ['status'] })).ok, false, 'custom executable filters must be refused');
});

test('async commands leave health responsive, have exit status and do not inherit secrets', async t => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'slow.mjs'), 'await new Promise(r=>setTimeout(r,700)); console.log(process.env.ZT_TEST_SECRET || "no-secret");');
  fs.writeFileSync(path.join(f.root, 'fail.mjs'), 'process.exit(7);');
  process.env.ZT_TEST_SECRET = 'dummy-must-not-leak'; t.after(() => delete process.env.ZT_TEST_SECRET);
  await f.post('/config', { profile: 'web' });
  const execution = f.execute('run_command', { command: 'node', args: ['slow.mjs'] });
  await new Promise(r => setTimeout(r, 100));
  const start = Date.now(); assert.equal((await f.post('/health')).ok, true); assert.ok(Date.now() - start < 400);
  const result = await execution; assert.match(result.output, /no-secret/); assert.doesNotMatch(result.output, /dummy-must/);
  assert.equal((await f.execute('run_command', { command: 'node', args: ['fail.mjs'] })).exitCode, 7);
  assert.equal((await f.execute('run_command', { command: 'node', args: ['-e', '1'] })).ok, false);
  await assert.rejects(run(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: f.root, timeout: 50 }), /timeout/);
});

test('listing and search paginate complete rows without dropping matches', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 7; i++) fs.writeFileSync(path.join(f.root, `page-${i}.txt`), 'needle\nneedle\n');
  const all = [];
  let offset = 0;
  do {
    const page = await f.execute('search_text', { query: 'needle', limit: 3, offset });
    assert.equal(page.ok, true); all.push(...page.output.split('\n').filter(line => line.includes(': needle')));
    offset = page.page.nextOffset;
  } while (offset !== null);
  assert.equal(all.length, 14); assert.equal(new Set(all).size, 14);
  const listing = await f.execute('list_files', { limit: 2 });
  assert.equal(listing.page.nextOffset, 2);
  assert.notEqual((await f.execute('list_files', { limit: 2, offset: 2 })).output, listing.output);
});

test('toolchain capabilities combine, revoke, validate atomically and preserve legacy profiles', async t => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'tool.mjs'), 'console.log("node works")');
  fs.writeFileSync(path.join(f.root, 'tool.py'), 'print("python works")');
  let result = await f.post('/config', { toolchains: ['node', 'python'] });
  assert.equal(result.ok, true); assert.deepEqual(result.toolchains, ['node', 'python']);
  assert.ok(result.allowedCommands.includes('node') && result.allowedCommands.includes('python3'));
  assert.match((await f.execute('run_command', { command: 'node', args: ['tool.mjs'] })).output, /node works/);
  assert.match((await f.execute('run_command', { command: 'python3', args: ['tool.py'] })).output, /python works/);
  for (const toolchains of [['shell'], 'node', ['node', null]]) {
    assert.equal((await f.post('/config', { toolchains, allowGitWrite: true })).status, 400);
    assert.equal((await f.post('/health')).allowGitWrite, false, 'invalid config must be atomic');
  }
  await f.post('/config', { toolchains: [] });
  assert.equal((await f.execute('run_command', { command: 'node', args: ['tool.mjs'] })).ok, false);
  result = await f.post('/config', { profile: 'web' }); assert.deepEqual(result.toolchains, ['node']);
  assert.equal((await f.post('/config', { profile: 'web', toolchains: ['python'] })).status, 400);
});

test('conditional reads revalidate file bytes, preserve changed content, and keep path protections', async t => {
  const f = await fixture(t), filePath = 'sample.txt';
  const first = await f.execute('read_file', { filePath });
  const same = await f.execute('read_file', { filePath, knownHash: first.fileHash });
  assert.equal(same.unchanged, true); assert.equal(same.fileHash, first.fileHash);
  assert.doesNotMatch(same.output, /alpha/); assert.match(same.output, /tanpa knownHash/);
  fs.writeFileSync(path.join(f.root, filePath), 'changed\n```js\nconst x = 1;\n```');
  const changed = await f.execute('read_file', { filePath, knownHash: first.fileHash });
  assert.notEqual(changed.fileHash, first.fileHash); assert.notEqual(changed.unchanged, true);
  assert.match(changed.output, /changed\n```js\nconst x = 1;\n```/);
  const explicit = await f.execute('read_file', { filePath, startLine: 3, endLine: 3 });
  assert.match(explicit.output, /const x = 1;/);
  for (const target of ['.env', '../outside/marker.txt', 'escape/marker.txt']) assert.equal((await f.execute('read_file', { filePath: target, knownHash: first.fileHash })).ok, false);
  assert.equal((await f.execute('read_file', { filePath, knownHash: 'bad' })).ok, false);
});

test('server refuses automatic Git rm and arbitrary runners independently of the UI', async t => {
  const f = await fixture(t);
  for (const [command, args] of [['git', ['rm', 'sample.txt']], ['npm', ['install']], ['python3', ['sample.txt']], ['go', ['generate', './...']], ['./gradlew', ['clean']]]) {
    const res = await f.post('/execute', { ...f.call('run_command', { command, args }), isAuto: true });
    assert.equal(res.ok, false); assert.match(res.error, /persetujuan/);
  }
  const status = await f.post('/execute', { ...f.call('run_command', { command: 'ls', args: [] }), isAuto: true });
  assert.equal(status.ok, true);
  const chain = await f.post('/execute', { ...f.call('run_command', { command: 'npm', args: ['run', 'build'] }), isAuto: true });
  assert.equal(chain.ok, false); assert.match(chain.error, /toolchain/);
});

test('approved routine npm build executes automatically while installation stays manual', async t => {
  if (spawnSync('npm', ['--version']).status !== 0) return t.skip('npm not installed');
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({ scripts: { build: `node -e "process.stdout.write('routine-build-ok')"` } }));
  await f.post('/config', { toolchains: ['node'] });
  const built = await f.post('/execute', { ...f.call('run_command', { command: 'npm', args: ['run', 'build'] }), isAuto: true });
  assert.equal(built.ok, true, built.error); assert.match(built.output, /routine-build-ok/);
  const denied = await f.post('/execute', { ...f.call('run_command', { command: 'npm', args: ['install'] }), isAuto: true });
  assert.equal(denied.ok, false); assert.match(denied.error, /persetujuan manual/);
});

test('result lookup never executes an unknown request and returns the stored result without replay', async t => {
  const f = await fixture(t), call = f.call('write_file', { filePath: 'lookup.txt', content: 'one', expectedHash: 'missing' });
  const missing = await f.post('/result', call); assert.equal(missing.notFound, true);
  assert.equal(fs.existsSync(path.join(f.root, 'lookup.txt')), false);
  const preview = await f.post('/preview', call);
  const executed = await f.post('/execute', { ...call, approvalId: preview.approvalId }); assert.equal(executed.ok, true);
  fs.writeFileSync(path.join(f.root, 'lookup.txt'), 'external edit');
  const stored = await f.post('/result', call); assert.equal(stored.found, true); assert.equal(stored.result.output, executed.output);
  assert.equal(fs.readFileSync(path.join(f.root, 'lookup.txt'), 'utf8'), 'external edit');
  assert.equal((await f.post('/result', { ...call, args: { ...call.args, content: 'other' } })).ok, false);
});

test('automatic local Git add/commit honor Git Write, explicit files, secret checks and request dedup', async t => {
  const f = await fixture(t); f.git('init', '-q'); f.git('config', 'user.name', 'Fixture'); f.git('config', 'user.email', 'fixture@example.test');
  const add = f.call('run_command', { command: 'git', args: ['add', 'sample.txt'] });
  assert.equal((await f.post('/execute', { ...add, isAuto: true })).ok, false);
  await f.post('/config', { allowGitWrite: true });
  const added = await f.post('/execute', { ...f.call('run_command', { command: 'git', args: ['add', '--', 'sample.txt'] }), isAuto: true });
  assert.equal(added.ok, true, added.error);
  for (const args of [['add', '.'], ['add', '-A'], ['add', '.env'], ['rm', 'sample.txt'], ['push']]) assert.equal((await f.post('/execute', { ...f.call('run_command', { command: 'git', args }), isAuto: true })).ok, false);
  const commit = { ...f.call('run_command', { command: 'git', args: ['commit', '-m', 'automatic local fixture'] }), isAuto: true };
  assert.equal((await f.post('/execute', commit)).ok, true);
  const before = f.git('rev-parse', 'HEAD'); assert.equal((await f.post('/execute', commit)).ok, true); assert.equal(f.git('rev-parse', 'HEAD'), before);
  f.git('add', '-f', '.env');
  assert.equal((await f.post('/execute', { ...f.call('run_command', { command: 'git', args: ['commit', '-m', 'must refuse secrets'] }), isAuto: true })).ok, false);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
});

test('skills HTTP discovery and reading work across providers with auth, no general external file access', async t => {
  const f = await fixture(t, { skillsRoots: [] });
  assert.equal((await f.post('/skills')).total, 0);
  assert.equal((await f.post('/skills', {}, { Authorization: 'Bearer bad' })).status, 401);
  const skill = path.join(f.root, '.agents/skills/review'); fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: review\ndescription: Review code carefully.\n---\nReview instructions.');
  const g = await fixture(t, { skillsRoots: [path.join(f.root, '.agents/skills')] });
  const catalog = await g.post('/skills'); assert.equal(catalog.skills.length, 1); assert.equal((await g.post('/health')).skills, true);
  for (const provider of ['gemini', 'chatgpt', 'claude']) {
    const listed = await g.post('/execute', { ...g.call('list_skills', {}), isAuto: true }); assert.equal(listed.ok, true);
    const body = g.call('read_skill', { skillId: catalog.skills[0].id }); body.context.provider = provider;
    const read = await g.post('/execute', { ...body, isAuto: true }); assert.equal(read.ok, true); assert.match(read.output, /Review instructions/);
  }
  assert.equal((await g.execute('read_file', { filePath: path.join(skill, 'SKILL.md') })).ok, false);
  assert.equal((await g.execute('read_skill', { skillId: catalog.skills[0].id, path: '../../../sample.txt' })).ok, false);
});
