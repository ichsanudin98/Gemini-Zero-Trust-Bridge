// Deterministic, local byte benchmark. Bytes are not provider-specific token counts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createBridge } from '../server/server.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-payload-'));
const code = Array.from({ length: 250 }, (_, i) => `export const value${i} = { label: "Sample ${i}", enabled: true };`).join('\n');
fs.writeFileSync(path.join(root, 'sample.js'), code);
const bridge = createBridge({ workspacePath: root, extensionIds: ['a'.repeat(32)], port: 0, log: () => {} });
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../extension/core/protocol.js', import.meta.url), 'utf8'), ctx);
try {
  const { port } = await bridge.listen(), state = bridge.status();
  const call = (id, args) => ({ tool: 'read_file', args, context: { serverId: state.serverId, workspaceId: state.workspaceId, provider: 'gemini', conversationId: '/app/benchmark', requestId: id } });
  const execute = async body => (await fetch(`http://127.0.0.1:${port}/execute`, { method: 'POST', headers: { Origin: `chrome-extension://${'a'.repeat(32)}`, Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const baseline = call('baseline', { filePath: 'sample.js' }), full = await execute(baseline);
  const optimized = call('recheck1', { filePath: 'sample.js', knownHash: full.fileHash }), same = await execute(optimized);
  if (!full.ok || !same.ok || !same.unchanged) throw new Error('Benchmark could not validate conditional response.');
  const request = c => JSON.stringify({ __agent_bridge__: 'v1', id: c.context.requestId, tool: c.tool, args: c.args });
  const bytes = (c, result) => Buffer.byteLength(request(c)) + Buffer.byteLength(ctx.ZT.formatResult({ id: c.context.requestId }, result));
  const before = bytes(baseline, full), after = bytes(optimized, same);
  console.log(JSON.stringify({ scenario: 'Recheck unchanged 250-line source file', baselineBytes: before, conditionalBytes: after, reductionPercent: Number(((1 - after / before) * 100).toFixed(2)), unit: 'UTF-8 bytes of provider request + result; not measured tokens' }, null, 2));
} finally {
  bridge.server.closeAllConnections(); await bridge.close(); fs.rmSync(root, { recursive: true, force: true });
}
