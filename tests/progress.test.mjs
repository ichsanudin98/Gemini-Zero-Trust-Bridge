import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workspaceProgress } from '../server/lib/progress.mjs';
const a = { provider: 'gemini', conversationId: '/app/a' }, b = { provider: 'chatgpt', conversationId: '/c/b' };
function fixture(t) { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-progress-')); let journal = workspaceProgress('workspace', { directory }); t.after(() => { journal.close(); fs.rmSync(directory, { recursive: true, force: true }); }); return { directory, get journal() { return journal; }, reopen() { journal.close(); journal = workspaceProgress('workspace', { directory }); return journal; } }; }
test('workspace journal separates recorded facts from reported plans and survives restart', t => {
  const f = fixture(t), first = f.journal.cursor();
  f.journal.record(a, { requestId: 'edit-a', tool: 'write_file', target: 'a.js', status: 'running' });
  const written = f.journal.finish(a, 'edit-a', { status: 'ok', fileHash: 'a'.repeat(64) });
  assert.equal(f.journal.snapshot(first, b).foreign, true); assert.equal(f.journal.snapshot(first, a).foreign, false);
  const saved = f.journal.update(b, { baseCursor: written, summary: 'Changed a.js; next run tests.', goal: 'Implement feature', decisions: ['Use existing module'], next: ['Run tests'] });
  assert.equal(saved.ok, true);
  const snap = f.journal.snapshot(written, a); assert.equal(snap.foreign, true); assert.equal(snap.checkpoint.reported, true);
  const cursor = f.journal.cursor(); f.reopen(); assert.deepEqual(f.journal.cursor(), cursor);
  assert.equal(f.journal.snapshot(first, a).events[0].status, 'ok'); assert.equal(f.journal.snapshot(first, a).checkpoint.goal, 'Implement feature');
});
test('CAS protects a newer provider checkpoint; reports keep structured decisions', t => {
  const f = fixture(t), old = f.journal.cursor();
  assert.equal(f.journal.update(a, { baseCursor: old, summary: 'A plan', decisions: ['Keep API'] }).ok, true);
  assert.equal(f.journal.update(b, { baseCursor: old, summary: 'Stale plan' }).needsSync, true);
  const update = f.journal.update(b, { baseCursor: f.journal.cursor(), summary: 'B completed validation' }); assert(update.ok);
  assert.deepEqual(f.journal.snapshot(old, a).checkpoint.decisions, ['Keep API']);
  assert.throws(() => f.journal.update(a, { baseCursor: f.journal.cursor(), summary: 'x'.repeat(1801) }));
});
test('single live workspace owner and uncertain interrupted operations fail safely', t => {
  const f = fixture(t);
  assert.throws(() => workspaceProgress('workspace', { directory: f.directory }), /server bridge aktif/);
  f.journal.record(a, { requestId: 'interrupted', tool: 'run_command', target: 'npm run build', status: 'running' });
  f.reopen(); assert.equal(f.journal.snapshot(null, b).events[0].status, 'uncertain');
});
test('bounded journal marks gaps and returns only recent delta facts', t => {
  const f = fixture(t), old = f.journal.cursor();
  for (let i = 0; i < 70; i++) f.journal.record(a, { requestId: `r${i}`, tool: 'write_file', target: `${i}.txt`, status: 'ok' });
  const snap = f.journal.snapshot(old, b); assert(snap.gap); assert.equal(snap.events.length, 15); assert(snap.omitted > 0);
  assert.equal(f.journal.snapshot(f.journal.cursor(), b).changed, false);
});
test('journal refuses symlink and hardlinked state files', t => {
  const f = fixture(t); f.journal.record(a, { requestId: 'one', tool: 'write_file', target: 'a', status: 'ok' });
  const file = path.join(f.directory, 'workspace.json'), other = path.join(f.directory, 'other.json');
  fs.renameSync(file, other); fs.symlinkSync(other, file);
  assert.throws(() => f.journal.record(a, { requestId: 'two' })); fs.unlinkSync(file); fs.linkSync(other, file);
  assert.throws(() => f.journal.record(a, { requestId: 'three' }));
});
