import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createBridge } from '../server/server.mjs';
import { hash } from '../server/lib/workspace.mjs';
import { run, resolveToolchainPath } from '../server/lib/commands.mjs';

async function fixture(t, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-test-')), root = path.join(temp, 'project');
  fs.mkdirSync(root); fs.mkdirSync(path.join(temp, 'outside'));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'alpha\nbeta\n'); fs.writeFileSync(path.join(root, '.env'), 'DUMMY=1');
  fs.writeFileSync(path.join(temp, 'outside', 'marker.txt'), 'outside dummy');
  fs.symlinkSync(path.join(temp, 'outside'), path.join(root, 'escape'));
  fs.symlinkSync(path.join(temp, 'outside', 'missing'), path.join(root, 'dangling'));
  const bridge = createBridge({ workspacePath: root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: path.join(temp, 'state'), ...options });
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
  const call = (tool, args, requestId = `test_${++id}`) => ({ tool, args, progressCursor: bridge.status().progressCursor, context: { workspaceId: bridge.status().workspaceId,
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

test('Gemini to ChatGPT to Gemini shares durable progress and refuses stale actions before execution', async t => {
  const f = await fixture(t), cursorA = f.bridge.status().progressCursor;
  const saved = f.call('write_file', { filePath: 'from-chatgpt.txt', content: 'new work', expectedHash: 'missing' }); saved.context.provider = 'chatgpt'; saved.context.conversationId = '/c/b';
  const preview = await f.post('/preview', saved);
  const done = await f.post('/execute', { ...saved, approvalId: preview.approvalId }); assert(done.ok); assert(done.progressCursor.revision > cursorA.revision);
  const stale = f.call('run_command', { command: 'npm', args: ['run', 'build'] }); stale.progressCursor = cursorA;
  const blocked = await f.post('/execute', stale); assert(blocked.needsSync); assert.equal(blocked.progress.events[0].author.provider, 'chatgpt');
  const context = f.call('read_progress', {}).context;
  const delta = await f.post('/progress', { context, sinceCursor: cursorA }); assert(delta.foreign); assert.match(JSON.stringify(delta.events), /from-chatgpt.txt/);
  const report = await f.post('/progress/report', { context: saved.context, args: { baseCursor: done.progressCursor, summary: 'Implemented file; next validate.', next: ['Run checks'] } }); assert(report.ok);
  const staleReport = await f.post('/progress/report', { context, args: { baseCursor: cursorA, summary: 'Old plan' } }); assert(staleReport.needsSync);
  assert.equal((await f.post('/progress', { context, sinceCursor: report.progressCursor })).changed, false);
  assert.equal((await f.post('/progress', { context }, { Authorization: 'Bearer bad' })).status, 401);
  const wrong = { ...context, workspaceId: 'other' }; assert.equal((await f.post('/progress', { context: wrong })).ok, false);
});

test('concurrent providers cannot apply two mutations from the same stale workspace cursor', async t => {
  const f = await fixture(t), cursor = f.bridge.status().progressCursor;
  const a = f.call('write_file', { filePath: 'parallel-a.txt', content: 'a', expectedHash: 'missing' });
  const b = f.call('write_file', { filePath: 'parallel-b.txt', content: 'b', expectedHash: 'missing' }); b.context.provider = 'chatgpt';
  a.progressCursor = cursor; b.progressCursor = cursor;
  const pa = await f.post('/preview', a), pb = await f.post('/preview', b);
  const results = await Promise.all([f.post('/execute', { ...a, approvalId: pa.approvalId }), f.post('/execute', { ...b, approvalId: pb.approvalId })]);
  assert.equal(results.filter(result => result.ok).length, 1); assert.equal(results.filter(result => result.needsSync).length, 1);
  assert.equal(['parallel-a.txt', 'parallel-b.txt'].filter(file => fs.existsSync(path.join(f.root, file))).length, 1);
});


test('delivery diagnostics use authenticated context and log only structural metadata', async t => {
  const logs = [], f = await fixture(t, { log: line => logs.push(line) });
  const body = { context: f.call('read_progress', {}).context, diagnostic: { build: '2.7.4', strategy: 'native', outcome: 'mismatch', expectedLength: 100, actualLength: 99,
    mismatch: 10, actualKind: 'nbsp', text: 'PRIVATE_CONTENT', token: 'PRIVATE_TOKEN', html: '<p>PRIVATE_CONTENT</p>' } };
  assert.equal((await f.post('/diagnostics/delivery', body, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await f.post('/diagnostics/delivery', { ...body, context: { ...body.context, workspaceId: 'other' } })).ok, false);
  assert.equal((await f.post('/diagnostics/delivery', body)).ok, true);
  assert.match(logs.join('\n'), /DELIVERY_DIAGNOSTIC/); assert.match(logs.join('\n'), /"strategy":"native"/);
  assert.doesNotMatch(logs.join('\n'), /PRIVATE_CONTENT|PRIVATE_TOKEN|<p>/);
});

test('multi-hunk patch_file applies non-overlapping edits and produces separate unified diff hunks', async t => {
  const f = await fixture(t);
  const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1).padStart(2, '0')}`);
  fs.writeFileSync(path.join(f.root, 'multi.txt'), lines.join('\n'));
  const fileHash = hash(lines.join('\n'));
  const badMix = f.call('patch_file', { filePath: 'multi.txt', oldText: 'line 02', newText: 'x', edits: [{ oldText: 'line 02', newText: 'x' }], expectedHash: fileHash });
  assert.equal((await f.post('/preview', badMix)).ok, false);
  const overlap = f.call('patch_file', { filePath: 'multi.txt', edits: [{ oldText: 'line 02\nline 03', newText: 'a' }, { oldText: 'line 03\nline 04', newText: 'b' }], expectedHash: fileHash });
  assert.equal((await f.post('/preview', overlap)).ok, false);
  const multi = f.call('patch_file', { filePath: 'multi.txt', edits: [{ oldText: 'line 27', newText: 'twenty-seven' }, { oldText: 'line 03', newText: 'three' }], expectedHash: fileHash });
  const preview = await f.post('/preview', multi);
  assert.equal(preview.ok, true, preview.error);
  assert.equal((preview.diff.match(/^@@ /gm) || []).length, 2, 'should emit two separate hunks');
  assert.equal((await f.post('/execute', { ...multi, approvalId: preview.approvalId })).ok, true);
  const updated = fs.readFileSync(path.join(f.root, 'multi.txt'), 'utf8');
  assert.match(updated, /three/); assert.match(updated, /twenty-seven/);
});

test('search_text filters by extensions and caseSensitive; commandTimeout is configurable and exposed', async t => {
  const f = await fixture(t, { commandTimeout: 45000 });
  assert.equal((await f.post('/health')).commandTimeout, 45000);
  fs.writeFileSync(path.join(f.root, 'code.ts'), 'const Needle = 1;\nconst needle = 2;\n');
  fs.writeFileSync(path.join(f.root, 'notes.md'), 'Needle in markdown\n');
  const tsOnly = await f.execute('search_text', { query: 'needle', extensions: ['ts'] });
  assert.match(tsOnly.output, /code\.ts:1:/); assert.doesNotMatch(tsOnly.output, /notes\.md/);
  const exactCase = await f.execute('search_text', { query: 'Needle', extensions: ['.ts'], caseSensitive: true });
  assert.match(exactCase.output, /code\.ts:1:/); assert.doesNotMatch(exactCase.output, /code\.ts:2:/);
  assert.equal((await f.execute('search_text', { query: 'needle', extensions: ['../bad'] })).ok, false);
});

test('read endpoints allow higher headroom than action rate limits', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 130; i++) {
    const res = await f.post('/health');
    assert.equal(res.status, 200, `failed at ${i}`);
  }
});

test('read_files reads multiple files with hashes, knownHash, paging budget and jail enforcement', async t => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'a.txt'), 'alpha\n');
  fs.writeFileSync(path.join(f.root, 'b.txt'), 'beta\n');
  const batch = await f.execute('read_files', { files: [{ filePath: 'a.txt' }, { filePath: 'b.txt', numbered: true }] });
  assert.equal(batch.ok, true);
  assert.match(batch.output, /\[a\.txt:1-2\/2/); assert.match(batch.output, /1: beta/);
  assert.equal(batch.fileHashes['a.txt'], hash('alpha\n'));
  const unchanged = await f.execute('read_files', { files: [{ filePath: 'a.txt', knownHash: batch.fileHashes['a.txt'] }, { filePath: 'b.txt' }] });
  assert.match(unchanged.output, /a\.txt SHA256:.*Tidak berubah/s);
  fs.writeFileSync(path.join(f.root, 'big1.txt'), 'x'.repeat(7000));
  fs.writeFileSync(path.join(f.root, 'big2.txt'), 'y'.repeat(7000));
  const paged = await f.execute('read_files', { files: [{ filePath: 'big1.txt' }, { filePath: 'big2.txt' }] });
  assert.equal(paged.ok, true); assert.equal(paged.nextIndex, 1); assert.match(paged.output, /\[nextIndex=1\]$/);
  assert.equal((await f.execute('read_files', { files: [{ filePath: 'a.txt' }, { filePath: '.env' }] })).ok, false);
});

test('expanded sensitiveName blocks credential artifacts while allowing source files and directories', async t => {
  const f = await fixture(t);
  fs.mkdirSync(path.join(f.root, 'src', 'tokens'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'src', 'tokens', 'token_utils.py'), 'def make_token(): return 1\n');
  fs.writeFileSync(path.join(f.root, 'src', 'tokens', 'tokens.css'), ':root { --token-gap: 4px; }\n');
  for (const blocked of ['.npmrc', '.pypirc', 'oauth_creds.json', 'token.json', 'secret.yaml', 'app.tfstate', 'kubeconfig', 'dev.sqlite']) {
    fs.writeFileSync(path.join(f.root, blocked), 'dummy');
    assert.equal((await f.execute('read_file', { filePath: blocked })).ok, false, `expected ${blocked} blocked`);
  }
  assert.equal((await f.execute('read_file', { filePath: 'src/tokens/token_utils.py' })).ok, true);
  assert.equal((await f.execute('read_file', { filePath: 'src/tokens/tokens.css' })).ok, true);
  const listed = await f.execute('list_files', { dir: 'src/tokens', depth: 2 });
  assert.equal(listed.ok, true);
  assert.match(listed.output, /token_utils\.py/);
  assert.doesNotMatch(listed.output, /\.npmrc|oauth_creds\.json|token\.json|app\.tfstate/);
});

test('run_command redacts secrets before clipping output and errors', async t => {
  const f = await fixture(t);
  await f.post('/config', { toolchains: ['node'] });
  fs.writeFileSync(path.join(f.root, 'leak.mjs'), [
    'console.log("OPENAI=sk-proj-1234567890abcdef");',
    'console.log("Authorization: Bearer superSecretBearer123");',
    'console.log("https://bot:pass987@example.com/hook");',
    'console.log("x".repeat(15000));',
    'console.log("AIzaSyA123456789012345678901234567890123");',
    'process.exit(1);',
  ].join('\n'));
  const res = await f.post('/execute', f.call('run_command', { command: 'node', args: ['leak.mjs'] }));
  assert.equal(res.ok, false);
  assert.doesNotMatch(res.error, /1234567890abcdef|superSecretBearer123|pass987|AIzaSyA/);
  assert.match(res.error, /\[redacted\]/);
});

test('POST /undo reverts edits only when current file hash still matches newHash', async t => {
  const f = await fixture(t);
  const read1 = await f.execute('read_file', { filePath: 'sample.txt' });
  const patchCall = f.call('patch_file', { filePath: 'sample.txt', oldText: 'beta', newText: 'gamma', expectedHash: read1.fileHash });
  const preview = await f.post('/preview', patchCall);
  const applied = await f.post('/execute', { ...patchCall, approvalId: preview.approvalId });
  assert.equal(applied.ok, true); assert.ok(applied.undoId);
  assert.equal(fs.readFileSync(path.join(f.root, 'sample.txt'), 'utf8'), 'alpha\ngamma\n');
  // Tamper externally -> rollback must fail closed.
  fs.writeFileSync(path.join(f.root, 'sample.txt'), 'alpha\nmanual\n');
  const blocked = await f.post('/undo', { undoId: applied.undoId, context: f.call('patch_file', { filePath: 'sample.txt' }).context });
  assert.equal(blocked.ok, false);
  // Restore expected hash -> rollback succeeds and reverts to original text.
  fs.writeFileSync(path.join(f.root, 'sample.txt'), 'alpha\ngamma\n');
  const undone = await f.post('/undo', { undoId: applied.undoId, context: f.call('patch_file', { filePath: 'sample.txt' }).context });
  assert.equal(undone.ok, true);
  assert.equal(fs.readFileSync(path.join(f.root, 'sample.txt'), 'utf8'), 'alpha\nbeta\n');
  // Re-using same undoId must fail.
  const reused = await f.post('/undo', { undoId: applied.undoId, context: f.call('patch_file', { filePath: 'sample.txt' }).context });
  assert.equal(reused.ok, false);
  // Creating new file and undoing deletes the created file.
  const createCall = f.call('write_file', { filePath: 'created.txt', content: 'new\n', expectedHash: 'missing' });
  const createPreview = await f.post('/preview', createCall);
  const created = await f.post('/execute', { ...createCall, approvalId: createPreview.approvalId });
  assert.equal(fs.existsSync(path.join(f.root, 'created.txt')), true);
  const removed = await f.post('/undo', { undoId: created.undoId, context: f.call('write_file', { filePath: 'created.txt' }).context });
  assert.equal(removed.ok, true); assert.equal(removed.deleted, true);
  assert.equal(fs.existsSync(path.join(f.root, 'created.txt')), false);
});

test('POST /handoff-context lists dirty Git files excluding sensitive paths', async t => {
  const f = await fixture(t);
  f.git('init', '-q');
  fs.writeFileSync(path.join(f.root, 'dirty.txt'), 'changed\n');
  fs.writeFileSync(path.join(f.root, '.npmrc'), '//registry.npmjs.org/:_authToken=secret\n');
  const ctx = await f.post('/handoff-context', { context: f.call('read_progress').context });
  assert.equal(ctx.ok, true);
  assert(ctx.dirtyFiles.includes('dirty.txt'));
  assert(!ctx.dirtyFiles.includes('.npmrc'));
});

test('search_text skips .venv and __pycache__ while finding project matches', async t => {
  const f = await fixture(t);
  fs.mkdirSync(path.join(f.root, '.venv', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(f.root, '.venv', 'lib', 'ignored.py'), 'NEEDLE_TOKEN\n');
  fs.writeFileSync(path.join(f.root, 'app.py'), 'def fn(): return "Needle_Token"\n');
  const res = await f.execute('search_text', { query: 'needle_token' });
  assert.equal(res.ok, true);
  assert.match(res.output, /app\.py:1:/);
  assert.doesNotMatch(res.output, /\.venv/);
});

test('edit preview and command allowlist errors give self-healing hints', async t => {
  const f = await fixture(t);
  const missingHash = await f.post('/preview', f.call('write_file', { filePath: 'brand-new.ts', content: 'export {};\n' }));
  assert.equal(missingHash.ok, false);
  assert.match(missingHash.error, /"expectedHash": "missing"/);
  const touchRes = await f.execute('run_command', { command: 'touch', args: ['brand-new.ts'] });
  assert.equal(touchRes.ok, false);
  assert.match(touchRes.error, /write_file.*"expectedHash": "missing"/);
  const npmRes = await f.execute('run_command', { command: 'npm', args: ['test'] });
  assert.equal(npmRes.ok, false);
  assert.match(npmRes.error, /Toolchain "npm" belum diaktifkan/);
  fs.writeFileSync(path.join(f.root, 'crlf.txt'), 'a\r\nb\r\n');
  const r = await f.execute('read_file', { filePath: 'crlf.txt' });
  const crlfPatch = await f.post('/preview', f.call('patch_file', { filePath: 'crlf.txt', oldText: 'a\nc', newText: 'x', expectedHash: r.fileHash }));
  assert.equal(crlfPatch.ok, false);
  assert.match(crlfPatch.error, /CRLF/);
});

test('workspace config persists across restarts with TTL, resets to strict, and ignores symlinked config', async t => {
  const f = await fixture(t);
  const stateDir = path.join(f.temp, 'state');
  const updated = await f.post('/config', { toolchains: ['node', 'python'], allowGitWrite: true });
  assert.equal(updated.ok, true);
  assert.equal(updated.restoredConfig, false);
  const wsId = updated.workspaceId;
  await f.bridge.close();

  const b2 = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: stateDir });
  await b2.listen();
  const s2 = b2.status();
  assert.equal(s2.restoredConfig, true);
  assert.deepEqual(s2.toolchains, ['node', 'python']);
  assert.equal(s2.allowGitWrite, true);
  await b2.close();

  const bEphemeral = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: stateDir, persistConfig: false });
  assert.equal(bEphemeral.status().restoredConfig, false);
  assert.deepEqual(bEphemeral.status().toolchains, []);
  assert.equal(bEphemeral.status().allowGitWrite, false);
  await bEphemeral.close();

  const cfgFile = path.join(stateDir, `${wsId}.config.json`);
  const parsed = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  parsed.expiresAt = Date.now() - 1000;
  fs.writeFileSync(cfgFile, JSON.stringify(parsed));
  const bExpired = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: stateDir });
  assert.equal(bExpired.status().restoredConfig, false);
  assert.deepEqual(bExpired.status().toolchains, []);
  assert.equal(fs.existsSync(cfgFile), false);
  await bExpired.close();

  const b3 = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: stateDir });
  const { port: p3 } = await b3.listen();
  await new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${p3}/config`, { method: 'POST', headers: {
      Origin: `chrome-extension://${'a'.repeat(32)}`, Authorization: `Bearer ${b3.token}`, 'Content-Type': 'application/json',
    } }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject); req.end(JSON.stringify({ toolchains: ['go'], allowGitWrite: false }));
  });
  await b3.close();
  const decoy = path.join(stateDir, 'decoy.json');
  fs.writeFileSync(decoy, fs.readFileSync(cfgFile, 'utf8'));
  fs.unlinkSync(cfgFile);
  fs.symlinkSync(decoy, cfgFile);
  const bSymlink = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: stateDir });
  assert.equal(bSymlink.status().restoredConfig, false);
  assert.deepEqual(bSymlink.status().toolchains, []);
  await bSymlink.close();
});

