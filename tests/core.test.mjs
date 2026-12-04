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
  assert.match(handoff, /Gemini \/ ChatGPT \/ Claude/); assert.match(handoff, /Tujuan: fix tests/); assert.match(handoff, /\.ai-handoff\.md/);
});
