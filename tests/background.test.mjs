import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import crypto from 'node:crypto';

function harness() {
  let storage = {}, listener, transportHook;
  const tabs = { 1: { id: 1, url: 'https://gemini.google.com/app/one' }, 2: { id: 2, url: 'https://chatgpt.com/c/two' }, 3: { id: 3, url: 'https://claude.ai/chat/three' } };
  const calls = [], ext = 'a'.repeat(32), popup = { id: ext, url: `chrome-extension://${ext}/popup.html` };
  const health = { ok: true, protocolVersion: 2, workspace: 'demo', workspaceId: 'workspace', serverId: 'server', profile: 'strict', toolchains: [], allowedCommands: ['git', 'ls'] };
  let nextTabId = 10;
  const removedTabs = [];
  const chrome = {
    runtime: { id: ext, getURL: p => `chrome-extension://${ext}/${p}`, onMessage: { addListener: fn => { listener = fn; } } },
    storage: { session: { setAccessLevel: async () => {}, get: async key => structuredClone({ [key]: storage[key] }), set: async data => { Object.assign(storage, structuredClone(data)); } } },
    tabs: {
      get: async id => structuredClone(tabs[id]),
      query: async () => Object.values(tabs),
      create: async ({ url }) => { const id = nextTabId++; tabs[id] = { id, url }; return structuredClone(tabs[id]); },
      remove: async id => { removedTabs.push(id); delete tabs[id]; },
      sendMessage: async () => {},
      onRemoved: { addListener: () => {} },
    },
  };
  const ctx = vm.createContext({ chrome, crypto, console, URL, AbortController, setTimeout, clearTimeout, fetch: async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (transportHook) { const intercepted = await transportHook(url, JSON.parse(init.body)); if (intercepted) return { ok: true, json: async () => intercepted }; }
    return { ok: true, json: async () => url.endsWith('/health') || url.endsWith('/config') ? structuredClone(health) : { ok: true, output: 'executed', approvalId: 'preview' } };
  } });
  ctx.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(new URL(`../extension/${file}`, import.meta.url), 'utf8'), ctx));
  vm.runInContext(fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'), ctx);
  const sender = id => ({ id: ext, frameId: 0, tab: tabs[id], documentId: `doc-${id}`, origin: new URL(tabs[id].url).origin, url: tabs[id].url });
  const send = (message, from = popup) => new Promise(resolve => listener(message, from, resolve));
  const connect = id => send({ type: 'CONNECT_SESSION', port: 43110, token: 'b'.repeat(64), bindTabId: id });
  const state = async id => (await send({ type: 'GET_TAB_STATE' }, sender(id))).state;
  return { send, sender, connect, state, tabs, removedTabs, calls, health, popup, intercept: fn => { transportHook = fn; } };
}

