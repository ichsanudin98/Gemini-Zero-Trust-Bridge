import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NATIVE_HOST_NAME,
  encodeNativeMessage,
  createNativeReader,
  installNativeManifest,
  uninstallNativeManifest,
  launchWorkspaceServer,
  stopWorkspaceServer,
} from '../server/native-host.mjs';

test('native messaging framing round-trips UTF-8 JSON and installs manifest safely', () => {
  const received = [];
  const reader = createNativeReader(msg => received.push(msg));
  const encoded = Buffer.concat([
    encodeNativeMessage({ action: 'ping', text: 'halo' }),
    encodeNativeMessage({ action: 'launch', port: 43110 }),
  ]);
  reader(encoded.subarray(0, 7));
  reader(encoded.subarray(7));
  assert.deepEqual(received, [
    { action: 'ping', text: 'halo' },
    { action: 'launch', port: 43110 },
  ]);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-native-'));
  try {
    const extId = 'a'.repeat(32);
    const { manifest, written } = installNativeManifest({ extensionIds: [extId], configHome: temp, platform: 'linux' });
    assert(written.length >= 2);
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${extId}/`]);
    assert.equal(manifest.name, NATIVE_HOST_NAME);
    for (const file of written) assert.equal(fs.existsSync(file), true);
    const unLinux = uninstallNativeManifest({ configHome: temp, platform: 'linux' });
    assert.equal(unLinux.removed.length, written.length);
    for (const file of written) assert.equal(fs.existsSync(file), false);

    const macHome = path.join(temp, 'mac');
    const macConfig = path.join(macHome, 'Library', 'Application Support');
    const macRes = installNativeManifest({ extensionIds: [extId], configHome: macConfig, platform: 'darwin' });
    assert(macRes.written.some(file => file.includes('Google/Chrome/NativeMessagingHosts')));
    for (const file of macRes.written) assert.equal(fs.existsSync(file), true);
    const unMac = uninstallNativeManifest({ configHome: macConfig, platform: 'darwin' });
    assert.equal(unMac.removed.length, macRes.written.length);

    const winDir = path.join(temp, 'win');
    const winRes = installNativeManifest({ extensionIds: [extId], configHome: winDir, platform: 'win32', writeRegistry: false });
    assert(winRes.manifest.path.endsWith('native-host-launcher.cmd'));
    assert.equal(fs.existsSync(winRes.manifest.path), true);
    assert.equal(fs.existsSync(path.join(winDir, 'ZeroTrustBridge', `${NATIVE_HOST_NAME}.json`)), true);
    const unWin = uninstallNativeManifest({ configHome: winDir, platform: 'win32', writeRegistry: false });
    assert.equal(unWin.removed.length, 2);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('launchWorkspaceServer spawns bridge server, records PID, and stopWorkspaceServer terminates it', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-launch-'));
  const workspace = path.join(temp, 'proj');
  const stateDir = path.join(temp, 'state');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  await assert.rejects(() => launchWorkspaceServer({ workspacePath: path.join(temp, 'missing'), extensionId: 'a'.repeat(32), stateDir }));

  const res = await launchWorkspaceServer({ workspacePath: workspace, extensionId: 'a'.repeat(32), port: 43191, stateDir });
  t.after(() => { try { process.kill(res.pid, 'SIGTERM'); } catch {} });
  assert.equal(res.ok, true);
  assert.match(res.token, /^[a-f0-9]{64}$/);
  assert(res.port >= 1024);
  assert.equal(res.workspace, 'proj');

  const stopped = await stopWorkspaceServer({ port: res.port, stateDir });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.pid, res.pid);

  await assert.rejects(() => stopWorkspaceServer({ port: res.port, stateDir }), /tidak tercatat/);
});
