import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { sensitiveName } from './workspace.mjs';

const within = (root, file) => { const rel = path.relative(root, file); return rel === '' || (!path.isAbsolute(rel) && !rel.split(path.sep).includes('..')); };
const blocked = value => /impeccable/i.test(value);
const clean = value => String(value).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const ignored = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv']);
const textExtensions = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.toml', '.csv', '.html', '.css', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.sql', '.xml', '.svg']);

export function defaultSkillRoots(workspacePath, home = os.homedir()) {
  const local = ['.agents/skills', '.agent/skills', '.ai/skills', '.claude/skills', '.gemini/skills', '.codex/skills'];
  const global = ['.agents/skills', '.codex/skills', '.claude/skills', '.gemini/skills', '.gemini/config/skills', '.gemini/antigravity/skills', '.gemini/antigravity-cli/skills', '.codex/plugins/cache', '.claude/plugins/cache'];
  return [...local.map(dir => ({ path: path.join(workspacePath, dir), source: 'project' })),
    ...global.map(dir => ({ path: path.join(home, dir), source: dir.includes('codex') ? 'codex' : dir.includes('claude') ? 'claude' : dir.includes('gemini') ? 'gemini' : 'shared' }))];
}

// Parse only scalar metadata. Never evaluate YAML tags, templates, hooks, or commands.
export function skillMetadata(text, fallback) {
  const front = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] || '';
  const lines = front.split(/\r?\n/), fields = {};
  for (let i = 0; i < lines.length; i++) {
    const match = /^(name|description|compatibility|disable-model-invocation):\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    let value = match[2].trim();
    if (/^[>|][+-]?$/.test(value) || !value) {
      const parts = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || !lines[i + 1].trim())) parts.push(lines[++i].trim());
      value = parts.join(' ');
    } else if (value.startsWith('"') && value.endsWith('"')) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    } else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replace(/''/g, "'");
    else value = value.replace(/\s+#.*$/, '');
    fields[match[1]] = clean(value);
  }
  return { name: (fields.name || fallback).slice(0, 100), description: (fields.description || 'Instruksi lokal; baca SKILL.md untuk rincian.').slice(0, 320),
    ...(fields.compatibility ? { compatibility: fields.compatibility.slice(0, 300) } : {}), manualOnly: fields['disable-model-invocation'] === 'true' };
}