test('background accepts all three providers, keeps tokens private, refuses content config', async () => {
  const h = harness();
  for (const id of [1, 2, 3]) assert.equal((await h.connect(id)).ok, true);
  assert.equal((await h.state(1)).provider, 'gemini'); assert.equal((await h.state(2)).provider, 'chatgpt'); assert.equal((await h.state(3)).provider, 'claude');
  assert.doesNotMatch(JSON.stringify(await h.state(1)), /bbbbbbbb/);
  assert.doesNotMatch(JSON.stringify(await h.send({ type: 'GET_POPUP_STATE', activeTabId: 1 })), /bbbbbbbb/);
  assert.equal((await h.send({ type: 'UPDATE_CONFIG', port: 43110, profile: 'web' }, h.sender(1))).ok, false);
  assert.equal((await h.send({ type: 'GET_TAB_STATE' }, { ...h.sender(1), frameId: 1 })).ok, false);
  assert.equal((await h.send({ type: 'GET_POPUP_STATE' }, { ...h.popup, url: 'chrome-extension://other/popup.html' })).ok, false);
});
test('binding and navigation invalidate old calls and reset Auto-Allow', async () => {
  const h = harness(); await h.connect(1);
  const context = await h.state(1), call = { id: 'one', tool: 'list_files', args: {} };
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: context.bindingId, autoPolicy: { autoRead: true } });
  assert.notEqual((await h.state(1)).policyRevision, context.policyRevision);
  assert.equal((await h.state(1)).bindingId, context.bindingId, 'policy change preserves context');
  await h.send({ type: 'BIND_TAB', tabId: 1, port: 43110 });
  assert.equal((await h.send({ type: 'EXECUTE_TOOL', context, call }, h.sender(1))).ok, false);
  const next = await h.state(1); assert.equal(next.autoPolicy.autoRead, false);
  h.tabs[1].url = 'https://gemini.google.com/app/other';
  assert.equal((await h.send({ type: 'EXECUTE_TOOL', context: next, call }, h.sender(1))).ok, false);
});
test('per-binding auto budgets are enforced in background and emergency off is local', async () => {
  const h = harness(); await h.connect(1); await h.connect(2);
  const c = await h.state(1);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: c.bindingId, autoPolicy: { autoRead: true, autoEdit: true, maxSteps: 1 } });
  assert.equal((await h.state(2)).autoPolicy.autoRead, false);
  const execute = (id, tool = 'read_file') => h.send({ type: 'EXECUTE_TOOL', context: c, call: { id, tool, args: { filePath: 'README.md' } }, isAuto: true }, h.sender(1));
  assert.equal((await execute('first')).ok, true);
  assert.equal((await execute('first')).ok, true, 'same ID retry does not spend budget');
  assert.equal((await execute('second')).ok, false);
  assert.equal((await execute('cli', 'run_command')).ok, false);
  await h.send({ type: 'RESET_AUTO_STEPS', context: c }, h.sender(1));
  assert.equal((await execute('second')).ok, true);
  await h.send({ type: 'DISABLE_AUTO_EMERGENCY', context: c }, h.sender(1));
  assert.equal((await execute('third')).ok, false);
});
test('history stays in extension store, is scoped and Wipe All clears it', async () => {
  const h = harness(); await h.connect(1); await h.connect(2);
  const c = await h.state(1);
  assert.equal((await h.send({ type: 'SAVE_HISTORY', context: c, seen: [['one', 'signature']], logs: [], notes: 'progress' }, h.sender(1))).ok, true);
  assert.equal((await h.send({ type: 'GET_HISTORY', context: c }, h.sender(1))).history.notes, 'progress');
  assert.equal((await h.send({ type: 'GET_HISTORY', context: await h.state(2) }, h.sender(2))).history.notes, '');
  await h.send({ type: 'WIPE_SESSION', port: 'ALL' });
  assert.equal((await h.state(1)).bound, false);
});
test('history merges completed IDs and stale writers cannot resurrect cleared logs or notes', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1);
  const first = { call: { id: 'one', tool: 'list_files', args: {} }, status: 'INSERTED' };
  const save = body => h.send({ type: 'SAVE_HISTORY', context, ...body }, h.sender(1));
  await save({ seen: [['one', 'hash1']], logs: [first], notes: 'explicit note', logEpoch: 0 });
  const clear = await save({ seen: [], logs: [], clearLogs: true, logEpoch: 0 });
  assert.equal(clear.history.logEpoch, 1);
  const stale = await save({ seen: [['two', 'hash2']], logs: [first], logEpoch: 0 });
  assert.equal(stale.history.logs.length, 0); assert.equal(stale.history.seen.length, 2);
  assert.equal(stale.history.notes, 'explicit note');
});

