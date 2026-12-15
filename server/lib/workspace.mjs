import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const SENSITIVE_DIR_NAMES = new Set(['.git', '.terraform.d', '.password-store']);
const SENSITIVE_NAMES = new Set([
  '.npmrc', '.pypirc', '.netrc', '.git-credentials', '.pgpass', '.my.cnf', '.mylogin.cnf',
  '.vault-token', '.s3cfg', '.dockercfg', '.boto', '.terraformrc', 'terraform.rc',
  '.htpasswd', 'htpasswd', 'kubeconfig', 'oauth_creds.json', 'credentials.json',
  '.credentials.json', 'secrets.json', 'auth.json', 'google_accounts.json', '.claude.json',
]);
const CODE_LIKE_EXTENSIONS = new Set([
  '.py', '.pyi', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts',
  '.go', '.rs', '.java', '.kt', '.kts', '.scala', '.rb', '.php', '.c', '.h', '.cc',
  '.cpp', '.hpp', '.cs', '.swift', '.dart', '.lua', '.r', '.sql', '.sh', '.bash',
  '.zsh', '.ps1', '.css', '.scss', '.sass', '.less', '.html', '.htm', '.vue',
  '.svelte', '.astro', '.md', '.mdx', '.markdown', '.rst', '.proto', '.graphql', '.gql', '.prisma',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.avif',
]);
export const sensitiveName = (name, isDir = false) => {
  const low = String(name || '').toLowerCase();
  if (!low) return false;
  if (SENSITIVE_DIR_NAMES.has(low) || /^\.env($|\.|_|-)/i.test(low)) return true;
  if (isDir) return false;
  if (SENSITIVE_NAMES.has(low)
    || /^(id_(rsa|ed25519|ecdsa|dsa).*|.*_(rsa|ed25519|ecdsa|dsa))$/i.test(low)
    || /^(\.?git-credentials.*|kubeconfig.*|.*\.kubeconfig|kube-config.*)$/i.test(low)
    || /^(.*service[-_]?account.*|.*serviceaccount.*|.*firebase-adminsdk.*|credentials.*|secrets.*)\.json$/i.test(low)
    || /\.(pem|key|p12|pfx|p8|ppk|pkcs12|jks|keystore|kdbx|ovpn|age|gpg|sqlite|sqlite3|db|tfstate|tfstate\..*|tfvars|tfvars\.json)$/i.test(low)) return true;
  if (CODE_LIKE_EXTENSIONS.has(path.extname(low))) return false;
  if (/\.env\.[^/]*$/i.test(low)) return true;
  const probe = low.replace(/(tokeniz|design[-_.]?tokens?)/g, '');
  return /(credential|token|secret|passwd|password|api[-_]?key|private[-_]?key|auth[-_]?key)/.test(probe);
};
export const ignoredDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', 'target', '.gradle', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.eggs', '.cache', 'coverage', '.turbo', '.parcel-cache', '.output']);
export const MAX_FILE_BYTES = 1024 * 1024;

