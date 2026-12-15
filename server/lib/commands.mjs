import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const PROFILES = {
  strict: ['git', 'ls'],
  web: ['git', 'ls', 'npm', 'npx', 'node', 'pnpm', 'yarn', 'bun'],
  mobile: ['git', 'ls', './gradlew'],
  go: ['git', 'ls', 'go'],
  python: ['git', 'ls', 'pytest', 'python3', 'uv', 'ruff'],
  rust: ['git', 'ls', 'cargo'],
};
export const TOOLCHAINS = {
  node: ['npm', 'npx', 'node', 'pnpm', 'yarn', 'bun'],
  python: ['pytest', 'python3', 'uv', 'ruff'],
  go: ['go'],
  gradle: ['./gradlew'],
  rust: ['cargo'],
};
export const PROFILE_CHAINS = { strict: [], web: ['node'], mobile: ['gradle'], go: ['go'], python: ['python'], rust: ['rust'] };
export const allowedCommands = (policy) => policy.toolchains === undefined ? PROFILES[policy.profile] || []
  : [...new Set(['git', 'ls', ...policy.toolchains.flatMap(name => TOOLCHAINS[name] || [])])];
const gitPrefix = ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat'];

function findNvmBin(home) {
  const versionsDir = path.join(home, '.nvm', 'versions', 'node');
  if (!fs.existsSync(versionsDir)) return null;
  try {
    const aliasFile = path.join(home, '.nvm', 'alias', 'default');
    if (fs.existsSync(aliasFile)) {
      const target = fs.readFileSync(aliasFile, 'utf8').trim();
      const vMatch = /^v?(\d+(?:\.\d+)*)$/.exec(target);
      if (vMatch) {
        const prefix = `v${vMatch[1]}`;
        const exact = path.join(versionsDir, prefix, 'bin');
        if (fs.existsSync(exact)) return exact;
        const matched = fs.readdirSync(versionsDir).filter(d => d.startsWith(prefix)).sort().pop();
        if (matched && fs.existsSync(path.join(versionsDir, matched, 'bin'))) return path.join(versionsDir, matched, 'bin');
      }
    }
    const entries = fs.readdirSync(versionsDir).filter(d => /^v?\d+/.test(d)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (let i = entries.length - 1; i >= 0; i--) {
      const bin = path.join(versionsDir, entries[i], 'bin');
      if (fs.existsSync(bin)) return bin;
    }
  } catch { /* ignore unreadable nvm directory */ }
  return null;
}

export function resolveToolchainPath(basePath = process.env.PATH || '', home = process.env.HOME || os.homedir()) {
  const parts = String(basePath || '').split(path.delimiter).filter(Boolean);
  const seen = new Set(parts);
  const candidates = [];
  if (home) {
    const nvmBin = findNvmBin(home);
    if (nvmBin) candidates.push(nvmBin);
    candidates.push(
      path.join(home, '.fnm', 'aliases', 'default', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.local', 'share', 'pnpm'),
      path.join(home, '.pyenv', 'shims'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, 'go', 'bin'),
    );
  }
  candidates.push('/usr/local/go/bin', '/opt/homebrew/bin');
  for (const dir of candidates) {
    if (!seen.has(dir) && fs.existsSync(dir)) {
      seen.add(dir);
      parts.push(dir);
    }
  }
  return parts.join(path.delimiter);
}

export function processEnv() {
  // Do not pass credentials, runtime injection, Git overrides, or arbitrary server environment.
  const keys = ['HOME', 'USER', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LANG', 'LC_ALL', 'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT'];
  const entries = keys.filter(k => process.env[k]).map(k => [k, process.env[k]]);
  const resolvedPath = resolveToolchainPath();
  if (resolvedPath) entries.push(['PATH', resolvedPath]);
  return Object.fromEntries([...entries, ['GIT_TERMINAL_PROMPT', '0'], ['GIT_CONFIG_NOSYSTEM', '1'], ['GIT_CONFIG_GLOBAL', '/dev/null']]);
}

export function run(bin, args, { cwd, timeout = 30000, env = processEnv(), trim = true, onChild, onChunk } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, shell: false, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    onChild?.(child);
    let size = 0, output = [], failure;
    const stop = (message) => {
      failure ||= new Error(message);
      try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    };
    const timer = setTimeout(() => stop(`Perintah timeout (${timeout} ms).`), timeout);
    const collect = (chunk) => {
      size += chunk.length;
      if (size > 512 * 1024) stop('Output perintah melebihi 512 KB.');
      else {
        output.push(chunk);
        if (onChunk) onChunk(chunk.toString('utf8'));
      }
    };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    child.once('error', err => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') reject(new Error(`Perintah "${bin}" tidak ditemukan (ENOENT). Pastikan terpasang di PATH atau ubah toolchain di popup.`));
      else reject(err);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else {
        const text = Buffer.concat(output).toString('utf8');
        resolve({ code, signal, output: trim ? text.trim() : text });
      }
    });
  });
}