test('unlimited auto runs beyond thirty requests; an explicit limit covers failed previews too', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1);
  const policy = maxSteps => h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: context.bindingId, autoPolicy: { autoRead: true, autoEdit: true, maxSteps } });
  await policy(0);
  for (let i = 0; i < 40; i++) assert.equal((await h.send({ type: 'EXECUTE_TOOL', context, isAuto: true, call: { id: `unlimited_${i}`, tool: 'list_files', args: {} } }, h.sender(1))).ok, true);
  await policy(1);
  const call = { id: 'preview1', tool: 'patch_file', args: { filePath: 'a', oldText: 'a', newText: 'b', expectedHash: 'hash' } };
  assert.equal((await h.send({ type: 'PREVIEW_TOOL', context, isAuto: true, call }, h.sender(1))).ok, true);
  assert.equal((await h.send({ type: 'EXECUTE_TOOL', context, isAuto: true, call }, h.sender(1))).ok, true, 'preview and execution share one step');
  assert.equal((await h.send({ type: 'PREVIEW_TOOL', context, isAuto: true, call: { ...call, id: 'preview2' } }, h.sender(1))).ok, false);
});
test('toolchain updates are forwarded and an old server gives an actionable upgrade error', async () => {
  const h = harness(); await h.connect(1);
  assert.equal((await h.send({ type: 'UPDATE_CONFIG', port: 43110, toolchains: ['node', 'python'], allowGitWrite: false })).ok, true);
  assert.deepEqual(h.calls.at(-1).body.toolchains, ['node', 'python']);
  delete h.health.toolchains; await h.connect(2);
  const result = await h.send({ type: 'UPDATE_CONFIG', port: 43110, toolchains: ['go'] });
  assert.equal(result.ok, false); assert.match(result.error, /Restart server/);
});

test('automatic commands enforce chain permission, task classification, revocation and server marker', async () => {
  const h = harness(); h.health.toolchains = ['node', 'python', 'go', 'gradle']; await h.connect(1);
  let c = await h.state(1);
  const enable = flag => h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: c.bindingId, autoPolicy: { autoRead: true, autoTasks: flag, autoInsert: true, autoSend: true } });
  await enable(true); c = await h.state(1);
  const execute = (id, command, args) => h.send({ type: 'EXECUTE_TOOL', context: c, isAuto: true, call: { id, tool: 'run_command', args: { command, args } } }, h.sender(1));
  for (const [command, args] of [['npm', ['run', 'build']], ['pytest', ['-q']], ['go', ['test', './...']], ['./gradlew', ['build']]]) {
    assert.equal((await execute(command.replace(/\W/g, ''), command, args)).ok, true, command);
    assert.equal(h.calls.at(-1).body.isAuto, true);
  }
  for (const [command, args] of [['npm', ['install']], ['node', ['test.js']], ['git', ['rm', 'file']]]) assert.equal((await execute('blocked_' + command, command, args)).ok, false);
  await enable(false); assert.equal((await execute('revoked', 'npm', ['run', 'build'])).ok, false);
  await enable(true); h.health.toolchains = []; await h.connect(1); c = await h.state(1); await enable(true);
  assert.equal((await execute('no_chain', 'npm', ['run', 'build'])).ok, false);
});

test('lost execution response is recovered by lookup without dispatching the mutation again', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1); let executions = 0;
  h.intercept(async url => {
    if (url.endsWith('/execute')) { executions++; throw new Error('connection dropped'); }
    if (url.endsWith('/result')) return { ok: true, found: true, result: { ok: true, output: 'already completed' } };
  });
  const result = await h.send({ type: 'EXECUTE_TOOL', context, call: { id: 'recover', tool: 'list_files', args: {} } }, h.sender(1));
  assert.equal(result.output, 'already completed'); assert.equal(executions, 1);
});
test('server restart during recovery fails closed instead of repeating an execution', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1); let executions = 0;
  h.intercept(async url => { if (url.endsWith('/execute')) { executions++; h.health.serverId = 'restarted'; throw new Error('lost'); } });
  const result = await h.send({ type: 'EXECUTE_TOOL', context, call: { id: 'restart', tool: 'list_files', args: {} } }, h.sender(1));
  assert.equal(result.uncertain, true); assert.equal(executions, 1); assert.match(result.error, /Sesi server berubah/);
});

test('unknown result after transport loss reuses the exact ID on the same server only', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1); let executions = 0;
  h.intercept(async (url, body) => {
    if (url.endsWith('/execute')) { assert.equal(body.context.requestId, 'same-request'); if (++executions === 1) throw new Error('not received'); return { ok: true, output: 'received once' }; }
    if (url.endsWith('/result')) return { ok: false, notFound: true };
  });
  const result = await h.send({ type: 'EXECUTE_TOOL', context, call: { id: 'same-request', tool: 'list_files', args: {} } }, h.sender(1));
  assert.equal(result.ok, true); assert.equal(executions, 2);
});
test('unsupported lookup endpoint preserves uncertainty and does not replay', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1); let executions = 0;
  h.intercept(async url => {
    if (url.endsWith('/execute')) { executions++; throw new Error('lost'); }
    if (url.endsWith('/result')) return { ok: false, error: 'Endpoint tidak ditemukan.' };
  });
  const result = await h.send({ type: 'EXECUTE_TOOL', context, call: { id: 'old-server', tool: 'list_files', args: {} } }, h.sender(1));
  assert.equal(result.uncertain, true); assert.equal(executions, 1);
});

