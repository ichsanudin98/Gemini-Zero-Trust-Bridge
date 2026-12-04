import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import crypto from 'node:crypto';

function core() {
  const ctx = vm.createContext({ console, URL, crypto: crypto.webcrypto, TextEncoder, setTimeout, clearTimeout });
  for (const file of ['providers/registry.js', 'core/protocol.js', 'core/queue.js', 'core/automation.js', 'core/history.js']) {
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
test('auto policy clamps budget and never automatically executes CLI', () => {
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
