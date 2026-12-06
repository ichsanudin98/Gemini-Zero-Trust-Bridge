import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
let checked = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (/\.(mjs|js)$/.test(entry.name)) {
      const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr); checked++;
    }
  }
}
for (const dir of ['server', 'extension', 'tests']) walk(path.join(root, dir));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json')));
for (const file of [...manifest.content_scripts.flatMap(s => [...s.js, ...(s.css || [])]), manifest.background.service_worker, manifest.action.default_popup,
  ...Object.values(manifest.icons || {}), ...Object.values(manifest.action.default_icon || {})]) {
  if (!fs.existsSync(path.join(root, 'extension', file))) throw new Error(`Missing manifest file: ${file}`);
}
const bash = spawnSync('bash', ['-n', path.join(root, 'zt-bridge.sh')], { encoding: 'utf8' });
if (bash.error?.code === 'ENOENT' && process.platform === 'win32') console.log('Bash not installed: manager syntax check skipped on Windows.');
else if (bash.status !== 0) throw new Error(bash.stderr || 'Bash syntax check failed.');
console.log(`Syntax OK: ${checked} JS modules, manifest references, Bash manager.`);