test('worker allows automatic add/commit only with both Git Write and routine automation', async () => {
  const h = harness(); await h.connect(1); let c = await h.state(1);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: c.bindingId, autoPolicy: { autoTasks: true } });
  const execute = (id, args) => h.send({ type: 'EXECUTE_TOOL', context: c, isAuto: true, call: { id, tool: 'run_command', args: { command: 'git', args } } }, h.sender(1));
  assert.equal((await execute('no-write', ['add', 'file.txt'])).ok, false);
  h.health.allowGitWrite = true; await h.connect(1); c = await h.state(1);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: c.bindingId, autoPolicy: { autoTasks: true } });
  assert.equal((await execute('add', ['add', 'file.txt'])).ok, true);
  assert.equal((await execute('commit', ['commit', '-m', 'local change'])).ok, true);
  assert.equal((await execute('rm', ['rm', 'file.txt'])).ok, false);
});

test('skills catalog uses authenticated bound context; skill reads obey Auto-Read and revocation', async () => {
  const h = harness(); h.health.skills = true; await h.connect(1); const context = await h.state(1);
  h.intercept((url) => url.endsWith('/skills') ? { ok: true, skills: [], total: 0 } : null);
  assert.equal((await h.send({ type: 'GET_SKILLS', context }, h.sender(1))).total, 0);
  assert.equal((await h.send({ type: 'GET_SKILLS', context: { ...context, bindingId: 'other' } }, h.sender(1))).ok, false);
  const call = { id: 'skill-read', tool: 'read_skill', args: { skillId: 'skill-' + '1'.repeat(24) } };
  assert.equal((await h.send({ type: 'EXECUTE_TOOL', context, call, isAuto: true }, h.sender(1))).ok, false);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: context.bindingId, autoPolicy: { autoRead: true } });
  assert.equal((await h.send({ type: 'EXECUTE_TOOL', context, call, isAuto: true }, h.sender(1))).ok, true);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: context.bindingId, autoPolicy: {} });
  assert.equal((await h.send({ type: 'EXECUTE_TOOL', context, call: { ...call, id: 'revoked-skill' }, isAuto: true }, h.sender(1))).ok, false);
});

test('progress reads/reports are bound to workspace, respect edit permission and forward cursor', async () => {
  const h = harness(); h.health.progress = true; await h.connect(1); const context = await h.state(1);
  const cursor = { epoch: 'epoch', revision: 2 };
  h.intercept(url => url.endsWith('/progress') ? { ok: true, cursor, changed: true } : null);
  assert.equal((await h.send({ type: 'GET_PROGRESS', context }, h.sender(1))).cursor.revision, 2);
  assert.equal((await h.send({ type: 'REPORT_PROGRESS', context, args: { summary: 'report', baseCursor: cursor } }, h.sender(1))).ok, false);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: context.bindingId, autoPolicy: { autoEdit: true } });
  assert.equal((await h.send({ type: 'REPORT_PROGRESS', context, args: { summary: 'report', baseCursor: cursor } }, h.sender(1))).ok, true);
  assert.equal((await h.send({ type: 'GET_PROGRESS', context: { ...context, workspaceId: 'other' } }, h.sender(1))).ok, false);
  const call = { id: 'progress-write', tool: 'write_file', args: { filePath: 'a.txt', content: 'a', expectedHash: 'missing' } };
  await h.send({ type: 'EXECUTE_TOOL', context, call, progressCursor: cursor }, h.sender(1));
  assert.equal(h.calls.at(-1).body.progressCursor.revision, 2);
});


