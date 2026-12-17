import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import crypto from 'node:crypto';

function core() {
  const ctx = vm.createContext({ console, URL, crypto: crypto.webcrypto, TextEncoder, setTimeout, clearTimeout });
  for (const file of ['providers/registry.js', 'core/protocol.js', 'core/connection.js', 'core/queue.js', 'core/command-policy.js', 'core/automation.js', 'core/redaction.js', 'core/error-hints.js', 'core/history.js']) {
    vm.runInContext(fs.readFileSync(new URL(`../extension/${file}`, import.meta.url), 'utf8'), ctx);
  }
  return ctx.ZT;
}
test('protocol ignores invalid calls and preserves v1 JSON envelope with strict IDs', () => {
  const z = core();
  const valid = { __agent_bridge__: 'v1', id: 'call_1', tool: 'read_file', args: { filePath: 'README.md' } };
  assert.equal(z.parseCall(JSON.stringify(valid)).tool, 'read_file');
  for (const candidate of [{ ...valid, id: 'bad"id' }, { ...valid, id: undefined }, { ...valid, tool: 'shell' }, { ...valid, args: [] }, { ...valid, args: null }]) assert.equal(z.parseCall(JSON.stringify(candidate)), null);
  assert.equal(z.parseCall('{"__agent_bridge__":'), null);
});
test('queue deduplicates by ID, reports altered payloads and invalidates items on navigation', async () => {
  const z = core(), q = new z.Queue(), call = { id: 'one', tool: 'list_files', args: {} };
  const item = (await q.add(call, { workspaceId: 'a', conversationId: '/c/a' }, true)).item;
  assert.equal((await q.add(call, {})).duplicate, true);
  assert.equal((await q.add({ ...call, args: { dir: 'other' } }, {})).conflict, true);
  q.finish(item); assert.equal((await q.add(call, {})).duplicate, true);
  q.reset(); assert.equal(q.current(item), false); assert.ok((await q.add(call, {})).item);
});
test('auto policy clamps budget and rejects unspecified commands', () => {
  const z = core(), p = z.normalizePolicy({ autoRead: true, autoEdit: true, autoSend: true, maxSteps: 300 });
  assert.equal(p.autoInsert, true); assert.equal(p.maxSteps, 30);
  assert.equal(z.autoEligible('read_file', p), true); assert.equal(z.autoEligible('run_command', p), false);
  const auto = new z.Automation(); auto.steps = 30; assert.equal(auto.permitted(p), false); assert.equal(auto.paused, true);
  auto.reset(); assert.equal(auto.permitted(p), true);
});
test('provider identity is exact origin and handoff is portable', () => {
  const z = core();
  assert.equal(z.providerFor('https://chatgpt.com/c/test').id, 'chatgpt');
  assert.equal(z.providerFor('https://claude.ai/chat/test').id, 'claude');
  assert.equal(z.providerFor('https://chatgpt.com.evil.test'), null);
  const handoff = z.handoff({ provider: 'Gemini', workspace: 'demo', notes: 'Tujuan: fix tests', logs: [], turns: [{ role: 'USER', text: 'continue' }] });
  assert.match(handoff, /Gemini → workspace demo/); assert.match(handoff, /Tujuan: fix tests/); assert.match(handoff, /\.ai-handoff\.md/);
});

test('delivery receipts accept legacy and compact headers, exclude quoted examples', () => {
  const z = core();
  assert.equal(z.resultReceipt('[TOOL_RESULT id="write-1" tool="write_file" status="OK"]\n```text\ndone\n```').id, 'write-1');
  assert.equal(z.resultReceipt('[TOOL_RESULT id="read_1" status="OK" nextOffset="50"]\nbody').id, 'read_1');
  assert.equal(z.resultReceipt('Please use this example:\n[TOOL_RESULT id="one" status="OK"]'), null);
  assert.equal(z.resultReceipt('[TOOL_RESULT id="bad id" status="OK"]'), null);
});
test('compact payload preserves code and handoff excludes repeated tool content', () => {
  const z = core(), body = 'const x = 1;\n```md\n## title\n```';
  assert.equal(z.formatResult({ id: 'r' }, { ok: true, output: body }).split('\n').slice(1).join('\n'), body);
  const handoff = z.handoff({ provider: 'Gemini', workspace: 'demo', notes: 'N'.repeat(4000),
    logs: [{ call: { tool: 'write_file', args: { filePath: 'a', content: 'SECRET_DUPLICATED_CONTENT' } }, status: 'SENT' }],
    turns: [{ role: 'USER', text: '[TOOL_RESULT id="r" status="OK"]\nSECRET_DUPLICATED_CONTENT' },
      { role: 'USER', text: 'Continue the requested task ' + 'x'.repeat(10000) }] });
  assert.ok(handoff.length <= 6200); assert.doesNotMatch(handoff, /SECRET_DUPLICATED_CONTENT/);
  assert.match(handoff, /write_file: a/); assert.match(handoff, /dipotong/);
});
test('automation records a reason and explicit resume clears it', () => {
  const a = new (core().Automation)();
  a.pause('Draft belum kosong.', 'delivery'); assert.equal(a.paused, true); assert.equal(a.pauseKind, 'delivery');
  a.resume(); assert.equal(a.reason, ''); assert.equal(a.paused, false);
});

