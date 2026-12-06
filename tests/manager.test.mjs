import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);

test('manager isolates runtime, restarts with original Docker setting, exits on EOF and cleans up', { skip: process.platform === 'win32' }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-manager-'));
  const workspace = path.join(temp, 'project'), config = path.join(temp, 'config'), runtime = path.join(temp, 'runtime');
  fs.mkdirSync(workspace); fs.mkdirSync(config);
  const socket = net.createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const configFile = path.join(config, 'gemini-zt-bridge.conf');
  const writeConfig = (docker, timeout = '30000') => fs.writeFileSync(configFile, `EXT_IDS=${'a'.repeat(32)}\nDEFAULT_WORKSPACE=${workspace}\nDEFAULT_PORT=${port}\nDEFAULT_DOCKER=${docker}\nDEFAULT_TIMEOUT=${timeout}\n`);
  writeConfig('', '45000');
  const script = fileURLToPath(new URL('../zt-bridge.sh', import.meta.url));
  const env = { ...process.env, XDG_CONFIG_HOME: config, ZT_BRIDGE_RUNTIME_DIR: runtime, ZT_BRIDGE_NO_CLIPBOARD: '1' };
  const command = (...args) => exec('bash', [script, ...args], { env, timeout: 15000 });
  try {
    const started = await command('start', workspace, String(port));
    assert.match(started.stdout, new RegExp(`ztbridge:v1:${port}:[a-f0-9]{64}`));
    const logfile = path.join(runtime, 'sessions', `${port}.log`);
    assert.match(fs.readFileSync(logfile, 'utf8'), /Docker\s+: OFF/);
    assert.match(fs.readFileSync(logfile, 'utf8'), /Timeout\s+: 45000 ms/);
    const before = /Token\s+: ([a-f0-9]+)/.exec(fs.readFileSync(logfile, 'utf8'))[1];
    writeConfig('must-not-be-used:latest', '15000');
    await command('restart', String(port));
    const log = fs.readFileSync(logfile, 'utf8');
    assert.match(log, /Docker\s+: OFF/);
    assert.match(log, /Timeout\s+: 45000 ms/);
    assert.notEqual(/Token\s+: ([a-f0-9]+)/.exec(log)[1], before);
    await command('stop', String(port));
    assert.equal(fs.existsSync(logfile), false);
    assert.equal(fs.existsSync(path.join(runtime, 'sessions', `${port}.pid`)), false);
    await new Promise((resolve, reject) => {
      const child = execFile('bash', [script], { env, timeout: 5000 }, err => err ? reject(err) : resolve());
      child.stdin.end();
    });
  } finally {
    await command('stop', String(port)).catch(() => {});
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