test('delivery diagnostics are context scoped and strip payloads before storage or forwarding', async () => {
  const h = harness(); await h.connect(1); const context = await h.state(1);
  assert.equal((await h.send({ type: 'REPORT_DELIVERY_DIAGNOSTIC', context, diagnostic: { strategy: 'native', mismatch: 4, text: 'PRIVATE_BODY', token: 'PRIVATE_TOKEN' } }, h.sender(1))).ok, true);
  assert.equal(h.calls.at(-1).url.endsWith('/diagnostics/delivery'), true);
  assert.doesNotMatch(JSON.stringify(h.calls.at(-1).body), /PRIVATE_BODY|PRIVATE_TOKEN/);
  await h.send({ type: 'SAVE_HISTORY', context, seen: [], logs: [] }, h.sender(1));
  const saved = await h.send({ type: 'GET_HISTORY', context }, h.sender(1));
  assert.equal(saved.history.deliveryDiagnostic.strategy, 'native');
  assert.equal(saved.history.deliveryDiagnostic.mismatch, 4);
  assert.doesNotMatch(JSON.stringify(saved.history), /PRIVATE_BODY|PRIVATE_TOKEN/);
  assert.equal((await h.send({ type: 'REPORT_DELIVERY_DIAGNOSTIC', context: { ...context, bindingId: 'stale' }, diagnostic: {} }, h.sender(1))).ok, false);
});

test('multi-segment provider chat routes keep persistent IDs while new chats stay document-scoped', async () => {
  const h = harness();
  h.tabs[10] = { id: 10, url: 'https://gemini.google.com/u/1/app/chat-abc' };
  h.tabs[11] = { id: 11, url: 'https://gemini.google.com/u/1/app' };
  h.tabs[12] = { id: 12, url: 'https://gemini.google.com/gem/my-gem/chat-xyz' };
  h.tabs[13] = { id: 13, url: 'https://chatgpt.com/g/g-custom/c/thread-99' };
  h.tabs[14] = { id: 14, url: 'https://chatgpt.com/g/g-custom' };
  for (const id of [10, 11, 12, 13, 14]) await h.connect(id);
  assert.equal((await h.state(10)).conversationId, '/u/1/app/chat-abc');
  assert.equal((await h.state(11)).conversationId, '/u/1/app#doc-11');
  assert.equal((await h.state(12)).conversationId, '/gem/my-gem/chat-xyz');
  assert.equal((await h.state(13)).conversationId, '/g/g-custom/c/thread-99');
  assert.equal((await h.state(14)).conversationId, '/g/g-custom#doc-14');
});

function persistentHarness(localBacking = {}, nativeHook = null) {
  let sessionStorage = {}, listener, transportHook;
  const tabs = { 1: { id: 1, url: 'https://gemini.google.com/app/one' } };
  const calls = [], ext = 'a'.repeat(32), popup = { id: ext, url: `chrome-extension://${ext}/popup.html` };
  const health = { ok: true, protocolVersion: 2, workspace: 'demo', workspaceId: 'workspace', serverId: 'server', profile: 'strict', toolchains: [], allowedCommands: ['git', 'ls'] };
  const chrome = {
    runtime: {
      id: ext, getURL: p => `chrome-extension://${ext}/${p}`, onMessage: { addListener: fn => { listener = fn; } },
      sendNativeMessage: async (host, payload) => {
        if (nativeHook) return nativeHook(host, payload);
        throw new Error('Specified native messaging host not found.');
      },
    },
    storage: {
      session: { setAccessLevel: async () => {}, get: async key => structuredClone({ [key]: sessionStorage[key] }), set: async data => { Object.assign(sessionStorage, structuredClone(data)); } },
      local: { get: async key => structuredClone({ [key]: localBacking[key] }), set: async data => { Object.assign(localBacking, structuredClone(data)); } },
    },
    tabs: { get: async id => structuredClone(tabs[id]), query: async () => Object.values(tabs), sendMessage: async () => {}, onRemoved: { addListener: () => {} } },
  };
  const ctx = vm.createContext({ chrome, crypto, console, URL, AbortController, setTimeout, clearTimeout, fetch: async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (transportHook) { const intercepted = await transportHook(url, JSON.parse(init.body)); if (intercepted) return { ok: true, json: async () => intercepted }; }
    return { ok: true, json: async () => url.endsWith('/health') ? structuredClone(health) : { ok: true, running: true, output: 'stream-ok' } };
  } });
  ctx.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(new URL(`../extension/${file}`, import.meta.url), 'utf8'), ctx));
  vm.runInContext(fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'), ctx);
  const sender = id => ({ id: ext, frameId: 0, tab: tabs[id], documentId: `doc-${id}`, origin: new URL(tabs[id].url).origin, url: tabs[id].url });
  const send = (message, from = popup) => new Promise(resolve => listener(message, from, resolve));
  const connect = id => send({ type: 'CONNECT_SESSION', port: 43110, token: 'b'.repeat(64), bindTabId: id });
  const state = async id => (await send({ type: 'GET_TAB_STATE' }, sender(id))).state;
  return { send, sender, connect, state, calls, popup, localBacking, intercept: fn => { transportHook = fn; } };
}