test('work modes match their descriptions and default to an unlimited manual workflow', () => {
  const z = core(), policy = z.defaultPolicy();
  assert.equal(z.policyMode(policy), 'manual'); assert.equal(policy.autoInsert, true); assert.equal(policy.maxSteps, 0);
  assert.equal(z.modePolicy('read').autoEdit, false); assert.equal(z.modePolicy('edit').autoSend, true);
  assert.equal(z.policyMode(z.normalizePolicy({ autoRead: true })), 'custom');
  assert.equal(z.policyLabel(z.offPolicy()), 'Otomatisasi mati');
  const a = new z.Automation(); a.steps = 500; assert.equal(a.permitted(z.modePolicy('edit')), true);
  assert.equal(z.normalizePolicy({ maxSteps: 5 }).maxSteps, 5, 'existing explicit limits are preserved');
});
test('repeated edit failures survive intervening reads and pause after three failures', () => {
  const z = core(), a = new z.Automation(), call = { tool: 'patch_file', args: { filePath: 'README.md' } };
  assert.equal(a.record(call, { ok: false }), '');
  a.record({ tool: 'read_file', args: call.args }, { ok: true });
  assert.equal(a.record(call, { ok: false }), '');
  assert.match(a.record(call, { ok: false }), /gagal 3 kali/);
  a.record(call, { ok: true }); assert.equal(a.record(call, { ok: false }), '');
  a.reset(); assert.equal(a.failures.size, 0);
});

test('pairing text accepts only a local port/token and never arbitrary URLs or hosts', () => {
  const z = core(), token = 'a'.repeat(64);
  assert.equal(z.parseConnection(` ztbridge:v1:43110:${token}\n`).port, 43110);
  assert.equal(z.parseConnection(`ztbridge:v1:43110:${token}`).token, token);
  for (const value of [`ztbridge:v1:1023:${token}`, `ztbridge:v1:65536:${token}`, `ztbridge:v1:43110:bad`,
    `https://example.com/ztbridge:v1:43110:${token}`, `ztbridge:v1:43110:${token}:extra`]) assert.equal(z.parseConnection(value), null);
});