export function skillLibrary({ workspacePath, roots = defaultSkillRoots(workspacePath) }) {
  // Pin configured roots. Missing standard directories may be installed later.
  const sources = roots.map(root => typeof root === 'string' ? { path: path.resolve(root), source: 'custom' } : root)
    .map(root => ({ ...root, path: path.resolve(root.path), real: fs.existsSync(root.path) ? fs.realpathSync(root.path) : null }));
  let entries = [], scannedAt = 0, scanLimited = false;
  function activeRoots() {
    return sources.filter(root => {
      try {
        const real = fs.realpathSync(root.path);
        if (!root.real) root.real = real;
        return real === root.real && fs.statSync(real).isDirectory();
      } catch { return false; }
    });
  }
  function safeFile(entry, relative) {
    const parts = typeof relative === 'string' ? relative.split('/') : [];
    if (typeof relative !== 'string' || !relative || relative.length > 500 || relative.includes('\\') || relative.includes('\0') || path.isAbsolute(relative)
      || parts.some((part, i) => part === '..' || sensitiveName(part, i < parts.length - 1))) throw new Error('Path resource skill tidak valid.');
    if (blocked(relative) || !textExtensions.has(path.extname(relative).toLowerCase())) throw new Error('Resource skill ini tidak didukung.');
    const rootsNow = activeRoots();
    if (!rootsNow.some(root => root.real === entry.root && within(root.real, entry.dir)) || fs.realpathSync(entry.dir) !== entry.dir) throw new Error('Sumber skill berubah; muat ulang katalog.');
    let cursor = entry.dir;
    for (const part of relative.split('/').filter(Boolean)) {
      cursor = path.join(cursor, part);
      if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('Symlink resource skill ditolak.');
    }
    if (!within(entry.dir, cursor)) throw new Error('Resource keluar folder skill.');
    const fd = fs.openSync(cursor, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) throw new Error('Resource harus file teks biasa tanpa hardlink, maksimum 256 KB.');
      const bytes = fs.readFileSync(fd), current = fs.lstatSync(cursor);
      if (bytes.length > 256 * 1024 || current.ino !== stat.ino || current.dev !== stat.dev || fs.realpathSync(cursor) !== cursor) throw new Error('Resource skill berubah saat dibaca. Coba lagi.');
      if (bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes)) throw new Error('Resource skill harus teks UTF-8.');
      return bytes.toString('utf8');
    } finally { fs.closeSync(fd); }
  }
  function scan(force = false) {
    if (!force && scannedAt && Date.now() - scannedAt < 5000) return;
    const rootsNow = activeRoots(), found = [], seenDirs = new Set();
    let visited = 0; scanLimited = false;
    function visit(dir, source, depth) {
      if (depth > 9 || visited++ >= 10000 || found.length >= 500) { scanLimited = true; return; }
      let real;
      try { real = fs.realpathSync(dir); } catch { return; }
      if (seenDirs.has(real) || !rootsNow.some(root => within(root.real, real)) || blocked(real)) return;
      seenDirs.add(real);
      const root = rootsNow.find(root => within(root.real, real)).real;
      const entry = { id: `skill-${digest(real).slice(0, 24)}`, dir: real, root, source };
      try {
        if (fs.existsSync(path.join(real, 'SKILL.md'))) {
          const metadata = skillMetadata(safeFile(entry, 'SKILL.md'), path.basename(real));
          if (!blocked(metadata.name)) found.push({ ...entry, ...metadata });
          return;
        }
        for (const child of fs.readdirSync(real, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (visited >= 10000 || found.length >= 500) { scanLimited = true; break; }
          if (!ignored.has(child.name) && !sensitiveName(child.name, child.isDirectory()) && !blocked(child.name) && (child.isDirectory() || child.isSymbolicLink())) visit(path.join(real, child.name), source, depth + 1);
        }
      } catch { /* Invalid or unreadable bundles are not exported. */ }
    }
    for (const root of rootsNow) visit(root.real, root.source, 0);
    // Same named copies share one catalog entry; project roots take precedence.
    const names = new Set();
    entries = found.filter(entry => { const name = entry.name.toLowerCase(); if (names.has(name)) return false; names.add(name); return true; });
    scannedAt = Date.now();
  }
  const publicEntry = ({ id, name, description, source, manualOnly, compatibility }) => ({ id, name, description, source, ...(manualOnly ? { manualOnly } : {}), ...(compatibility ? { compatibility } : {}) });
  function list({ query = '', offset = 0, limit = 20 } = {}) {
    if (typeof query !== 'string' || query.length > 200 || !Number.isInteger(offset) || offset < 0 || offset > 1000 || !Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('Gunakan query teks, offset 0-1000 dan limit 1-30.');
    scan();
    const terms = clean(query).toLowerCase().split(' ').filter(Boolean);
    const matches = entries.filter(entry => terms.every(term => `${entry.name} ${entry.description}`.toLowerCase().includes(term)));
    let size = 0;
    const selected = [];
    for (const entry of matches.slice(offset, offset + limit)) { const value = publicEntry(entry), length = JSON.stringify(value).length; if (size + length > 10000) break; selected.push(value); size += length; }
    return { skills: selected, total: matches.length, page: { offset, limit, nextOffset: offset + selected.length < matches.length ? offset + selected.length : null, scanLimited } };
  }
  function read({ skillId, path: relative = 'SKILL.md', startLine = 1, endLine, knownHash } = {}) {
    if (typeof skillId !== 'string' || !/^skill-[a-f0-9]{24}$/.test(skillId)) throw new Error('skillId harus berasal dari katalog list_skills.');
    scan();
    let entry = entries.find(entry => entry.id === skillId);
    if (!entry) { scan(true); entry = entries.find(entry => entry.id === skillId); }
    if (!entry) throw new Error('Skill tidak tersedia atau diblokir. Muat ulang list_skills.');
    let text;
    try { text = safeFile(entry, relative); }
    catch (error) { if (error.code) throw new Error('Resource skill tidak tersedia atau tidak dapat dibaca.'); throw error; }
    const fileHash = digest(text), lines = text.split(/\r?\n/);
    if (!Number.isInteger(startLine) || startLine < 1 || startLine > lines.length || (endLine !== undefined && (!Number.isInteger(endLine) || endLine < startLine))) throw new Error('Rentang baris skill tidak valid.');
    if (knownHash !== undefined && (typeof knownHash !== 'string' || !/^[a-f0-9]{64}$/.test(knownHash))) throw new Error('knownHash harus SHA256.');
    if (knownHash === fileHash) return { output: `[Skill ${entry.name}/${relative} SHA256:${fileHash}]\nTidak berubah. Gunakan instruksi yang sudah ada dalam konteks.`, fileHash, unchanged: true };
    const selected = [], stop = Math.min(lines.length, endLine ?? startLine + 199, startLine + 299);
    let length = 0;
    for (const line of lines.slice(startLine - 1, stop)) { if (length + line.length + 1 > 10000) break; selected.push(line); length += line.length + 1; }
    if (!selected.length) throw new Error('Baris resource terlalu panjang; pecah file skill menjadi baris lebih pendek.');
    const end = startLine + selected.length - 1;
    return { output: `[Skill ${entry.name}/${relative}:${startLine}-${end}/${lines.length} SHA256:${fileHash}]\n${selected.join('\n')}${end < lines.length ? `\n[next startLine=${end + 1}]` : ''}`, fileHash,
      skill: publicEntry(entry), ...(end < lines.length ? { nextStartLine: end + 1 } : {}) };
  }
  return { list, read };
}