test('histories and notes persist across session restarts in storage.local without storing secrets, and wipe clears them', async () => {
  const localBacking = {};
  let h = persistentHarness(localBacking);
  await h.connect(1);
  let c = await h.state(1);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: c.bindingId, autoPolicy: { autoRead: true, autoEdit: true } });
  const saved = await h.send({ type: 'SAVE_HISTORY', context: c, seen: [['id1', 'sig1']], logs: [{ call: { id: 'id1', tool: 'read_file', args: { filePath: 'a.js' } }, status: 'SENT' }], notes: 'keep note across restart' }, h.sender(1));
  assert.equal(saved.ok, true);
  assert.doesNotMatch(JSON.stringify(localBacking), /bbbbbbbb|autoPolicy|autoEdit|sessions|bindings/);

  // Simulate Chrome restart: empty session storage, same chrome.storage.local backing
  h = persistentHarness(localBacking);
  await h.connect(1);
  c = await h.state(1);
  assert.equal(c.autoPolicy.autoRead, false, 'restart must reset Auto-Allow to manual');
  const restored = await h.send({ type: 'GET_HISTORY', context: c }, h.sender(1));
  assert.equal(restored.history.notes, 'keep note across restart');
  assert.equal(restored.history.logs.length, 1);

  // Wipe clears persisted local history as well
  await h.send({ type: 'WIPE_SESSION', port: 'ALL' });
  h = persistentHarness(localBacking);
  await h.connect(1);
  const wiped = await h.send({ type: 'GET_HISTORY', context: await h.state(1) }, h.sender(1));
  assert.equal(wiped.history.notes, '');
  assert.equal(wiped.history.logs.length, 0);
});