test('routine commands require an explicit policy and selected toolchain across ecosystems', () => {
  const z = core(), policy = z.modePolicy('edit'), state = { toolchains: ['node', 'python', 'go', 'gradle'] };
  const call = (command, args) => ({ tool: 'run_command', args: { command, args } });
  for (const [command, args] of [['npm', ['run', 'build']], ['npm', ['test', '--', '--runInBand']], ['npm', ['test', '--', 'tests/core.test.mjs']], ['npx', ['--no-install', 'tsc', '--noEmit']], ['npx', ['--no-install', 'eslint', 'src/app.js']], ['pytest', ['-q', 'tests']], ['go', ['test', './...']], ['./gradlew', ['build', '--no-daemon']]]) {
    const c = call(command, args);
    assert.equal(z.autoEligible(c, policy, state), true, command);
    assert.equal(z.autoEligible(c, { ...policy, autoTasks: false }, state), false);
    assert.equal(z.autoEligible(c, policy, { toolchains: [] }), false);
  }
  for (const [command, args] of [['npm', ['install']], ['npm', ['run', 'build', '--', '--eval=payload']], ['npm', ['test', '--', '../outside.js']], ['npm', ['run', 'deploy']], ['npx', ['vite']], ['npx', ['--no-install', 'evil-pkg']], ['npx', ['--no-install', 'tsc', '--eval=1']], ['node', ['build.js']], ['python3', ['script.py']], ['go', ['generate', './...']], ['go', ['test', '-exec=runner', './...']], ['pytest', ['-p', 'plugin']], ['./gradlew', ['build', '--init-script=script.gradle']], ['./gradlew', ['clean', 'build']], ['git', ['add', 'file']], ['git', ['commit', '-m', 'message']], ['git', ['rm', 'file']]]) assert.equal(z.autoEligible(call(command, args), policy, state), false, command + args);
  assert.equal(z.autoEligible(call('git', ['status', '--short']), z.modePolicy('read'), state), true);
  assert.equal(z.normalizePolicy({ autoRead: true, autoEdit: true }).autoTasks, false, 'old policies must not gain command execution');
  const a = new z.Automation();
  assert.equal(a.record(call('npm', ['run', 'build']), { ok: false }), '');
  assert.equal(a.record(call('pytest', ['-q']), { ok: false }), '');
  assert.equal(a.record(call('npm', ['run', 'build']), { ok: false }), '');
  assert.match(a.record(call('npm', ['run', 'build']), { ok: false }), /gagal 3 kali/);
});

test('automatic Git add and commit require both routine mode and local Git permission; rm stays manual', () => {
  const z = core(), p = z.modePolicy('edit'), call = args => ({ tool: 'run_command', args: { command: 'git', args } });
  for (const args of [['add', 'src/main.js'], ['add', '--', 'README.md'], ['commit', '-m', 'local change']]) {
    assert.equal(z.autoEligible(call(args), p, { allowGitWrite: true }), true);
    assert.equal(z.autoEligible(call(args), p, { allowGitWrite: false }), false);
    assert.equal(z.autoEligible(call(args), z.modePolicy('read'), { allowGitWrite: true }), false);
  }
  for (const args of [['add', '.'], ['add', '-A'], ['commit', '-am', 'x'], ['commit', '--amend', '-m', 'x'], ['rm', 'file'], ['push']]) assert.equal(z.autoEligible(call(args), p, { allowGitWrite: true }), false);
});

 test('malformed request diagnostics identify raw newlines without repairing or echoing source', () => {
  const z = core();
  const raw = '{"__agent_bridge__":"v1","id":"bad","tool":"write_file","args":{"content":"secret\ntext"}}';
  assert.equal(z.parseCall(raw), null);
  assert.match(z.callFormatError(raw), /baris 1, kolom/);
  assert(!z.callFormatError(raw).includes('secret'));
  const fixed = raw.replace('secret\ntext', 'secret\\ntext');
  assert.equal(z.parseCall(fixed).args.content, 'secret\ntext');
  assert.match(z.callFormatError('{"__agent_bridge__":"v1",'), /belum lengkap/);
  assert.match(z.callFormatError('{"__agent_bridge__":"v1"}'), /Struktur/);
  assert.equal(z.callFormatError('ordinary prose'), null);
 });

test('skills prompt is compact, excludes blocked skills, preserves manual-only metadata and uses read permissions', () => {
  const z = core(), skills = Array.from({ length: 50 }, (_, i) => ({ id: `skill-${i.toString(16).padStart(24, '0')}`, name: `skill-${i}`, description: 'A'.repeat(320), manualOnly: i === 0 }));
  skills.unshift({ id: 'skill-' + 'f'.repeat(24), name: 'impeccable', description: 'blocked' });
  const prompt = z.promptWithSkills({ ok: true, skills, total: 51 });
  assert(prompt.length - z.prompt.length < 1900); assert(!prompt.includes('"name":"impeccable"'));
  assert(prompt.includes('"manualOnly":true')); assert.match(prompt, /list_skills query/);
  const handoff = z.handoff({ prompt, provider: 'Claude', workspace: 'test', notes: 'N'.repeat(4000), logs: [], turns: [] });
  assert(handoff.length <= 6200); assert(handoff.includes('=== HANDOFF ==='));
  for (const tool of ['list_skills', 'read_skill']) {
    const call = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 'skill-call', tool, args: {} }));
    assert(call); assert(z.autoEligible(call, z.modePolicy('read'))); assert(!z.autoEligible(call, z.modePolicy('manual')));
  }
  assert.equal(z.promptWithSkills({ ok: false }), z.prompt);
});