export function commands(ws, dockerImage, { timeout = 30000, getTimeout } = {}) {
  const children = new Set(), containers = new Set();
  let closing = false;
  function launch(bin, args, options = {}) {
    if (closing) throw new Error('Server sedang berhenti.');
    const activeTimeout = getTimeout ? getTimeout() : timeout;
    return run(bin, args, { cwd: ws.root, timeout: activeTimeout, ...options, onChild: child => {
      children.add(child); child.once('close', () => children.delete(child));
    } });
  }
  async function git(args) {
    const result = await launch('git', [...gitPrefix, ...args]);
    if (result.code !== 0) throw new Error(result.output || 'Git gagal.');
    return result.output;
  }
  async function checkRepo() {
    const top = await git(['rev-parse', '--show-toplevel']);
    if (fs.realpathSync(top) !== ws.root) throw new Error('Root repository Git harus sama dengan workspace.');
    const gitDir = await git(['rev-parse', '--absolute-git-dir']);
    // Linked worktrees have metadata outside the workspace; prohibit writes through them here.
    if (!ws.inside(fs.realpathSync(gitDir))) throw new Error('Metadata Git di luar workspace. Gunakan checkout mandiri.');
    const filters = await launch('git', [...gitPrefix, 'config', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$']);
    if (filters.code !== 1 && (filters.code !== 0 || filters.output)) throw new Error('Repository memakai filter Git yang dapat menjalankan kode. Jalankan Git manual di terminal.');
  }
  const explicitFile = (input, { deleted = false } = {}) => {
    if (!input || input.startsWith('-') || /[*?\[\]:\\\0]/.test(input) || path.isAbsolute(input)) throw new Error('Gunakan path file relatif eksplisit, tanpa glob/pathspec.');
    const full = ws.resolve(input, { write: true });
    if (!deleted && !fs.existsSync(full)) throw new Error('File Git tidak ditemukan.');
    if (fs.existsSync(full) && (!fs.lstatSync(full).isFile() || fs.lstatSync(full).nlink > 1)) throw new Error('Git hanya menerima file biasa eksplisit.');
    return path.relative(ws.root, full);
  };
  async function safeTracked() {
    const names = (await git(['ls-files', '-z'])).split('\0').filter(Boolean);
    return names.filter(name => {
      try { explicitFile(name, { deleted: true }); return true; } catch { return false; }
    });
  }
  async function prepareGit(args, allowWrite) {
    await checkRepo();
    const [sub, ...rest] = args;
    if (!['status', 'diff', 'log', 'branch', 'show', 'add', 'commit', 'rm'].includes(sub)) throw new Error('Subperintah Git ditolak; git push selalu diblokir.');
    if (['add', 'commit', 'rm'].includes(sub) && !allowWrite) throw new Error('Git Write belum diaktifkan di popup.');
    if (sub === 'status') {
      if (rest.some(x => !['--short', '-s', '--branch', '-b', '--porcelain', '--porcelain=v1'].includes(x))) throw new Error('Flag git status tidak diizinkan.');
      return [...gitPrefix, 'status', ...rest];
    }
    if (sub === 'branch') {
      if (rest.some(x => !['-a', '--all', '-r', '--remotes', '-v', '-vv', '--list', '--show-current'].includes(x))) throw new Error('git branch hanya boleh membaca daftar branch.');
      return [...gitPrefix, 'branch', ...rest];
    }
    if (sub === 'log' || sub === 'show') {
      if (rest.some(x => !['--oneline', '--stat', '--name-only', '--decorate'].includes(x) && !/^(-[0-9]{1,3}|--max-count=[0-9]{1,3}|[a-f0-9]{4,40}|HEAD(?:~[0-9]{1,3})?)$/.test(x))) throw new Error('git log/show hanya metadata; gunakan read_file untuk isi file.');
      return [...gitPrefix, sub, '--no-ext-diff', '--no-textconv', ...(sub === 'show' ? ['--format=fuller', '--stat'] : ['--max-count=20']), ...rest, '--'];
    }
    if (sub === 'diff') {
      const split = rest.indexOf('--');
      const flags = split < 0 ? rest : rest.slice(0, split);
      if (flags.some(x => !['--stat', '--name-only', '--cached', '--staged', '--numstat', '--check'].includes(x))) throw new Error('Flag git diff tidak diizinkan. Pisahkan path dengan --.');
      const files = split < 0 ? await safeTracked() : rest.slice(split + 1).map(x => explicitFile(x, { deleted: true }));
      if (!files.length) return null;
      return [...gitPrefix, 'diff', '--no-ext-diff', '--no-textconv', ...flags, '--', ...files];
    }
    if (sub === 'commit') {
      if (rest.length !== 2 || rest[0] !== '-m' || !rest[1].trim() || rest[1].length > 2000) throw new Error('Gunakan git commit -m "pesan" saja.');
      const staged = (await git(['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean);
      for (const file of staged) explicitFile(file, { deleted: true });
      const identity = [];
      for (const field of ['user.name', 'user.email']) {
        const local = await launch('git', [...gitPrefix, 'config', '--get', field]);
        if (local.code === 0 && local.output) continue;
        const env = processEnv(); delete env.GIT_CONFIG_GLOBAL;
        // Read only author identity; executable/global Git settings remain disabled for execution.
        const global = await launch('git', ['config', '--global', '--get', field], { env });
        if (global.code === 0 && global.output) identity.push('-c', `${field}=${global.output}`);
      }
      return [...gitPrefix, ...identity, 'commit', '-m', rest[1]];
    }
    const paths = rest[0] === '--' ? rest.slice(1) : rest;
    if (!paths.length) throw new Error('Sebutkan file eksplisit; git add . / -A dan direktori ditolak.');
    return [...gitPrefix, sub, '--', ...paths.map(x => explicitFile(x, { deleted: sub === 'add' }))];
  }
  function validateTaskArgs(args) {
    for (const arg of args) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : arg;
      if (value.includes('\0') || path.isAbsolute(value) || value.startsWith('~') || /(^|[/\\])\.\.([/\\]|$)/.test(value)) throw new Error('Argumen CLI keluar workspace.');
      if (!value.startsWith('-') && (value.includes('/') || value.startsWith('.'))) ws.resolve(value, { write: true });
    }
  }
  async function execute(command, args, policy, { onOutput } = {}) {
    const allowed = allowedCommands(policy);
    if (!allowed.includes(command)) {
      const safeCmd = String(command).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 40);
      if (['touch', 'mkdir'].includes(command)) throw new Error(`Perintah "${safeCmd}" tidak tersedia di bridge. Gunakan write_file (dengan "expectedHash": "missing") untuk membuat file baru beserta folder induknya.`);
      if (['cat', 'head', 'tail', 'sed', 'awk', 'grep', 'rg', 'find'].includes(command)) throw new Error(`Perintah "${safeCmd}" tidak tersedia di bridge. Gunakan read_file, read_files, search_text, atau list_files.`);
      if (Object.values(TOOLCHAINS).flat().includes(command)) throw new Error(`Toolchain "${safeCmd}" belum diaktifkan pada workspace. Minta user mengaktifkannya di popup → Akses perintah (izin toolchain).`);
      throw new Error(`Perintah "${safeCmd}" tidak ada di allowlist bridge (${allowed.join(', ')}). Gunakan tool file bridge atau toolchain yang diizinkan.`);
    }
    if (!Array.isArray(args) || args.length > 200 || args.some(x => typeof x !== 'string' || x.includes('\0'))) throw new Error('args harus array string (maksimum 200).');
    if (command === 'ls') {
      const flags = args.filter(x => x.startsWith('-'));
      if (flags.some(x => !/^-[alh1]+$/.test(x))) throw new Error('ls hanya menerima -a, -l, -h, -1 dan path workspace.');
      const dirs = args.filter(x => !x.startsWith('-'));
      return { code: 0, output: (dirs.length ? dirs : ['.']).map(dir => {
        const full = ws.resolve(dir);
        if (fs.statSync(full).isFile()) return path.relative(ws.root, full);
        return ws.walk(dir, { depth: 1 }).map(e => e.relative + (e.directory ? '/' : '')).join('\n');
      }).join('\n') || '(folder kosong)' };
    }
    let bin = command, prepared = args;
    if (command === 'git') {
      prepared = await prepareGit(args, policy.allowGitWrite);
      if (!prepared) return { code: 0, output: '(tidak ada file aman untuk diff)' };
    } else {
      validateTaskArgs(args);
      if (command === 'node') {
        if (!args.length || args[0].startsWith('-')) throw new Error('node harus menjalankan file proyek eksplisit.');
        ws.resolve(args[0]);
        if (args.some(x => /^(-e|-p|-r|--eval|--print|--require|--import|--loader|--experimental-loader)(=|$)/.test(x))) throw new Error('Inline eval/loader Node ditolak.');
      }
      if (command === 'bun' && args.some(x => /^(-e|-p|--eval|--print)(=|$)/.test(x))) {
        throw new Error('Inline eval Bun ditolak.');
      }
      if (command === 'uv' && args.some(x => /^(--with|--from|--index-url|--extra-index-url)(=|$)/.test(x))) {
        throw new Error('Paket eksternal pada uv memerlukan persetujuan/instalasi manual.');
      }
      if (command === 'python3') {
        if (!args.length || args[0].startsWith('-')) throw new Error('python3 harus menjalankan file proyek eksplisit. Gunakan pytest untuk test.');
        ws.resolve(args[0]);
      }
      if (command === './gradlew') bin = dockerImage ? './gradlew' : ws.resolve('gradlew');
    }
    let tailBuffer = '';
    const streamOpts = onOutput ? {
      onChunk: text => {
        tailBuffer += text;
        if (tailBuffer.length > 4096) tailBuffer = tailBuffer.slice(-4096);
        onOutput(tailBuffer);
      },
    } : {};
    if (dockerImage) {
      const container = `zt-${crypto.randomUUID()}`;
      containers.add(container);
      const dockerArgs = ['run', '--name', container, '--rm', '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=512m', '--cpus=1', '--pids-limit=128',
        '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`, '-e', 'HOME=/tmp', '-v', `${ws.root}:/workspace:rw`, '-w', '/workspace', dockerImage, bin, ...prepared];
      try { return await launch('docker', dockerArgs, streamOpts); }
      finally { await run('docker', ['rm', '-f', container], { cwd: ws.root, timeout: 5000 }).catch(() => {}); containers.delete(container); }
    }
    return launch(bin, prepared, streamOpts);
  }
  async function dirtyFiles() {
    try {
      await checkRepo();
      const raw = await launch('git', [...gitPrefix, 'status', '--porcelain=v1', '-z', '-uall'], { trim: false });
      if (raw.code !== 0 || !raw.output) return [];
      const tokens = raw.output.split('\0'), files = [];
      for (let i = 0; i < tokens.length && files.length < 40; i++) {
        const entry = tokens[i];
        if (!entry || entry.length < 4) continue;
        const status = entry.slice(0, 2), filePath = entry.slice(3);
        if (status[0] === 'R' || status[0] === 'C') i++;
        try { files.push(explicitFile(filePath, { deleted: true })); } catch { /* skip sensitive or non-regular paths */ }
      }
      return [...new Set(files)];
    } catch { return []; }
  }
  async function diffStat() {
    try {
      await checkRepo();
      const files = await safeTracked();
      if (!files.length) return '';
      const raw = await launch('git', [...gitPrefix, 'diff', '--no-ext-diff', '--no-textconv', '--stat=100,80', '--', ...files]);
      if (raw.code !== 0 || !raw.output) return '';
      return raw.output.trim().slice(0, 900);
    } catch { return ''; }
  }
  async function branchName() {
    try {
      await checkRepo();
      const name = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      return name || null;
    } catch { return null; }
  }
  async function preflight() {
    if (!dockerImage) return;
    try {
      const info = await run('docker', ['image', 'inspect', dockerImage], { cwd: ws.root, timeout: 5000 });
      if (info.code !== 0) throw new Error(info.output || `Image Docker "${dockerImage}" tidak ditemukan secara lokal.`);
    } catch (err) {
      throw new Error(`Preflight Docker gagal (${dockerImage}): ${err.message}`);
    }
  }
  async function shutdown() {
    closing = true;
    for (const child of children) {
      try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
    await Promise.all([...containers].map(name => run('docker', ['rm', '-f', name], { cwd: ws.root, timeout: 1500 }).catch(() => {})));
  }
  return { execute, preflight, shutdown, dirtyFiles, diffStat, branchName };
}