test('background streams command tail, refuses auto delete_file, and supports native launch without leaking tokens', async () => {
  const localBacking = {};
  const h = persistentHarness(localBacking, async (host, payload) => {
    assert.equal(host, 'com.zerotrustbridge.host');
    assert.equal(payload.action, 'launch');
    return { ok: true, port: 43111, token: 'c'.repeat(64), workspace: 'demo' };
  });
  const launched = await h.send({ type: 'LAUNCH_NATIVE', workspacePath: '/tmp/demo', bindTabId: 1 });
  assert.equal(launched.ok, true);
  assert.equal(launched.port, 43111);
  assert.doesNotMatch(JSON.stringify(launched), /cccccccc/);

  const c = await h.state(1);
  assert.doesNotMatch(JSON.stringify(c), /cccccccc/);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: c.bindingId, autoPolicy: { autoRead: true, autoEdit: true } });
  const delAuto = await h.send({ type: 'EXECUTE_TOOL', context: c, isAuto: true, call: { id: 'del-1', tool: 'delete_file', args: { filePath: 'a.js', expectedHash: 'h' } } }, h.sender(1));
  assert.equal(delAuto.ok, false);

  const stream = await h.send({ type: 'GET_COMMAND_STREAM', context: c, requestId: 'cmd-1' }, h.sender(1));
  assert.equal(stream.ok, true);
  assert.equal(stream.output, 'stream-ok');
  assert.equal(h.calls.at(-1).url.endsWith('/command-output'), true);

  h.intercept(async (url, body) => {
    if (url.endsWith('/bootstrap')) return { ok: true, workspace: 'demo', branch: 'mcpkit', topEntries: ['README.md'], dirtyCount: 1 };
    if (url.endsWith('/config')) return { ...h.calls, ok: true, workspace: 'demo', workspaceId: 'workspace', serverId: 'server', profile: 'strict', toolchains: [], commandTimeout: body.commandTimeout };
    return null;
  });
  const boot = await h.send({ type: 'GET_BOOTSTRAP', context: c }, h.sender(1));
  assert.equal(boot.ok, true);
  assert.equal(boot.branch, 'mcpkit');

  const cfg = await h.send({ type: 'UPDATE_CONFIG', port: 43111, commandTimeout: 120000 });
  assert.equal(cfg.commandTimeout, 120000);

  const localStop = persistentHarness({}, async (host, payload) => {
    assert.equal(host, 'com.zerotrustbridge.host');
    if (payload.action === 'ping') return { ok: true, name: host, version: '2.8.2', platform: 'linux' };
    if (payload.action === 'launch') {
      assert.equal(payload.dockerImage, 'node:22-alpine');
      return { ok: true, port: 43112, token: 'd'.repeat(64), workspace: 'demo' };
    }
    return { ok: true, stopped: true, pid: 99999 };
  });
  const ping = await localStop.send({ type: 'PING_NATIVE' });
  assert.equal(ping.ok, true);
  assert.equal(ping.version, '2.8.2');
  await localStop.send({ type: 'LAUNCH_NATIVE', workspacePath: '/tmp/demo', dockerImage: 'node:22-alpine', bindTabId: 1 });
  const stopped = await localStop.send({ type: 'STOP_NATIVE', port: 43112 });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, true);
  assert.equal((await localStop.state(1)).bound, false);

  const live = harness();
  await live.connect(1);
  assert.equal((await live.state(1)).serverOnline, true);
  live.intercept(async url => url.endsWith('/health') ? { ok: false, error: 'Koneksi ke server lokal gagal.' } : null);
  const offlineRes = await live.send({ type: 'GET_TAB_STATE', checkHealth: true }, live.sender(1));
  assert.equal(offlineRes.state.serverOnline, false);
  assert.match(offlineRes.state.serverError, /gagal/);
});

test('ROTATE_TAB creates a bound new tab, claims handoff once, and only closes source tab on COMPLETE_ROTATION', async () => {
  const h = harness();
  await h.connect(1);
  const oldState = await h.state(1);
  await h.send({ type: 'UPDATE_AUTO_POLICY', tabId: 1, bindingId: oldState.bindingId, autoPolicy: { autoRead: true, autoSend: true } });
  const activeState = await h.state(1);

  const rotated = await h.send({ type: 'ROTATE_TAB', context: activeState, handoffText: 'Handoff compact payload', autoSend: true }, h.sender(1));
  assert.equal(rotated.ok, true);
  const newId = rotated.newTabId;
  assert.equal(h.removedTabs.length, 0, 'old tab must remain open until COMPLETE_ROTATION');
  assert.equal(h.tabs[newId].url, 'https://gemini.google.com/app');

  const newState = await h.state(newId);
  assert.equal(newState.bound, true);
  assert.equal(newState.port, 43110);
  assert.equal(newState.autoPolicy.autoRead, true);
  assert.equal(newState.autoPolicy.autoSend, true);

  const claimed = await h.send({ type: 'CLAIM_ROTATION', context: newState }, h.sender(newId));
  assert.equal(claimed.ok, true);
  assert.equal(claimed.rotation.sourceTabId, 1);
  assert.equal(claimed.rotation.handoffText, 'Handoff compact payload');

  const secondClaim = await h.send({ type: 'CLAIM_ROTATION', context: newState }, h.sender(newId));
  assert.equal(secondClaim.rotation, null, 'rotation payload should be consumed once');

  const completed = await h.send({ type: 'COMPLETE_ROTATION', context: newState, sourceTabId: 1 }, h.sender(newId));
  assert.equal(completed.ok, true);
  assert.equal(completed.closed, true);
  assert.deepEqual(h.removedTabs, [1]);
});