test('shared progress summaries distinguish facts and reports, include cursor and fit Handoff budgets', () => {
  const z = core();
  const snapshot = { cursor: { epoch: 'epoch', revision: 10 }, checkpoint: { summary: 'Completed migration', goal: 'Feature', author: { provider: 'chatgpt' }, decisions: ['Keep API'], next: ['Test'] }, events: [{ author: { provider: 'chatgpt' }, status: 'ok', tool: 'write_file', target: 'new.ts', fileHash: 'a'.repeat(64) }] };
  assert.match(z.progressText(snapshot), /laporan/); assert.match(z.progressText(snapshot), /new.ts/); assert.match(z.progressText(snapshot), /revisi 10/);
  assert(z.handoff({ provider: 'Gemini', workspace: 'demo', progress: snapshot, notes: 'n'.repeat(4000), logs: [], turns: [] }).length <= 6200);
  const call = { __agent_bridge__: 'v1', id: 'progress', tool: 'update_progress', args: {} }; assert(z.parseCall(JSON.stringify(call)));
  assert(z.autoEligible(call, z.modePolicy('edit'))); assert(!z.autoEligible(call, z.modePolicy('read')));
});

test('workspace sync receipts are anchored and distinct from tool results', () => {
  const z = core();
  const text = '[WORKSPACE_SYNC id="bridge-sync-epoch-2" revision="2"]\ncontext';
  assert.equal(z.syncReceipt(text).revision, '2'); assert.equal(z.resultReceipt(text), null);
  assert.equal(z.syncReceipt('Quoted example: ' + text), null);
});


test('delivery receipt matching tolerates rendered line wrapping but rejects unrelated messages', () => {
  const z = core(), expected = '[TOOL_RESULT id="receipt-1" tool="read_file" status="OK"]\nfull output';
  for (const actual of ['[TOOL_RESULT id="receipt-1" tool="read_file" status="OK"]full output', '[TOOL_RESULT\nid="receipt-1"\ntool="read_file" status="OK"] rendered body']) assert(z.matchesDelivery(actual, expected));
  for (const actual of ['Example: ' + expected, '[TOOL_RESULT id="receipt-2" status="OK"]body', '[TOOL_RESULT id="receipt-1" status="ERROR"]body', '[TOOL_RESULT id="receipt-1" tool="write_file" status="OK"]body', '[TOOL_RESULT id="receipt-1" status="OK" extra="x"]body']) assert(!z.matchesDelivery(actual, expected));
  assert(z.matchesDelivery('[BRIDGE_ERROR id="bridge-format-a" type="invalid_request"]flattened', '[BRIDGE_ERROR id="bridge-format-a" type="invalid_request"]\noriginal'));
  assert(z.matchesDelivery('[WORKSPACE_SYNC id="sync-1" revision="3"]flattened', '[WORKSPACE_SYNC id="sync-1" revision="3"]\noriginal'));
  assert(!z.matchesDelivery('[WORKSPACE_SYNC id="sync-1" revision="2"]body', '[WORKSPACE_SYNC id="sync-1" revision="3"]\nbody'));
});


test('delivery diagnostic whitelist never retains file text, HTML, paths or arbitrary fields', () => {
  const z = core(), data = z.cleanDeliveryDiagnostic({ build: '2.7.4', strategy: 'native', outcome: 'mismatch', expectedLength: 12, actualLength: 9,
    mismatch: 3, expectedKind: 'newline', actualKind: 'text', renderedMatch: false, text: 'private-value', html: '<p>private-value</p>', token: 'private-token', filePath: '/private/file', huge: 5000000 });
  assert.equal(data.strategy, 'native'); assert.equal(data.mismatch, 3); assert.equal(data.expectedKind, 'newline');
  assert.doesNotMatch(JSON.stringify(data), /private|html|filePath|token|huge/);
});

