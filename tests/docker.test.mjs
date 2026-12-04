import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createBridge } from '../server/server.mjs';
const exec = promisify(execFile);

test('Docker Go profile runs as host UID, has no network route, writes mount and cleans container', {
  skip: process.env.ZT_TEST_DOCKER !== '1', timeout: 45000,
}, async t => {
  const image = process.env.ZT_TEST_DOCKER_IMAGE || 'golang:alpine';
  // Never pull an image as part of a test.
  await exec('docker', ['image', 'inspect', image]);
  const names = async () => new Set((await exec('docker', ['ps', '-a', '--filter', 'name=zt-', '--format', '{{.Names}}'])).stdout.trim().split('\n').filter(Boolean));
  const before = await names();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-docker-'));
  fs.writeFileSync(path.join(root, 'go.mod'), 'module example.test/probe\n\ngo 1.20\n');
  fs.writeFileSync(path.join(root, 'probe.go'), '//go:generate sh -c "id -u > uid.txt; cat /proc/net/route > routes.txt; echo ok > result.txt"\npackage probe\n');
  const bridge = createBridge({ workspacePath: root, extensionIds: ['a'.repeat(32)], port: 0, dockerImage: image, log: () => {}, commandTimeout: 1500 });
  t.after(async () => { await bridge.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const { port } = await bridge.listen();
  const post = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: {
    Origin: `chrome-extension://${'a'.repeat(32)}`, Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json',
  }, body: JSON.stringify(body) })).json();
  await post('/config', { profile: 'go' });
  const result = await post('/execute', { tool: 'run_command', args: { command: 'go', args: ['generate', './...'] },
    context: { workspaceId: bridge.status().workspaceId, serverId: bridge.status().serverId, provider: 'claude', conversationId: '/chat/docker-test', requestId: 'docker_probe' } });
  assert.equal(result.ok, true, result.error);
  assert.equal(fs.readFileSync(path.join(root, 'result.txt'), 'utf8').trim(), 'ok');
  assert.equal(fs.readFileSync(path.join(root, 'uid.txt'), 'utf8').trim(), String(process.getuid()));
  assert.equal(fs.readFileSync(path.join(root, 'routes.txt'), 'utf8').trim().split('\n').length, 1, 'network namespace must have no external route');
  assert.deepEqual([...await names()].filter(name => !before.has(name)), [], 'test container must be removed');
  fs.writeFileSync(path.join(root, 'probe.go'), '//go:generate sh -c "echo started > started.txt; sleep 10; echo leaked > leaked.txt"\npackage probe\n');
  const timeout = await post('/execute', { tool: 'run_command', args: { command: 'go', args: ['generate', './...'] },
    context: { workspaceId: bridge.status().workspaceId, serverId: bridge.status().serverId, provider: 'claude', conversationId: '/chat/docker-test', requestId: 'docker_timeout' } });
  assert.equal(timeout.ok, false); assert.match(timeout.error, /timeout/);
  assert.equal(fs.existsSync(path.join(root, 'started.txt')), true);
  assert.equal(fs.existsSync(path.join(root, 'leaked.txt')), false);
  assert.deepEqual([...await names()].filter(name => !before.has(name)), [], 'timed-out container must be removed');
});
