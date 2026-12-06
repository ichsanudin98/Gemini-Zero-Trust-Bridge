import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { skillLibrary, defaultSkillRoots, skillMetadata } from '../server/lib/skills.mjs';
function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-skills-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const local = path.join(temp, 'project-skills'), global = path.join(temp, 'global-skills'), outside = path.join(temp, 'outside');
  for (const dir of [local, global, outside]) fs.mkdirSync(dir);
  const add = (root, name, extra = '') => { const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: >-\n  Helps with ${name}\n  and tests.\n---\nInstructions for ${name}.\n${extra}`); return dir; };
  return { temp, local, global, outside, add, library: () => skillLibrary({ workspacePath: temp, roots: [{ path: local, source: 'project' }, { path: global, source: 'shared' }] }) };
}
test('skill discovery handles metadata, duplicate names, project priority, system bundles and blocked skills', t => {
  const f = fixture(t); f.add(f.local, 'review'); f.add(f.global, 'review'); f.add(f.global, '.system/testing'); f.add(f.global, 'impeccable');
  const lib = f.library(), catalog = lib.list();
  assert.equal(catalog.total, 2); assert.equal(catalog.skills[0].source, 'project');
  assert.match(catalog.skills[0].description, /and tests/);
  assert.equal(lib.list({ query: 'testing' }).total, 1); assert(!JSON.stringify(catalog).includes(f.temp));
  const page = lib.list({ limit: 1 }); assert.equal(page.page.nextOffset, 1); assert.equal(lib.list({ limit: 1, offset: 1 }).skills.length, 1);
  assert.equal(skillMetadata('---\nname: "quoted"\ndescription: \'Don\'\'t guess\'\ndisable-model-invocation: true\n---\n', 'fallback').manualOnly, true);
  const roots = defaultSkillRoots('/workspace', '/home/test').map(r => r.path);
  for (const suffix of ['.gemini/config/skills', '.gemini/antigravity/skills', '.claude/skills', '.agents/skills', '.codex/plugins/cache']) assert(roots.includes(path.join('/home/test', suffix)));
});
test('skill resources are read-only, paged without truncating lines, and support conditional reads', t => {
  const f = fixture(t), dir = f.add(f.local, 'testing');
  fs.mkdirSync(path.join(dir, 'references')); fs.writeFileSync(path.join(dir, 'references/guide.md'), Array.from({ length: 350 }, (_, i) => `Line ${i + 1}`).join('\n'));
  const lib = f.library(), skillId = lib.list().skills[0].id;
  const first = lib.read({ skillId, path: 'references/guide.md' }); assert.equal(first.nextStartLine, 201);
  const next = lib.read({ skillId, path: 'references/guide.md', startLine: first.nextStartLine }); assert.match(next.output, /Line 350/);
  const unchanged = lib.read({ skillId, path: 'references/guide.md', knownHash: first.fileHash }); assert.equal(unchanged.unchanged, true);
  fs.appendFileSync(path.join(dir, 'references/guide.md'), '\nChanged'); assert(!lib.read({ skillId, path: 'references/guide.md', knownHash: first.fileHash }).unchanged);
  assert.throws(() => lib.read({ skillId, startLine: -1 })); assert.throws(() => lib.list({ limit: 0 }));
});
test('skill reader rejects traversal, secrets, binary, hardlinks and external or replaced symlinks', t => {
  const f = fixture(t), dir = f.add(f.local, 'safe'), external = f.add(f.outside, 'external');
  fs.symlinkSync(external, path.join(f.local, 'escape'));
  const lib = f.library(), catalog = lib.list(), skillId = catalog.skills[0].id; assert.equal(catalog.total, 1);
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1'); fs.writeFileSync(path.join(dir, 'credentials.json'), '{}'); fs.writeFileSync(path.join(dir, 'binary.txt'), Buffer.from([0, 1]));
  fs.writeFileSync(path.join(f.outside, 'secret.txt'), 'secret'); fs.linkSync(path.join(f.outside, 'secret.txt'), path.join(dir, 'linked.txt')); fs.symlinkSync(path.join(f.outside, 'secret.txt'), path.join(dir, 'escape.md'));
  for (const resource of ['../outside/secret.txt', '/etc/passwd', '.env', 'credentials.json', 'binary.txt', 'linked.txt', 'escape.md', 'a\\b.md']) assert.throws(() => lib.read({ skillId, path: resource }), resource);
  fs.renameSync(dir, path.join(f.local, 'original')); fs.symlinkSync(external, dir); assert.throws(() => lib.read({ skillId }));
});
test('new standard skill roots are detected and deleted roots disappear', t => {
  const f = fixture(t), late = path.join(f.temp, 'late');
  const lib = skillLibrary({ workspacePath: f.temp, roots: [late] }); assert.equal(lib.list().total, 0);
  f.add(late, 'new-skill');
  // A read forces discovery; IDs are obtained from a fresh catalog instance here.
  const id = skillLibrary({ workspacePath: f.temp, roots: [late] }).list().skills[0].id;
  assert.match(lib.read({ skillId: id }).output, /new-skill/);
  fs.rmSync(late, { recursive: true }); assert.throws(() => lib.read({ skillId: id }));
});