test('file_outline extracts multi-language symbols and delete_file / move_file enforce preview, manual delete, and rollback', async t => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'mod.js'), 'export class AuthService {\n  async login(user) {\n    if (user) return true;\n    return false;\n  }\n}\nexport function helperFn() {}\nconst arrowFn = (x) => x;\n');
  const outline = await f.execute('file_outline', { filePath: 'mod.js' });
  assert.equal(outline.ok, true);
  assert.match(outline.output, /L1: class AuthService/);
  assert.match(outline.output, /L2: method login/);
  assert.doesNotMatch(outline.output, /method if/);
  assert.match(outline.output, /L7: fn helperFn/);
  assert.match(outline.output, /L8: fn arrowFn/);
  assert.equal((await f.execute('file_outline', { filePath: '.env' })).ok, false);

  // move_file: move mod.js -> lib/mod.js, refuse accidental overwrite, support rollback
  fs.writeFileSync(path.join(f.root, 'existing.js'), 'keep\n');
  const overwriteBlocked = await f.post('/preview', f.call('move_file', { filePath: 'mod.js', targetPath: 'existing.js', expectedHash: outline.fileHash }));
  assert.equal(overwriteBlocked.ok, false);
  const mvCall = f.call('move_file', { filePath: 'mod.js', targetPath: 'lib/mod.js', expectedHash: outline.fileHash });
  const mvPreview = await f.post('/preview', mvCall);
  assert.equal(mvPreview.ok, true);
  assert.match(mvPreview.diff, /rename from mod\.js/);
  const moved = await f.post('/execute', { ...mvCall, approvalId: mvPreview.approvalId });
  assert.equal(moved.ok, true);
  assert.equal(fs.existsSync(path.join(f.root, 'mod.js')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'lib/mod.js')), true);
  const undoneMove = await f.post('/undo', { undoId: moved.undoId, context: f.call('move_file', { filePath: 'mod.js', targetPath: 'lib/mod.js' }).context });
  assert.equal(undoneMove.ok, true);
  assert.equal(fs.existsSync(path.join(f.root, 'mod.js')), true);
  assert.equal(fs.existsSync(path.join(f.root, 'lib/mod.js')), false);

  // delete_file: must refuse isAuto, allow preview+execute, and restore via /undo
  const delCall = f.call('delete_file', { filePath: 'mod.js', expectedHash: outline.fileHash });
  const delPreview = await f.post('/preview', delCall);
  assert.equal(delPreview.ok, true);
  assert.match(delPreview.diff, /-export class AuthService/);
  const autoDenied = await f.post('/execute', { ...delCall, approvalId: delPreview.approvalId, isAuto: true });
  assert.equal(autoDenied.ok, false);
  assert.match(autoDenied.error, /persetujuan manual/);
  const deleted = await f.post('/execute', { ...delCall, approvalId: delPreview.approvalId });
  assert.equal(deleted.ok, true);
  assert.equal(fs.existsSync(path.join(f.root, 'mod.js')), false);
  const restored = await f.post('/undo', { undoId: deleted.undoId, context: f.call('delete_file', { filePath: 'mod.js' }).context });
  assert.equal(restored.ok, true);
  assert.equal(restored.restored, true);
  assert.equal(fs.existsSync(path.join(f.root, 'mod.js')), true);
});