export function workspace(root) {
  root = fs.realpathSync(root);
  const inside = (target) => {
    const rel = path.relative(root, target);
    return rel === '' || (!rel.split(path.sep).includes('..') && !path.isAbsolute(rel));
  };
  const sensitive = (target, asDir = false) => {
    const parts = path.relative(root, target).split(path.sep).filter(Boolean);
    return parts.some((part, i) => sensitiveName(part, i < parts.length - 1 || asDir));
  };
  function resolve(input = '.', { write = false } = {}) {
    if (typeof input !== 'string' || !input || input.includes('\0')) throw new Error('Path tidak valid.');
    const target = path.resolve(root, input);
    const targetIsDir = fs.existsSync(target) && fs.lstatSync(target).isDirectory();
    if (!inside(target) || sensitive(target, targetIsDir)) throw new Error('Path keluar workspace atau menyentuh file sensitif.');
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
        if (!inside(real) || sensitive(real, fs.lstatSync(real).isDirectory())) throw new Error('Symlink ditolak untuk target ini.');
      }
    }
    if (!write || fs.existsSync(target)) {
      const real = fs.realpathSync(target);
      if (!inside(real) || sensitive(real, fs.lstatSync(real).isDirectory())) throw new Error('Symlink keluar workspace atau menuju file sensitif.');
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
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (++visited > 10000) { scanLimited = true; return; }
        if (results.length >= limit) break;
        if (sensitiveName(e.name, e.isDirectory()) || e.isSymbolicLink() || (e.isDirectory() && ignoredDirs.has(e.name))) continue;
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
    if (typeof args.expectedHash !== 'string' || args.expectedHash !== baseHash) {
      throw new Error(exists
        ? `expectedHash tidak cocok (saat ini: ${baseHash}). Baca ulang file untuk mendapat isi dan expectedHash terbaru sebelum mengedit.`
        : 'File belum ada di disk; untuk membuat file baru lewat write_file, isi "expectedHash": "missing" (tidak perlu read_file/touch dulu).');
    }
    if (tool === 'delete_file') {
      if (!exists) throw new Error('File tidak ditemukan untuk dihapus.');
      return { op: 'delete', target, before, after: '', baseHash, newHash: 'missing' };
    }
    if (tool === 'move_file') {
      if (!exists) throw new Error('File sumber tidak ditemukan untuk dipindah.');
      if (typeof args.targetPath !== 'string' || !args.targetPath) throw new Error('targetPath wajib diisi.');
      const dest = resolve(args.targetPath, { write: true });
      if (dest === target) throw new Error('filePath dan targetPath tidak boleh sama.');
      const destExists = fs.existsSync(dest);
      const destBefore = destExists ? read(dest) : '';
      const destBaseHash = destExists ? hash(destBefore) : 'missing';
      const expectedTarget = args.targetExpectedHash === undefined ? 'missing' : args.targetExpectedHash;
      if (typeof expectedTarget !== 'string' || expectedTarget !== destBaseHash) {
        throw new Error(destExists
          ? `File tujuan "${args.targetPath}" sudah ada (SHA256: ${destBaseHash}). Kirim targetExpectedHash jika memang ingin menimpa.`
          : 'File tujuan belum ada; gunakan targetExpectedHash="missing" atau hapus field tersebut.');
      }
      return { op: 'move', target, dest, before, after: before, baseHash, destBaseHash, destBefore, newHash: baseHash };
    }
    let after;
    const crlfHint = before.includes('\r\n') ? ' File ini memakai akhir baris CRLF (\\r\\n).' : '';
    if (tool === 'patch_file') {
      if (!exists) throw new Error('patch_file memerlukan file yang ada. Gunakan write_file dengan "expectedHash": "missing" untuk membuat file baru.');
      if (args.edits !== undefined) {
        if (args.oldText !== undefined || args.newText !== undefined) throw new Error('Gunakan oldText/newText atau edits, bukan keduanya.');
        if (!Array.isArray(args.edits) || args.edits.length < 1 || args.edits.length > 20) throw new Error('edits harus array 1-20 hunk.');
        const ranges = args.edits.map((hunk, i) => {
          if (!hunk || typeof hunk !== 'object' || typeof hunk.oldText !== 'string' || !hunk.oldText || typeof hunk.newText !== 'string') {
            throw new Error(`edits[${i}] memerlukan oldText tidak kosong dan newText string.`);
          }
          const first = before.indexOf(hunk.oldText);
          if (first < 0) throw new Error(`edits[${i}].oldText ditemukan 0 kali; harus tepat satu.${crlfHint}`);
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
        if (count !== 1) throw new Error(`oldText ditemukan ${count} kali; harus tepat satu.${count === 0 ? crlfHint : ''}`);
        after = before.replace(args.oldText, () => args.newText);
      }
    } else {
      if (typeof args.content !== 'string') throw new Error('content harus string.');
      after = args.content;
    }
    if (Buffer.byteLength(after) > MAX_FILE_BYTES) throw new Error('Konten melebihi 1 MB.');
    return { op: 'write', target, before, after, baseHash, newHash: hash(after) };
  }
  function writeAtomic(safe, content) {
    fs.mkdirSync(path.dirname(safe), { recursive: true });
    resolve(path.relative(root, safe), { write: true });
    // Preserve permissions and replace atomically within the same directory.
    const temp = path.join(path.dirname(safe), `.zt-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, content, { flag: 'wx', mode: fs.existsSync(safe) ? fs.statSync(safe).mode & 0o777 : 0o600 });
      fs.renameSync(temp, safe);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  }
  function unlinkRegular(safe, label = 'target') {
    const stat = fs.lstatSync(safe);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error(`${label} bukan file biasa tanpa hardlink.`);
    fs.unlinkSync(safe);
  }
  function apply(editPlan) {
    const { op, target, dest, after, baseHash, destBaseHash } = editPlan;
    const safe = resolve(path.relative(root, target), { write: true });
    const actual = fs.existsSync(safe) ? hash(read(safe)) : 'missing';
    if (actual !== baseHash) throw new Error('File berubah setelah preview. Buat preview baru.');
    if (op === 'delete') {
      unlinkRegular(safe, 'Target hapus');
      return;
    }
    if (op === 'move') {
      const safeDest = resolve(path.relative(root, dest), { write: true });
      const actualDest = fs.existsSync(safeDest) ? hash(read(safeDest)) : 'missing';
      if (actualDest !== destBaseHash) throw new Error('File tujuan berubah setelah preview. Buat preview baru.');
      writeAtomic(safeDest, after);
      unlinkRegular(safe, 'File sumber');
      return;
    }
    writeAtomic(safe, after);
  }
  function rollback(entry) {
    const safe = resolve(entry.filePath || path.relative(root, entry.target), { write: true });
    const exists = fs.existsSync(safe);
    const actual = exists ? hash(read(safe)) : 'missing';
    if (entry.op === 'delete') {
      if (actual !== 'missing') throw new Error('File sudah ada kembali; rollback hapus ditolak.');
      writeAtomic(safe, entry.before);
      return;
    }
    if (entry.op === 'move') {
      if (actual !== 'missing') throw new Error('File asal sudah terisi; rollback pindah ditolak.');
      const safeDest = resolve(entry.targetPath, { write: true });
      const destActual = fs.existsSync(safeDest) ? hash(read(safeDest)) : 'missing';
      if (destActual !== entry.newHash) throw new Error('File tujuan berubah setelah pemindahan; rollback ditolak.');
      writeAtomic(safe, entry.before);
      if (entry.destBaseHash === 'missing') unlinkRegular(safeDest, 'Target rollback');
      else writeAtomic(safeDest, entry.destBefore);
      return;
    }
    if (actual !== entry.newHash) throw new Error('File berubah setelah edit ini; rollback ditolak agar perubahan terbaru tidak tertimpa.');
    if (entry.baseHash === 'missing') {
      if (exists) unlinkRegular(safe, 'Target rollback');
      return;
    }
    writeAtomic(safe, entry.before);
  }
  return { root, id: hash(root), inside, sensitive, resolve, read, walk, edit, apply, rollback };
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