test('protocol documents and parses multi-hunk patch_file, read_files and filtered search_text', () => {
  const z = core();
  assert.match(z.prompt, /extensions\?,caseSensitive\?/);
  assert.match(z.prompt, /edits\?/);
  assert.match(z.prompt, /read_files:/);
  const patch = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 'p1', tool: 'patch_file', args: { filePath: 'a.js', edits: [{ oldText: 'a', newText: 'b' }], expectedHash: 'h' } }));
  const search = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 's1', tool: 'search_text', args: { query: 'foo', extensions: ['js'], caseSensitive: true } }));
  const batch = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 'r1', tool: 'read_files', args: { files: [{ filePath: 'a.js' }, { filePath: 'b.js' }] } }));
  assert.equal(patch.args.edits.length, 1);
  assert.equal(search.args.caseSensitive, true);
  assert.equal(z.autoEligible(batch, z.modePolicy('read')), true);
  assert.equal(z.autoEligible(batch, z.modePolicy('manual')), false);
  assert.equal(z.target(batch), 'a.js, b.js');
});

test('redactText, errorHint, and handoff modes obey budget and safety invariants', () => {
  const z = core();
  const masked = z.redactText('Authorization: Bearer secretToken1234\nhttps://u:p@host/x\ntoken=ghp_1234567890abcdef');
  assert.doesNotMatch(masked, /secretToken1234|:p@|ghp_1234567890abcdef/);
  assert.equal(z.redactText(masked), masked);
  assert.match(z.errorHint('EADDRINUSE: Port 43110'), /--port/);
  assert.match(z.errorHint('ZT-DRAFT mismatch'), /draft/i);
  assert.match(z.errorHint('File belum ada di disk; isi "expectedHash": "missing" untuk write_file'), /"missing"/);
  assert.match(z.errorHint('Perintah "touch" tidak tersedia di bridge.'), /write_file/);
  assert.match(z.errorHint('Toolchain "npm" belum diaktifkan pada workspace.'), /Akses perintah/);
  const out = z.handoff({ provider: 'gemini', workspace: 'ws', mode: 'second_opinion', handsOffFiles: ['a.js', 'b.js'], notes: 'sk-1234567890abcdefghij', turns: [] });
  assert.match(out, /=== HANDOFF ===/);
  assert.match(out, /Mode: Second Opinion/);
  assert.match(out, /Hands-off.*a\.js, b\.js/);
  assert.doesNotMatch(out, /1234567890abcdefghij/);
  assert(out.length <= 6200);
});

test('attachment draft preserves receipt matching, nextOffset, cursor and stays well below 2500 chars', () => {
  const z = core();
  assert.equal(z.INLINE_RESULT_LIMIT, 2500);
  const call = { id: 'read_big', tool: 'read_file', args: { filePath: 'src/big.ts' } };
  const result = { ok: true, output: 'line\n'.repeat(1200), page: { nextOffset: 20 }, progressCursor: { epoch: 'e1', revision: 4 } };
  const full = z.formatResult(call, result);
  assert(full.length > 2500);
  const fileName = z.resultFileName(call);
  assert.equal(fileName, 'read_file_read_big.txt');
  const draft = z.formatAttachmentDraft(call, result, full, fileName);
  assert(draft.length <= 900 && draft.includes(fileName));
  assert(draft.includes('[Workspace cursor:{"epoch":"e1","revision":4}]'));
  assert.equal(z.resultReceipt(draft).id, 'read_big');
  assert(z.matchesDelivery(draft, full));
});

test('formatInlineClipped enforces 2500-char inline budget with line continuation hints and multi-receipt matching verifies batches', () => {
  const z = core();
  const call = { id: 'read_lines', tool: 'read_file', args: { filePath: 'src/app.ts' } };
  const numberedBody = ['[src/app.ts:10-200/300 SHA256:' + 'a'.repeat(64) + ']', ...Array.from({ length: 120 }, (_, i) => `const line${i + 10} = "payload";`)].join('\n');
  const full = z.formatResult(call, { ok: true, output: numberedBody, progressCursor: { epoch: 'e1', revision: 7 } });
  assert(full.length > z.INLINE_RESULT_LIMIT);
  const clipped = z.formatInlineClipped(call, { ok: true }, full);
  assert(clipped.length <= z.INLINE_RESULT_LIMIT, `clipped length ${clipped.length} exceeded ${z.INLINE_RESULT_LIMIT}`);
  assert(clipped.includes('OUTPUT DIPOTONG inline') && clipped.includes('startLine='));
  assert(clipped.includes('[Workspace cursor:{"epoch":"e1","revision":7}]'));
  assert.equal(z.resultReceipt(clipped).id, 'read_lines');

  const combined = '[TOOL_RESULT id="b1" status="OK"]\nfirst\n\n[TOOL_RESULT id="b2" status="OK"]\nsecond';
  assert.equal(z.resultReceipts(combined).length, 2);
  assert(z.matchesDelivery(combined.replace(/\n/g, ''), combined));
  assert(!z.matchesDelivery('[TOOL_RESULT id="b1" status="OK"]\nfirst', combined));
});