test('POST /command-output streams redacted live output during active run_command and clears on finish', async t => {
  const f = await fixture(t);
  await f.post('/config', { toolchains: ['node'] });
  fs.writeFileSync(path.join(f.root, 'slow.mjs'), 'console.log("STEP1 Bearer secretToken123"); setTimeout(() => { console.log("DONE"); }, 350);\n');
  const reqCall = f.call('run_command', { command: 'node', args: ['slow.mjs'] }, 'stream-1');
  const execPromise = f.post('/execute', reqCall);
  let seen = null;
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setTimeout(resolve, 60));
    const tailRes = await f.post('/command-output', { context: reqCall.context });
    if (tailRes.running && tailRes.output.includes('STEP1')) { seen = tailRes; break; }
  }
  assert.ok(seen, 'expected live stream output while running');
  assert.doesNotMatch(seen.output, /secretToken123/);
  assert.match(seen.output, /\[redacted\]/);
  const finished = await execPromise;
  assert.equal(finished.ok, true);
  const afterRes = await f.post('/command-output', { context: reqCall.context });
  assert.equal(afterRes.running, false);
  assert.equal(afterRes.output, '');
});

test('resolveToolchainPath discovers version-manager bins, /bootstrap summarizes git/files, commandTimeout persists, and search_text supports safe regex + excludeDirs', async t => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-path-'));
  t.after(() => fs.rmSync(fakeHome, { recursive: true, force: true }));
  const nvmV20 = path.join(fakeHome, '.nvm', 'versions', 'node', 'v20.11.0', 'bin');
  const nvmV22 = path.join(fakeHome, '.nvm', 'versions', 'node', 'v22.2.0', 'bin');
  const localBin = path.join(fakeHome, '.local', 'bin');
  fs.mkdirSync(nvmV20, { recursive: true });
  fs.mkdirSync(nvmV22, { recursive: true });
  fs.mkdirSync(localBin, { recursive: true });
  const resolvedPath = resolveToolchainPath('/usr/bin:/bin', fakeHome);
  const parts = resolvedPath.split(path.delimiter);
  assert.equal(parts[0], '/usr/bin');
  assert(parts.includes(localBin) && parts.includes(nvmV22), 'missing ~/.local/bin or newest nvm bin');
  assert(!parts.includes(nvmV20), 'findNvmBin should pick only the newest nvm version');

  const f = await fixture(t);
  fs.mkdirSync(path.join(f.root, 'src'));
  fs.mkdirSync(path.join(f.root, 'dist'));
  fs.writeFileSync(path.join(f.root, 'src', 'code.js'), 'export const myAlphaToken = 123;\n');
  fs.writeFileSync(path.join(f.root, 'dist', 'bundle.js'), 'export const myAlphaToken = 999;\n');

  const regexSearch = await f.post('/execute', f.call('search_text', { query: 'myAlpha\\w+\\s*=\\s*123', regex: true, excludeDirs: ['dist'] }));
  assert.equal(regexSearch.ok, true);
  assert.match(regexSearch.output, /src\/code\.js:1:/);
  assert.doesNotMatch(regexSearch.output, /dist\/bundle\.js/);

  const redos = await f.post('/execute', f.call('search_text', { query: '(a+)+b', regex: true }));
  assert.equal(redos.ok, false);
  assert.match(redos.error, /tidak diizinkan/);

  const boot = await f.post('/bootstrap');
  assert.equal(boot.ok, true);
  assert.equal(boot.workspace, 'project');
  assert(Array.isArray(boot.topEntries) && boot.topEntries.includes('src/'));

  const badTimeout = await f.post('/config', { commandTimeout: 50 });
  assert.equal(badTimeout.status, 400);

  const cfgDir = path.join(f.temp, 'cfg-state');
  const b1 = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: cfgDir });
  try {
    const { port: p1 } = await b1.listen();
    const res1 = await new Promise((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${p1}/config`, { method: 'POST', agent: false, headers: {
        Origin: `chrome-extension://${'a'.repeat(32)}`, Authorization: `Bearer ${b1.token}`, 'Content-Type': 'application/json',
      } }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); });
      req.on('error', reject); req.end(JSON.stringify({ commandTimeout: 90000 }));
    });
    assert.equal(res1.commandTimeout, 90000);
  } finally {
    await b1.close();
  }

  const restarted = createBridge({ workspacePath: f.root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {}, progressDirectory: cfgDir });
  try {
    const { port: p2 } = await restarted.listen();
    assert.equal(restarted.status().commandTimeout, 90000);
    const reset = await new Promise((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${p2}/config`, { method: 'POST', agent: false, headers: {
        Origin: `chrome-extension://${'a'.repeat(32)}`, Authorization: `Bearer ${restarted.token}`, 'Content-Type': 'application/json',
      } }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); });
      req.on('error', reject); req.end(JSON.stringify({ profile: 'strict', allowGitWrite: false, commandTimeout: null }));
    });
    assert.equal(reset.commandTimeout, 30000);
  } finally {
    await restarted.close();
  }
});

