// Shared by the extension and server. Classification grants no executable access:
// selected toolchains, server argument validation and workspace checks still apply.
globalThis.ZT = globalThis.ZT || {};
const safeRelArg = a => typeof a === 'string' && !a.startsWith('-') && !a.startsWith('~') && /^(?!\/)(?!.*(^|\/)\.\.($|\/))[\w./-]+$/.test(a);
const npmTailFlags = new Set(['--', '--if-present', '--run', '--runInBand', '--watch=false', '--no-watch', '--coverage', '--silent', '--bail', '--passWithNoTests']);
const npxLocalTools = new Set(['tsc', 'eslint', 'prettier', 'vitest', 'jest', 'tsx', 'biome', 'svelte-check', 'astro']);
const npxSafeFlags = new Set(['--noEmit', '--check', '--run', '--quiet', '--version', '-v', '-p', '--project', '--watch=false', '--no-watch', '--coverage', '--runInBand', '--bail', '--silent', '--passWithNoTests']);

const nodeRunnerTasks = new Set(['build', 'test', 'lint', 'typecheck', 'check', 'type-check', 'format:check']);
const cargoTasks = new Set(['test', 'check', 'clippy', 'build']);
const cargoFlags = new Set(['--workspace', '--all-targets', '--lib', '--bins', '--tests', '--quiet', '-q', '--offline', '--locked', '--no-deps']);
const uvPytestFlags = new Set(['-q', '-v', '-vv', '-x', '--disable-warnings']);
const ruffFlags = new Set(['--quiet', '-q', '--check', '--no-fix']);

ZT.commandKind = call => {
  const { command, args } = call?.args || {};
  if (call?.tool !== 'run_command' || !Array.isArray(args) || args.length > 200 || args.some(a => typeof a !== 'string' || a.includes('\0'))) return 'manual';
  const [sub, ...rest] = args;
  if (command === 'ls') return args.every(a => !a.startsWith('-') || /^-[alh1]+$/.test(a)) ? 'read' : 'manual';
  if (command === 'git') {
    if (sub === 'status' && rest.every(a => ['--short', '-s', '--branch', '-b', '--porcelain', '--porcelain=v1'].includes(a))) return 'read';
    if (sub === 'branch' && rest.every(a => ['-a', '--all', '-r', '--remotes', '-v', '-vv', '--list', '--show-current'].includes(a))) return 'read';
    if (['log', 'show', 'diff'].includes(sub)) return 'read'; // Server validates each flag/path before execution.
    if (sub === 'add') {
      const files = rest[0] === '--' ? rest.slice(1) : rest;
      if (files.length && files.every(file => file && file !== '.' && !file.startsWith('-') && !/[*?\[\]:\\\0]/.test(file))) return 'git-local';
    }
    if (sub === 'commit' && rest.length === 2 && rest[0] === '-m' && rest[1].trim() && rest[1].length <= 2000) return 'git-local';
    return 'manual';
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(command)) {
    const task = sub === 'run' ? rest[0] : sub;
    const tail = sub === 'run' ? rest.slice(1) : rest;
    const sep = tail.indexOf('--');
    const beforeSep = sep < 0 ? tail : tail.slice(0, sep);
    const afterSep = sep < 0 ? [] : tail.slice(sep + 1);
    return nodeRunnerTasks.has(task)
      && beforeSep.every(a => npmTailFlags.has(a) || (command === 'bun' && task === 'test' && safeRelArg(a)))
      && afterSep.every(a => npmTailFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
  }
  if (command === 'npx') {
    const [tool, ...toolArgs] = rest;
    return sub === '--no-install' && npxLocalTools.has(tool)
      && toolArgs.every(a => npxSafeFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
  }
  if (command === 'pytest') return args.every(a => !a.startsWith('-') || /^(-q|-v|-vv|-x|--disable-warnings|--maxfail=\d+|--tb=(short|long|line|native|no))$/.test(a)) ? 'task' : 'manual';
  if (command === 'ruff') {
    if (sub === 'check') return rest.every(a => ruffFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
    if (sub === 'format' && rest.includes('--check')) return rest.every(a => ruffFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
    return 'manual';
  }
  if (command === 'uv') {
    if (sub !== 'run' || !rest.length) return 'manual';
    const [runner, ...toolArgs] = rest;
    if (runner === 'pytest') return toolArgs.every(a => uvPytestFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
    if (runner === 'ruff' && toolArgs[0] === 'check') return toolArgs.slice(1).every(a => ruffFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
    return 'manual';
  }
  if (command === 'go') return ['build', 'test', 'vet'].includes(sub)
    && rest.every(a => a === '.' || a.startsWith('./') || /^(-v|-race|-short|-count=\d+|-run=[\w.*^$|()[\]{}+?\\-]+)$/.test(a)) ? 'task' : 'manual';
  if (command === 'cargo') return cargoTasks.has(sub) && rest.every(a => cargoFlags.has(a) || safeRelArg(a)) ? 'task' : 'manual';
  if (command === './gradlew') {
    const tasks = args.filter(a => !a.startsWith('-'));
    return tasks.length > 0 && tasks.every(a => /^(?::[\w-]+:)?(build|test|check|assemble|assembleDebug|assembleRelease|lint|lintDebug|testDebugUnitTest)$/.test(a))
      && args.filter(a => a.startsWith('-')).every(a => ['--no-daemon', '--console=plain', '--stacktrace', '--info'].includes(a)) ? 'task' : 'manual';
  }
  // Installation, arbitrary runners/scripts, clean and other Git mutations remain manual.
  return 'manual';
};
ZT.commandChain = command => ({
  npm: 'node', npx: 'node', node: 'node', pnpm: 'node', yarn: 'node', bun: 'node',
  pytest: 'python', python3: 'python', uv: 'python', ruff: 'python',
  go: 'go', './gradlew': 'gradle', cargo: 'rust',
})[command];