test('file_outline obeys autoRead, move_file obeys autoEdit, and delete_file remains manual', () => {
  const z = core(), readPolicy = z.modePolicy('read'), editPolicy = z.modePolicy('edit');
  const outline = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 'o1', tool: 'file_outline', args: { filePath: 'src/a.js' } }));
  const move = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 'm1', tool: 'move_file', args: { filePath: 'a.js', targetPath: 'b.js', expectedHash: 'abc' } }));
  const del = z.parseCall(JSON.stringify({ __agent_bridge__: 'v1', id: 'd1', tool: 'delete_file', args: { filePath: 'b.js', expectedHash: 'abc' } }));
  assert(outline && move && del);
  assert.equal(z.autoEligible(outline, readPolicy), true);
  assert.equal(z.autoEligible(move, readPolicy), false);
  assert.equal(z.autoEligible(move, editPolicy), true);
  assert.equal(z.autoEligible(del, editPolicy), false);
  assert.equal(z.target(move), 'a.js → b.js');
});

test('promptWithSkills formats compact bootstrap summary and errorHint covers move, delete, and native host', () => {
  const z = core();
  const prompt = z.promptWithSkills(null, { ok: true, workspace: 'demo-app', branch: 'mcpkit', dirtyCount: 3, topEntries: ['README.md', 'server/', 'extension/'] });
  assert.match(prompt, /Konteks workspace: demo-app \| branch: mcpkit \| dirty: 3 \| top: README\.md, server\/, extension\//);
  assert.match(prompt, /regex\?,excludeDirs\?/);
  assert.match(z.errorHint('File tujuan berubah; baca ulang targetPath.'), /targetExpectedHash/);
  assert.match(z.errorHint('delete_file memerlukan persetujuan manual.'), /Hapus file/);
  assert.match(z.errorHint('Native host belum terpasang.'), /installer native host/i);
});

test('expanded toolchain policies classify pnpm/yarn/bun/uv/ruff/cargo tasks vs installs and handoff redacts diffStat', () => {
  const z = core();
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'pnpm', args: ['run', 'test'] } }), 'task');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'yarn', args: ['build'] } }), 'task');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'bun', args: ['test', 'src/a.test.ts'] } }), 'task');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'bun', args: ['add', 'lodash'] } }), 'manual');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'uv', args: ['run', 'pytest', '-q'] } }), 'task');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'uv', args: ['pip', 'install', 'x'] } }), 'manual');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'ruff', args: ['check', 'src'] } }), 'task');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'cargo', args: ['clippy', '--all-targets'] } }), 'task');
  assert.equal(z.commandKind({ tool: 'run_command', args: { command: 'cargo', args: ['install', 'ripgrep'] } }), 'manual');
  assert.equal(z.commandChain('cargo'), 'rust');
  assert.equal(z.commandChain('pnpm'), 'node');
  assert.equal(z.commandChain('uv'), 'python');

  const h = z.handoff({ provider: 'gemini', workspace: 'ws', diffStat: 'src/a.js | 5 ++---\nBearer superSecret1234', turns: [] });
  assert.match(h, /Diff stat lokal:/);
  assert.match(h, /src\/a\.js \| 5 \+\+---/);
  assert.doesNotMatch(h, /superSecret1234/);
  assert(h.length <= 6200);
});

test('extractBareCalls extracts valid v1 bridge JSON outside code blocks and ignores invalid prose', () => {
  const z = core();
  const prose = 'Saya cek dulu ya:\n{"__agent_bridge__":"v1","id":"verify-assets-4","tool":"list_files","args":{"depth":2}}\nSelesai. Juga {"__agent_bridge__":"v1","id":"broken"';
  const calls = z.extractBareCalls(prose);
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(z.parseCall(calls[0])), { id: 'verify-assets-4', tool: 'list_files', args: { depth: 2 } });
  assert.equal(z.extractBareCalls('Teks biasa menyebut "__agent_bridge__" tanpa JSON.').length, 0);
});