test('POST /config accepts rust toolchain, blocks bun eval and uv --with, and /handoff-context includes diffStat', async t => {
  const f = await fixture(t);
  f.git('init'); f.git('config', 'user.email', 't@example.com'); f.git('config', 'user.name', 'Test');
  f.git('add', 'sample.txt'); f.git('commit', '-m', 'init');
  fs.writeFileSync(path.join(f.root, 'sample.txt'), 'alpha\nbeta\ngamma\n');

  const hctx = await f.post('/handoff-context', { context: f.call('read_progress', {}).context });
  assert.equal(hctx.ok, true);
  assert(hctx.dirtyFiles.includes('sample.txt'));
  assert.match(hctx.diffStat, /sample\.txt\s*\|\s*1 \+/);

  const cfg = await f.post('/config', { toolchains: ['node', 'python', 'rust'] });
  assert.equal(cfg.ok, true);
  assert(cfg.allowedCommands.includes('pnpm') && cfg.allowedCommands.includes('bun') && cfg.allowedCommands.includes('uv') && cfg.allowedCommands.includes('ruff') && cfg.allowedCommands.includes('cargo'));

  const bunEval = await f.execute('run_command', { command: 'bun', args: ['-e', 'console.log(1)'] });
  assert.equal(bunEval.ok, false);
  assert.match(bunEval.error, /Inline eval Bun ditolak/);

  const uvWith = await f.execute('run_command', { command: 'uv', args: ['run', '--with', 'evilpkg', 'pytest'] });
  assert.equal(uvWith.ok, false);
  assert.match(uvWith.error, /Paket eksternal pada uv/);

  fs.writeFileSync(path.join(f.root, 'deploy.sh'), '#!/usr/bin/env bash\nbuild_app() {\n  echo hi\n}\nfunction clean_up {\n  echo clean\n}\n');
  fs.writeFileSync(path.join(f.root, 'schema.sql'), '-- comment\nCREATE TABLE IF NOT EXISTS users (\n  id INT\n);\nCREATE OR REPLACE FUNCTION get_user() RETURNS INT AS $$\n');
  fs.writeFileSync(path.join(f.root, 'Cargo.toml'), '[package]\nname = "demo"\n[dependencies]\nserde = "1"\n');
  fs.writeFileSync(path.join(f.root, 'config.yaml'), '# top\nservice:\n  port: 80\nlogging:\n  level: info\n');
  fs.writeFileSync(path.join(f.root, 'pkg.json'), '{\n  "name": "demo",\n  "scripts": {\n    "test": "node"\n  }\n}\n');
  const shOut = await f.execute('file_outline', { filePath: 'deploy.sh' });
  assert(shOut.output.includes('L2: fn build_app') && shOut.output.includes('L5: fn clean_up'), shOut.output);
  const sqlOut = await f.execute('file_outline', { filePath: 'schema.sql' });
  assert(sqlOut.output.includes('L2: table users') && sqlOut.output.includes('L5: function get_user'), sqlOut.output);
  const tomlOut = await f.execute('file_outline', { filePath: 'Cargo.toml' });
  assert(tomlOut.output.includes('L1: section package') && tomlOut.output.includes('L3: section dependencies'), tomlOut.output);
  const yamlOut = await f.execute('file_outline', { filePath: 'config.yaml' });
  assert(yamlOut.output.includes('L2: key service') && yamlOut.output.includes('L4: key logging') && !yamlOut.output.includes('port'), yamlOut.output);
  const jsonOut = await f.execute('file_outline', { filePath: 'pkg.json' });
  assert(jsonOut.output.includes('L2: key name') && jsonOut.output.includes('L3: key scripts') && !jsonOut.output.includes('L4: key test'), jsonOut.output);

  if (process.platform !== 'win32') {
    const cfgOut = spawnSync('bash', ['./zt-bridge.sh', 'mcp-config', f.root], { cwd: process.cwd(), encoding: 'utf8' });
    assert.equal(cfgOut.status, 0, cfgOut.stderr);
    const parsed = JSON.parse(cfgOut.stdout);
    assert(parsed.mcpServers['zero-trust-bridge'].args.includes('--workspace'));
  }
});

test('list_files sorts entries deterministically and ignores modern framework/python cache dirs', async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'z_last.txt'), 'last\n');
  fs.writeFileSync(path.join(f.root, 'a_first.txt'), 'first\n');
  fs.mkdirSync(path.join(f.root, '.svelte-kit'), { recursive: true });
  fs.writeFileSync(path.join(f.root, '.svelte-kit', 'generated.js'), 'export {};\n');

  const out = await f.execute('list_files', {});
  assert.equal(out.ok, true, out.output);
  const lines = out.output.split('\n').filter(Boolean);
  assert(lines.includes('a_first.txt') && lines.includes('z_last.txt'), out.output);
  assert(lines.indexOf('a_first.txt') < lines.indexOf('z_last.txt'), out.output);
  assert(!lines.some((line) => line.includes('.svelte-kit')), out.output);
});








