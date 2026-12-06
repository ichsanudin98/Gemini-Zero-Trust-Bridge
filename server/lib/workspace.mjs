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
      if (!exists) throw new Error('patch_file memerlukan file yang ada.');
      if (args.edits !== undefined) {
        if (args.oldText !== undefined || args.newText !== undefined) throw new Error('Gunakan oldText/newText atau edits, bukan keduanya.');
        if (!Array.isArray(args.edits) || args.edits.length < 1 || args.edits.length > 20) throw new Error('edits harus array 1-20 hunk.');
        const ranges = args.edits.map((hunk, i) => {
          if (!hunk || typeof hunk !== 'object' || typeof hunk.oldText !== 'string' || !hunk.oldText || typeof hunk.newText !== 'string') {
            throw new Error(`edits[${i}] memerlukan oldText tidak kosong dan newText string.`);
          }
          const first = before.indexOf(hunk.oldText);
          if (first < 0) throw new Error(`edits[${i}].oldText ditemukan 0 kali; harus tepat satu.`);
          if (before.indexOf(hunk.oldText, first + 1) >= 0) throw new Error(`edits[${i}].oldText ditemukan lebih dari satu kali; harus tepat satu.`);
          return { start: first, end: first + hunk.oldText.length, newText: hunk.newText };
        }).sort((a, b) => a.start - b.start);
        for (let i = 1; i < ranges.length; i++) {
          if (ranges[i].start < ranges[i - 1].end) throw new Error('Hunk pada edits saling tumpang tindih.');
        }
        let cursor = 0, parts = [];
        for (const r of ranges) { parts.push(before.slice(cursor, r.start), r.newText); cursor = r.end; }
        parts.push(before.slice(cursor));
        after = parts.join('');
      } else {
        if (typeof args.oldText !== 'string' || !args.oldText) throw new Error('patch_file memerlukan file yang ada dan oldText.');
        if (typeof args.newText !== 'string') throw new Error('newText harus string.');
        const count = before.split(args.oldText).length - 1;
        if (count !== 1) throw new Error(`oldText ditemukan ${count} kali; harus tepat satu.`);
        after = before.replace(args.oldText, () => args.newText);
      }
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

function singleHunkDiff(a, b, file, prefix, suffix) {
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

// Unified diff with 3-line context hunks; falls back to single hunk for huge spans.
export function diff(before, after, file) {
  if (before === after) return '(Tidak ada perubahan)';
  const a = before.split('\n'), b = after.split('\n');
  let prefix = 0, suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const aMid = a.slice(prefix, a.length - suffix), bMid = b.slice(prefix, b.length - suffix);
  const m = aMid.length, n = bMid.length;
  if (m * n > 2500000 || m === 0 || n === 0) return singleHunkDiff(a, b, file, prefix, suffix);
  const w = n + 1, dp = new Int32Array((m + 1) * w);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * w + j] = aMid[i] === bMid[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ops = [];
  for (let k = 0; k < prefix; k++) ops.push([' ', a[k], k + 1, k + 1]);
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (aMid[i] === bMid[j]) { ops.push([' ', aMid[i], prefix + i + 1, prefix + j + 1]); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push(['-', aMid[i], prefix + i + 1, prefix + j + 1]); i++; }
    else { ops.push(['+', bMid[j], prefix + i + 1, prefix + j + 1]); j++; }
  }
  while (i < m) { ops.push(['-', aMid[i], prefix + i + 1, prefix + j + 1]); i++; }
  while (j < n) { ops.push(['+', bMid[j], prefix + i + 1, prefix + j + 1]); j++; }
  for (let k = 0; k < suffix; k++) ops.push([' ', a[a.length - suffix + k], a.length - suffix + k + 1, b.length - suffix + k + 1]);
  const hunks = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx][0] === ' ') { idx++; continue; }
    const start = Math.max(0, idx - 3);
    let end = idx;
    while (end < ops.length) {
      if (ops[end][0] !== ' ') { end++; continue; }
      let nextChange = end;
      while (nextChange < ops.length && ops[nextChange][0] === ' ' && nextChange - end <= 6) nextChange++;
      if (nextChange < ops.length && ops[nextChange][0] !== ' ') end = nextChange;
      else break;
    }
    const stop = Math.min(ops.length, end + 3);
    const slice = ops.slice(start, stop);
    const oldStart = slice[0][2], newStart = slice[0][3];
    const oldCount = slice.filter(o => o[0] !== '+').length, newCount = slice.filter(o => o[0] !== '-').length;
    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...slice.map(([kind, line]) => `${kind}${line}`));
    idx = stop;
  }
  return [`--- a/${file}`, `+++ b/${file}`, ...hunks].join('\n');
}
