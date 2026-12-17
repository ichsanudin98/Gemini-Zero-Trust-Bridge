// Test-only Chrome API. The real popup HTML/JS is served without source duplication.
(() => {
  const scenario = new URL(location.href).searchParams.get('scenario');
  const calls = [], session = { port: 43110, workspace: 'vokabrik', online: scenario !== 'offline', profile: 'strict', toolchains: [], allowedCommands: ['git', 'ls'], dockerMode: false, allowGitWrite: false, commandTimeout: 30000 };
  if (scenario === 'legacy') { delete session.toolchains; delete session.commandTimeout; }
  const state = { ok: true, sessions: scenario === 'empty' ? {} : { 43110: session }, boundPort: ['empty', 'unbound'].includes(scenario) ? null : 43110,
    bindingId: 'fixture-binding', autoPolicy: { autoRead: false, autoEdit: false, autoInsert: true, autoSend: false, maxSteps: 0 },
    loopStatus: { paused: scenario === 'paused', reason: scenario === 'paused' ? 'Draft belum kosong.' : '' } };
  let failure = null;
  globalThis.chrome = {
    storage: { local: { get: async key => ({ [key]: structuredClone(parent.popupAppearanceFixture?.[key]) }), set: async data => { parent.popupAppearanceFixture = { ...parent.popupAppearanceFixture, ...structuredClone(data) }; } } },
    tabs: { query: async () => [{ id: 1, url: scenario === 'unsupported' ? 'https://example.com/' : 'https://gemini.google.com/app/popup-test' }] },
    runtime: { id: 'a'.repeat(32), sendMessage: async message => {
      calls.push(structuredClone(message));
      await new Promise(resolve => setTimeout(resolve, 20));
      if (message.type === 'GET_POPUP_STATE') return structuredClone(state);
      if (failure) return { ok: false, error: failure };
      if (message.type === 'UPDATE_AUTO_POLICY') { state.autoPolicy = message.autoPolicy; state.loopStatus = { paused: false, reason: '' }; }
      if (message.type === 'UPDATE_CONFIG') {
        if (message.toolchains !== undefined) {
          state.sessions[message.port].toolchains = message.toolchains;
          state.sessions[message.port].allowedCommands = ['git', 'ls', ...message.toolchains.flatMap(name => ({ node: ['npm', 'npx', 'node', 'pnpm', 'yarn', 'bun'], python: ['python3', 'pytest', 'uv', 'ruff'], go: ['go'], gradle: ['./gradlew'], rust: ['cargo'] })[name] || [])];
        }
        if (message.allowGitWrite !== undefined) state.sessions[message.port].allowGitWrite = message.allowGitWrite;
        if (message.commandTimeout !== undefined) state.sessions[message.port].commandTimeout = message.commandTimeout;
      }
      if (message.type === 'PING_NATIVE') return { ok: true, name: 'com.zerotrustbridge.host', version: '2.8.2', platform: 'linux' };
      if (message.type === 'BIND_TAB') { state.boundPort = message.port; state.autoPolicy = { autoRead: false, autoEdit: false, autoInsert: true, autoSend: false, maxSteps: 0 }; }
      if (message.type === 'CONNECT_SESSION') { state.sessions[message.port] = { ...session, port: message.port, online: true, toolchains: [] }; state.boundPort = message.bindTabId ? message.port : null; }
      if (message.type === 'WIPE_SESSION' || message.type === 'STOP_NATIVE') {
        if (message.port === 'ALL') { state.sessions = {}; state.boundPort = null; }
        else { delete state.sessions[message.port]; if (String(state.boundPort) === String(message.port)) state.boundPort = null; }
      }
      return { ok: true };
    } },
  };
  globalThis.popupFixture = { calls, state, fail(value) { failure = value; } };
})();
