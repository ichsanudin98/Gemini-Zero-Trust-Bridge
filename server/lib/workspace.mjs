import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const sensitiveName = (name) => /^(\.git|\.env.*|id_(rsa|ed25519|ecdsa))$/i.test(name)
  || /\.(pem|key|p12|pfx|jks|keystore|kdbx)$/i.test(name)
  || /^(credentials|secrets|service-account).*\.json$/i.test(name);
export const ignoredDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', '.gradle']);
export const MAX_FILE_BYTES = 1024 * 1024;

export function workspace(root) {
  root = fs.realpathSync(root);
  const inside = (target) => {
    const rel = path.relative(root, target);
    return rel === '' || (!rel.split(path.sep).includes('..') && !path.isAbsolute(rel));
  };
  const sensitive = (target) => path.relative(root, target).split(path.sep).some(sensitiveName);
  function resolve(input = '.', { write = false } = {}) {
    if (typeof input !== 'string' || !input || input.includes('\0')) throw new Error('Path tidak valid.');
    const target = path.resolve(root, input);
    if (!inside(target) || sensitive(target)) throw new Error('Path keluar workspace atau menyentuh file sensitif.');
    // Check each segment, including dangling symlinks. Never create through a symlink.
    let cursor = root;
    for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, segment);
      let stat;
      try {
        stat = fs.lstatSync(cursor);
      } catch (err) {
        if (err.code === 'ENOENT' && write) continue;
        throw err;
      }
      if (stat.isSymbolicLink()) {
        if (write) throw new Error('Penulisan melalui symlink ditolak.');
        const real = fs.realpathSync(cursor);
        if (!inside(real) || sensitive(real)) throw new Error('Symlink ditolak untuk target ini.');
      }
    }
    if (!write || fs.existsSync(target)) {
      const real = fs.realpathSync(target);
      if (!inside(real) || sensitive(real)) throw new Error('Symlink keluar workspace atau menuju file sensitif.');
      return real;
    }
    return target;
  }
  function read(target, max = MAX_FILE_BYTES) {
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.nlink > 1 || stat.size > max) throw new Error(`Target harus file biasa tanpa hardlink dengan ukuran maksimum ${max} byte.`);
    const bytes = fs.readFileSync(target);
    if (bytes.includes(0)) throw new Error('File biner tidak didukung.');
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes)) throw new Error('File harus UTF-8 valid.');
    return text;
  }
  function walk(input = '.', { depth = 4, limit = 250 } = {}) {
    const results = [];
    let visited = 0, scanLimited = false;
    function visit(dir, level) {
      if (level > depth || results.length >= limit) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (++visited > 10000) { scanLimited = true; return; }
        if (results.length >= limit) break;
        if (sensitiveName(e.name) || e.isSymbolicLink() || (e.isDirectory() && ignoredDirs.has(e.name))) continue;
        const full = resolve(path.relative(root, path.join(dir, e.name)));
        results.push({ full, relative: path.relative(root, full), directory: e.isDirectory() });
        if (e.isDirectory()) visit(full, level + 1);
      }
    }
    visit(resolve(input), 1);
    Object.defineProperty(results, 'scanLimited', { value: scanLimited });
    return results;
  }
  function edit(tool, args) {
    const target = resolve(args.filePath, { write: true });
    const exists = fs.existsSync(target);
    const before = exists ? read(target) : '';
    const baseHash = exists ? hash(before) : 'missing';
    if (typeof args.expectedHash !== 'string' || args.expectedHash !== baseHash) throw new Error('expectedHash wajib cocok dengan versi file (atau missing untuk file baru). Baca ulang file sebelum mengedit.');
    let after;
    if (tool === 'patch_file') {
      if (!exists || typeof args.oldText !== 'string' || !args.oldText) throw new Error('patch_file memerlukan file yang ada dan oldText.');
      if (typeof args.newText !== 'string') throw new Error('newText harus string.');
      const count = before.split(args.oldText).length - 1;
      if (count !== 1) throw new Error(`oldText ditemukan ${count} kali; harus tepat satu.`);
      after = before.replace(args.oldText, () => args.newText);
    } else {
      if (typeof args.content !== 'string') throw new Error('content harus string.');
      after = args.content;
    }
    if (Buffer.byteLength(after) > MAX_FILE_BYTES) throw new Error('Konten melebihi 1 MB.');
    return { target, before, after, baseHash, newHash: hash(after) };
  }
  function apply(editPlan) {
    const { target, after, baseHash } = editPlan;
    const safe = resolve(path.relative(root, target), { write: true });
    const actual = fs.existsSync(safe) ? hash(read(safe)) : 'missing';
    if (actual !== baseHash) throw new Error('File berubah setelah preview. Buat preview baru.');
    fs.mkdirSync(path.dirname(safe), { recursive: true });
    resolve(path.relative(root, safe), { write: true });
    // Preserve permissions and replace atomically within the same directory.
    const temp = path.join(path.dirname(safe), `.zt-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, after, { flag: 'wx', mode: fs.existsSync(safe) ? fs.statSync(safe).mode & 0o777 : 0o600 });
      fs.renameSync(temp, safe);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  }
  return { root, id: hash(root), inside, sensitive, resolve, read, walk, edit, apply };
}

// A single replacement hunk with unchanged prefix/suffix reduced to three context lines.
// Every changed line is included; the UI can export the complete diff.
export function diff(before, after, file) {
  const a = before.split('\n'), b = after.split('\n');
  let prefix = 0, suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  if (before === after) return '(Tidak ada perubahan)';
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const start = Math.max(0, prefix - 3);
  const context = Math.min(suffix, 3);
  return [`--- a/${file}`, `+++ b/${file}`,
    `@@ -${start + 1},${a.length - suffix + context - start} +${start + 1},${b.length - suffix + context - start} @@`,
    ...a.slice(start, prefix).map(l => ` ${l}`),
    ...a.slice(prefix, a.length - suffix).map(l => `-${l}`),
    ...b.slice(prefix, b.length - suffix).map(l => `+${l}`),
    ...a.slice(a.length - suffix, a.length - suffix + context).map(l => ` ${l}`),
  ].join('\n');
}
