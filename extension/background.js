importScripts('providers/registry.js', 'core/protocol.js', 'core/command-policy.js', 'core/automation.js');
chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

const STORE = 'bridgeV2';
const HISTORY_STORE = 'bridgeHistoryV1';
const NATIVE_HOST = 'com.zerotrustbridge.host';
let storeTail = Promise.resolve();
const emptyStore = () => ({ sessions: {}, bindings: {}, histories: {}, budgets: {}, rotations: {} });
async function getStore() { return (await chrome.storage.session.get(STORE))[STORE] || emptyStore(); }
async function getLocalHistories() {
  if (!chrome.storage?.local) return {};
  try { return (await chrome.storage.local.get(HISTORY_STORE))[HISTORY_STORE] || {}; }
  catch { return {}; }
}
async function saveLocalHistories(histories) {
  if (!chrome.storage?.local) return;
  try {
    const entries = Object.entries(histories || {}).sort((a, b) => (b[1]?.updated || 0) - (a[1]?.updated || 0)).slice(0, 8);
    await chrome.storage.local.set({ [HISTORY_STORE]: Object.fromEntries(entries) });
  } catch { /* Local storage optional in session-only tests. */ }
}
function updateStore(change) {
  const result = storeTail.then(async () => {
    const store = await getStore();
    const value = await change(store);
    await chrome.storage.session.set({ [STORE]: store });
    return value;
  });
  storeTail = result.catch(() => {});
  return result;
}
async function callServer(session, route, body = {}) {
  const controller = new AbortController();
  const execTimeout = Math.max(40000, (Number(session.commandTimeout) || 30000) + 15000);
  const timer = setTimeout(() => controller.abort(), route === '/execute' ? execTimeout : route === '/health' ? 3000 : 8000);
  try {
    const res = await fetch(`http://127.0.0.1:${session.port}${route}`, { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, body: JSON.stringify(body) });
    const data = await res.json();
    return { ...data, ok: Boolean(res.ok && data.ok) };
  } catch (err) { return { ok: false, uncertain: route === '/execute', transportError: true, error: `Server :${session.port}: ${err.name === 'AbortError' ? 'timeout; periksa hasil dengan ID yang sama' : err.message}` }; }
  finally { clearTimeout(timer); }
}
function conversation(sender, url) {
  const provider = ZT.providerFor(url);
  if (!provider) throw new Error('Provider tidak didukung.');
  const pathname = new URL(url).pathname;
  const existing = /^\/(c|chat)\/[^/]+/.test(pathname)
    || /^\/g\/[^/]+\/c\/[^/]+/.test(pathname)
    || /^(?:\/u\/\d+)?\/app\/[^/]+/.test(pathname)
    || /^(?:\/u\/\d+)?\/gem\/[^/]+\/[^/]+/.test(pathname);
  return { provider: provider.id, path: pathname, conversationId: existing ? pathname : `${pathname}#${sender.documentId || sender.tab.id}` };
}
function stateFor(store, sender, url) {
  const conv = conversation(sender, url), binding = store.bindings[String(sender.tab.id)], s = binding && store.sessions[binding.port];
  return { ...conv, bound: Boolean(s), ...(s ? { port: s.port, workspace: s.workspace, workspaceId: s.workspaceId, serverId: s.serverId,
    serverOnline: s.online !== false, ...(s.lastError ? { serverError: s.lastError } : {}),
    progress: Boolean(s.progress), skills: Boolean(s.skills), profile: s.profile, toolchains: s.toolchains, allowGitWrite: s.allowGitWrite, restoredConfig: Boolean(s.restoredConfig), dockerMode: s.dockerMode, bindingId: binding.id } : {}),
    autoPolicy: binding?.policy || ZT.defaultPolicy(), policyRevision: binding?.policyRevision || null };
}
function scope(context) { return `${context.workspaceId}:${context.provider}:${context.conversationId}`; }
function matches(a, b) { return ['bindingId', 'workspaceId', 'serverId', 'provider', 'conversationId', 'path'].every(key => a?.[key] === b?.[key]); }
async function tabContext(sender, incoming) {
  const tab = await chrome.tabs.get(sender.tab.id);
  if (new URL(tab.url).origin !== sender.origin) throw new Error('Tab berpindah provider.');
  const store = await getStore(), state = stateFor(store, sender, tab.url);
  if (!state.bound || !matches(state, incoming)) throw new Error('Binding/workspace/percakapan berubah. Antrean lama dibatalkan.');
  return { store, state, session: store.sessions[state.port] };
}
async function notifyTab(tabId) {
  try {
    // Content script fetches its own state; sender.documentId remains authoritative for new chats.
    await chrome.tabs.sendMessage(Number(tabId), { type: 'BRIDGE_STATE_CHANGED' });
  } catch { /* Tab closed or extension not mounted. */ }
}
async function notifyAll() {
  const tabs = await chrome.tabs.query({ url: ZT.providerInfo.map(p => `${p.origin}/*`) });
  await Promise.all(tabs.map(t => notifyTab(t.id)));
}
async function connectSession(rawPort, rawToken, bindTabId) {
  const port = Number(rawPort), token = String(rawToken || '').trim();
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Port atau token tidak valid.');
  if (bindTabId) { const tab = await chrome.tabs.get(Number(bindTabId)); if (!ZT.providerFor(tab.url)) throw new Error('Tab bukan provider yang didukung.'); }
  const session = { port, token }, health = await callServer(session, '/health');
  if (!health.ok || health.protocolVersion !== 2) throw new Error(health.error || 'Server harus versi 2. Restart server yang telah diperbarui.');
  await updateStore(store => {
    // A new token/server instance invalidates every old tab binding, including its Auto-Allow.
    if (store.sessions[port]?.serverId !== health.serverId) {
      for (const [id, b] of Object.entries(store.bindings)) if (b.port === port) delete store.bindings[id];
    }
    store.sessions[port] = { ...session, ...health, online: true };
    if (bindTabId) store.bindings[bindTabId] = { port, id: crypto.randomUUID(), policy: ZT.defaultPolicy() };
  });
  await notifyAll();
  return { ok: true, workspace: health.workspace, port };
}
chrome.tabs.onRemoved.addListener(tabId => updateStore(store => {
  const old = store.bindings[tabId]; delete store.bindings[tabId];
  if (store.rotations) delete store.rotations[tabId];
  if (old) for (const key of Object.keys(store.budgets)) if (key.startsWith(`${old.id}:`)) delete store.budgets[key];
}).catch(() => {}));

async function handle(msg, sender) {
  if (!msg || typeof msg.type !== 'string') throw new Error('Pesan tidak valid.');
  const popup = sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL('popup.html');
  const content = sender.id === chrome.runtime.id && sender.frameId === 0 && sender.tab?.id && ZT.providerInfo.some(p => p.origin === sender.origin);
  if (!popup && !content) throw new Error('Pengirim tidak diizinkan.');
  const popupTypes = new Set(['GET_POPUP_STATE', 'CONNECT_SESSION', 'PING_NATIVE', 'LAUNCH_NATIVE', 'STOP_NATIVE', 'BIND_TAB', 'WIPE_SESSION', 'UPDATE_CONFIG', 'UPDATE_AUTO_POLICY']);
  if (popupTypes.has(msg.type) && !popup) throw new Error('Pengaturan hanya dari popup ekstensi.');
  if (!popupTypes.has(msg.type) && !content) throw new Error('Pesan hanya dari tab provider.');

  const lastHealthProbe = Object.create(null);
  async function probeSessionHealth(s) {
    lastHealthProbe[s.port] = Date.now();
    const health = await callServer(s, '/health');
    let flipped = false;
    await updateStore(store => {
      const current = store.sessions[s.port];
      if (!current || current.token !== s.token) return;
      const same = Boolean(health.ok && health.protocolVersion === 2 && health.serverId === current.serverId && health.workspaceId === current.workspaceId);
      if (Boolean(current.online !== false) !== same) flipped = true;
      store.sessions[s.port] = { ...current, ...(same ? health : {}), online: same, lastError: same ? null : health.error || 'Server offline atau sesi berubah; hubungkan ulang.' };
    });
    return flipped;
  }
  if (msg.type === 'GET_POPUP_STATE') {
    const snapshot = await getStore();
    await Promise.all(Object.values(snapshot.sessions).map(probeSessionHealth));
    const store = await getStore();
    const sessions = Object.fromEntries(Object.entries(store.sessions).map(([p, s]) => { const { token, ...safe } = s; return [p, safe]; }));
    const binding = store.bindings[String(msg.activeTabId)];
    let loopStatus = null;
    if (binding) try { loopStatus = await chrome.tabs.sendMessage(Number(msg.activeTabId), { type: 'GET_LOOP_STATUS' }); } catch { /* tab needs reload */ }
    return { ok: true, loopStatus, sessions, boundPort: binding?.port || null, autoPolicy: binding?.policy || ZT.defaultPolicy(), bindingId: binding?.id || null };
  }
  const nativeError = err => {
    const text = String(err?.message || err || '');
    if (/not found|forbidden|native messaging/i.test(text)) {
      return `Native host belum terpasang. Jalankan di terminal repo: node server/native-host.mjs --install --ext-id ${chrome.runtime.id}`;
    }
    return text || 'Gagal menghubungi launcher lokal.';
  };
  if (msg.type === 'CONNECT_SESSION') return connectSession(msg.port, msg.token, msg.bindTabId);
  if (msg.type === 'PING_NATIVE') {
    if (typeof chrome.runtime?.sendNativeMessage !== 'function') throw new Error('Native messaging belum tersedia di browser ini.');
    try {
      const res = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { action: 'ping', extensionId: chrome.runtime.id });
      if (!res?.ok) throw new Error(res?.error || 'Native host tidak merespons.');
      return res;
    } catch (err) {
      throw new Error(nativeError(err));
    }
  }
  if (msg.type === 'LAUNCH_NATIVE') {
    if (typeof msg.workspacePath !== 'string' || !msg.workspacePath.trim()) throw new Error('Path workspace wajib diisi.');
    if (typeof chrome.runtime?.sendNativeMessage !== 'function') throw new Error('Native messaging belum tersedia di browser ini.');
    let launched;
    try {
      launched = await chrome.runtime.sendNativeMessage(NATIVE_HOST, {
        action: 'launch',
        workspacePath: msg.workspacePath.trim(),
        ...(msg.port ? { port: Number(msg.port) } : {}),
        ...(typeof msg.dockerImage === 'string' && msg.dockerImage.trim() ? { dockerImage: msg.dockerImage.trim() } : {}),
        extensionId: chrome.runtime.id,
      });
    } catch (err) {
      throw new Error(nativeError(err));
    }
    if (!launched?.ok) throw new Error(launched?.error || 'Launcher lokal gagal menyalakan server.');
    return connectSession(launched.port, launched.token, msg.bindTabId);
  }
  if (msg.type === 'BIND_TAB') {
    const tabId = Number(msg.tabId), tab = await chrome.tabs.get(tabId);
    if (!ZT.providerFor(tab.url)) throw new Error('Tab bukan provider yang didukung.');
    await updateStore(store => {
      if (!msg.port) delete store.bindings[tabId];
      else {
        const port = Number(msg.port);
        if (!store.sessions[port]) throw new Error('Sesi workspace tidak ditemukan.');
        store.bindings[tabId] = { port, id: crypto.randomUUID(), policy: ZT.defaultPolicy() };
      }
    });
    await notifyTab(tabId); return { ok: true };
  }
  async function clearSessionData(port) {
    let wipedWorkspaceId = null;
    await updateStore(store => {
      if (port === 'ALL') Object.assign(store, emptyStore());
      else {
        wipedWorkspaceId = store.sessions[port]?.workspaceId;
        delete store.sessions[port];
        for (const [id, b] of Object.entries(store.bindings)) if (String(b.port) === String(port)) delete store.bindings[id];
        for (const key of Object.keys(store.histories)) if (key.startsWith(`${wipedWorkspaceId}:`)) delete store.histories[key];
      }
    });
    if (port === 'ALL') await saveLocalHistories({});
    else if (wipedWorkspaceId) {
      const local = await getLocalHistories();
      for (const key of Object.keys(local)) if (key.startsWith(`${wipedWorkspaceId}:`)) delete local[key];
      await saveLocalHistories(local);
    }
  }
  if (msg.type === 'STOP_NATIVE') {
    const port = Number(msg.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port server tidak valid.');
    let stopped;
    try {
      stopped = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { action: 'stop', port, extensionId: chrome.runtime.id });
    } catch (err) {
      const text = String(err?.message || err || '');
      if (/not found|forbidden|native messaging/i.test(text)) {
        throw new Error(`Native host belum terpasang. Jalankan di terminal repo: node server/native-host.mjs --install --ext-id ${chrome.runtime.id}`);
      }
      throw new Error(text || 'Gagal menghentikan server lokal.');
    }
    if (!stopped?.ok) throw new Error(stopped?.error || 'Gagal menghentikan server lokal.');
    await clearSessionData(port);
    await notifyAll();
    return { ok: true, stopped: Boolean(stopped.stopped), pid: stopped.pid || null };
  }
  if (msg.type === 'WIPE_SESSION') {
    await clearSessionData(msg.port);
    await notifyAll(); return { ok: true };
  }
  if (msg.type === 'UPDATE_CONFIG') {
    const s = (await getStore()).sessions[msg.port]; if (!s) throw new Error('Sesi tidak ditemukan.');
    if (msg.toolchains !== undefined && !Array.isArray(s.toolchains)) throw new Error('Restart server untuk memakai pilihan toolchain, lalu hubungkan kembali.');
    const payload = { profile: msg.profile, toolchains: msg.toolchains, allowGitWrite: msg.allowGitWrite };
    if (msg.commandTimeout !== undefined) payload.commandTimeout = msg.commandTimeout;
    const result = await callServer(s, '/config', payload);
    if (result.ok && result.serverId === s.serverId) await updateStore(store => {
      if (store.sessions[msg.port]?.serverId === s.serverId) Object.assign(store.sessions[msg.port], result);
    });
    await notifyAll(); return result;
  }
  if (msg.type === 'UPDATE_AUTO_POLICY') {
    const policy = ZT.normalizePolicy(msg.autoPolicy);
    await updateStore(store => {
      const b = store.bindings[msg.tabId];
      if (!b || b.id !== msg.bindingId) throw new Error('Binding berubah; buka ulang popup.');
      b.policy = policy; b.policyRevision = crypto.randomUUID();
      for (const key of Object.keys(store.budgets)) if (key.startsWith(`${b.id}:`)) delete store.budgets[key];
    });
    await notifyTab(msg.tabId); return { ok: true, autoPolicy: policy };
  }
  if (msg.type === 'GET_TAB_STATE') {
    const tab = await chrome.tabs.get(sender.tab.id);
    if (new URL(tab.url).origin !== sender.origin) throw new Error('Provider berubah.');
    let store = await getStore();
    if (msg.checkHealth) {
      const binding = store.bindings[String(sender.tab.id)], s = binding && store.sessions[binding.port];
      if (s && Date.now() - (lastHealthProbe[s.port] || 0) >= 8000) {
        await probeSessionHealth(s);
        store = await getStore();
      }
    }
    return { ok: true, state: stateFor(store, sender, tab.url) };
  }
  if (msg.type === 'SET_TAB_ATTENTION') {
    if (!sender.tab?.id) return { ok: true };
    const level = msg.level === 'error' ? 'error' : msg.level === 'warn' ? 'warn' : '';
    try {
      await chrome.action.setBadgeText({ tabId: sender.tab.id, text: level ? '!' : '' });
      if (level) await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: level === 'error' ? '#c94a4a' : '#d9822b' });
    } catch { /* Badge API optional in headless or restricted contexts. */ }
    return { ok: true };
  }
  const { state, session } = await tabContext(sender, msg.context);
  if (msg.type === 'DISABLE_AUTO_EMERGENCY') {
    await updateStore(store => {
      const b = store.bindings[sender.tab.id]; if (b?.id === state.bindingId) b.policy = ZT.offPolicy();
    });
    await notifyTab(sender.tab.id); return { ok: true };
  }
  if (msg.type === 'RESET_AUTO_STEPS') {
    await updateStore(store => { delete store.budgets[`${state.bindingId}:${state.conversationId}`]; });
    return { ok: true };
  }
  if (msg.type === 'REPORT_DELIVERY_DIAGNOSTIC') {
    const diagnostic = ZT.cleanDeliveryDiagnostic(msg.diagnostic);
    await updateStore(store => { const history = store.histories[scope(state)] ||= {}; history.deliveryDiagnostic = diagnostic; });
    try { return await callServer(session, '/diagnostics/delivery', { diagnostic,
      context: { workspaceId: state.workspaceId, serverId: state.serverId, provider: state.provider, conversationId: state.conversationId, requestId: crypto.randomUUID() } }); }
    catch { return { ok: true, localOnly: true }; }
  }
  if (msg.type === 'GET_PROGRESS' || msg.type === 'REPORT_PROGRESS') {
    if (!session.progress) return { ok: true, supported: false };
    if (msg.type === 'REPORT_PROGRESS' && !state.autoPolicy.autoEdit) throw new Error('Pembaruan progres otomatis belum diizinkan.');
    const result = await callServer(session, msg.type === 'GET_PROGRESS' ? '/progress' : '/progress/report', {
      sinceCursor: msg.sinceCursor, args: msg.args,
      context: { workspaceId: state.workspaceId, serverId: state.serverId, provider: state.provider, conversationId: state.conversationId, requestId: crypto.randomUUID() } });
    await tabContext(sender, msg.context);
    return result;
  }
  if (msg.type === 'GET_SKILLS') return session.skills ? callServer(session, '/skills') : { ok: false, error: 'Restart server terbaru untuk skills lokal.' };
  if (msg.type === 'GET_BOOTSTRAP') {
    try { return await callServer(session, '/bootstrap'); }
    catch { return { ok: false }; }
  }
  if (msg.type === 'GET_HANDOFF_CONTEXT') {
    try {
      const res = await callServer(session, '/handoff-context', { context: { workspaceId: state.workspaceId, serverId: state.serverId, provider: state.provider, conversationId: state.conversationId, requestId: crypto.randomUUID() } });
      return res.ok ? res : { ok: true, dirtyFiles: [] };
    } catch { return { ok: true, dirtyFiles: [] }; }
  }
  if (msg.type === 'CLAIM_ROTATION') {
    const tabId = String(sender.tab.id);
    const rotation = await updateStore(store => {
      store.rotations ||= {};
      const entry = store.rotations[tabId];
      delete store.rotations[tabId];
      if (!entry || Date.now() - (entry.createdAt || 0) > 90000) return null;
      return entry;
    });
    return { ok: true, rotation };
  }
  if (msg.type === 'ROTATE_TAB') {
    const handoffText = typeof msg.handoffText === 'string' ? msg.handoffText.trim() : '';
    if (!handoffText || handoffText.length > 20000) throw new Error('Paket handoff rotasi tidak valid.');
    const target = ZT.providerInfo.find(p => p.id === (msg.targetProvider || state.provider));
    if (!target?.newChatUrl) throw new Error('Provider tujuan rotasi tidak didukung.');
    if (typeof chrome.tabs?.create !== 'function') throw new Error('Browser tidak mendukung pembuatan tab otomatis.');
    const newTab = await chrome.tabs.create({ url: target.newChatUrl, active: true });
    if (!newTab?.id) throw new Error('Gagal membuka tab baru untuk rotasi.');
    await updateStore(store => {
      const currentBinding = store.bindings[String(sender.tab.id)];
      if (!currentBinding || currentBinding.id !== state.bindingId) throw new Error('Binding berubah saat rotasi.');
      store.bindings[String(newTab.id)] = {
        port: currentBinding.port,
        id: crypto.randomUUID(),
        policy: ZT.normalizePolicy(currentBinding.policy),
        policyRevision: crypto.randomUUID(),
      };
      store.rotations ||= {};
      store.rotations[String(newTab.id)] = {
        sourceTabId: sender.tab.id,
        handoffText,
        autoSend: Boolean(msg.autoSend),
        createdAt: Date.now(),
      };
    });
    return { ok: true, newTabId: newTab.id };
  }
  if (msg.type === 'COMPLETE_ROTATION') {
    const sourceTabId = Number(msg.sourceTabId);
    if (!Number.isInteger(sourceTabId) || sourceTabId === sender.tab.id) return { ok: true, closed: false };
    try {
      if (typeof chrome.tabs?.remove === 'function') await chrome.tabs.remove(sourceTabId);
      return { ok: true, closed: true };
    } catch { return { ok: true, closed: false }; }
  }
  if (msg.type === 'UNDO_EDIT') {
    if (typeof msg.undoId !== 'string' || !msg.undoId) throw new Error('ID rollback tidak valid.');
    const result = await callServer(session, '/undo', { undoId: msg.undoId,
      context: { workspaceId: state.workspaceId, serverId: state.serverId, provider: state.provider, conversationId: state.conversationId, requestId: crypto.randomUUID() } });
    await tabContext(sender, msg.context);
    return result;
  }
  if (msg.type === 'GET_COMMAND_STREAM') {
    if (typeof msg.requestId !== 'string' || !/^[\w.-]{1,120}$/.test(msg.requestId)) return { ok: true, running: false, output: '' };
    try {
      return await callServer(session, '/command-output', {
        context: { workspaceId: state.workspaceId, serverId: state.serverId, provider: state.provider, conversationId: state.conversationId, requestId: msg.requestId },
      });
    } catch { return { ok: true, running: false, output: '' }; }
  }
  if (msg.type === 'GET_HISTORY') {
    const store = await getStore(), key = scope(state);
    if (store.histories[key]) return { ok: true, history: store.histories[key] };
    const local = (await getLocalHistories())[key];
    if (local) {
      await updateStore(s => { s.histories[key] ||= local; });
      return { ok: true, history: local };
    }
    return { ok: true, history: { seen: [], logs: [], notes: '', logEpoch: 0 } };
  }
  if (msg.type === 'SAVE_HISTORY') {
    if (!Array.isArray(msg.seen) || !Array.isArray(msg.logs) || JSON.stringify(msg).length > 900000) throw new Error('Riwayat terlalu besar/tidak valid.');
    const local = await getLocalHistories();
    const { history, nextLocal } = await updateStore(store => {
      const key = scope(state), old = store.histories[key] || local[key] || {};
      const seen = new Map([...(old.seen || []), ...msg.seen]);
      const logEpoch = (old.logEpoch || 0) + (msg.clearLogs ? 1 : 0);
      const currentEpoch = msg.logEpoch === undefined || msg.logEpoch === (old.logEpoch || 0);
      const merged = new Map();
      if (!msg.clearLogs) for (const entry of [...(currentEpoch ? msg.logs : []), ...(old.logs || [])]) {
        if (entry?.call?.id && !merged.has(entry.call.id)) merged.set(entry.call.id, entry);
      }
      store.histories[key] = { seen: [...seen].slice(-500), logs: [...merged.values()].slice(0, 40), logEpoch,
        ...(old.deliveryDiagnostic ? { deliveryDiagnostic: ZT.cleanDeliveryDiagnostic(old.deliveryDiagnostic) } : {}),
        ...(msg.progressCursor ? { progressCursor: msg.progressCursor } : {}),
        notes: String(msg.notes ?? old.notes ?? '').slice(0, 4000), updated: Date.now() };
      while (JSON.stringify(store.histories[key]).length > 350000 && store.histories[key].logs.length) store.histories[key].logs.pop();
      const entries = Object.entries(store.histories).sort((a, b) => b[1].updated - a[1].updated);
      for (const [id] of entries.slice(8)) delete store.histories[id];
      const combinedLocal = { ...local, [key]: store.histories[key] };
      return { history: store.histories[key], nextLocal: combinedLocal };
    });
    await saveLocalHistories(nextLocal);
    return { ok: true, history };
  }
  if (msg.type === 'PREVIEW_TOOL' || msg.type === 'EXECUTE_TOOL') {
    const call = ZT.parseCall(JSON.stringify({ __agent_bridge__: 'v1', ...msg.call }));
    if (!call) throw new Error('Tool call tidak valid.');
    if (msg.isAuto) {
      if (!ZT.autoEligible(call, state.autoPolicy, state)) throw new Error('Tool atau perintah ini belum diizinkan otomatis.');
      await updateStore(store => {
        const binding = store.bindings[sender.tab.id];
        if (binding?.id !== state.bindingId || !ZT.autoEligible(call, binding.policy, store.sessions[binding.port])) throw new Error('Auto-Allow telah dimatikan.');
        const key = `${state.bindingId}:${state.conversationId}`, budget = store.budgets[key] || { ids: [] };
        if (!budget.ids.includes(call.id)) {
          if (binding.policy.maxSteps > 0 && budget.ids.length >= binding.policy.maxSteps) throw new Error('Batas langkah otomatis tercapai. Resume secara manual.');
          if (budget.ids.length >= 5000) throw new Error('Batas penyimpanan sesi tercapai. Hubungkan ulang workspace.');
          budget.ids.push(call.id); store.budgets[key] = budget;
        }
      });
    }
    // Recheck after async storage/network boundaries before dispatch.
    await tabContext(sender, msg.context);
    const route = msg.type === 'PREVIEW_TOOL' ? '/preview' : '/execute';
    const body = { tool: call.tool, args: call.args, progressCursor: msg.progressCursor, isAuto: Boolean(msg.isAuto), approvalId: msg.approvalId,
      context: { workspaceId: state.workspaceId, serverId: state.serverId, provider: state.provider, conversationId: state.conversationId, requestId: call.id } };
    let result = await callServer(session, route, body), recoverExisting = route === '/execute';
    for (let attempt = 0; result.transportError && attempt < 3; attempt++) {
      try { await chrome.tabs.sendMessage(sender.tab.id, { type: 'BRIDGE_RECOVERY_WAIT', context: state,
        reason: recoverExisting ? 'Memeriksa hasil dan koneksi bridge…' : 'Mencoba koneksi bridge kembali…' }); } catch { /* UI may be closed. */ }
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
      await tabContext(sender, msg.context);
      const health = await callServer(session, '/health');
      if (!health.ok) { if (health.transportError) continue; return { ...health, uncertain: route === '/execute' }; }
      if (health.serverId !== session.serverId || health.workspaceId !== session.workspaceId) return { ok: false, uncertain: route === '/execute', error: 'Sesi server berubah. Hubungkan ulang; request tidak diulang.' };
      if (recoverExisting) {
        const lookup = await callServer(session, '/result', body);
        if (lookup.transportError) { result = lookup; continue; }
        if (lookup.found && lookup.result) return lookup.result;
        if (!lookup.notFound) return { ok: false, uncertain: true, error: lookup.error || 'Status request belum dapat dipastikan. Periksa hasil.' };
      }
      // Missing ID on the same server is safe to dispatch with that exact ID;
      // concurrent/late originals still share the server's deduplicated promise.
      const latest = await tabContext(sender, msg.context);
      if (msg.isAuto && !ZT.autoEligible(call, latest.state.autoPolicy, latest.session)) return { ok: false, uncertain: route === '/execute', error: 'Otomatisasi dimatikan; request tidak dikirim ulang.' };
      await tabContext(sender, msg.context);
      result = await callServer(session, route, body);
    }
    if (result.transportError && route === '/execute') result.uncertain = true;
    return result;
  }
  throw new Error('Tipe pesan tidak dikenal.');
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(reply, err => reply({ ok: false, error: err.message || 'Bridge gagal.' }));
  return true;
});
chrome.runtime.onConnect?.addListener(port => {
  if (port?.name !== 'zt-keepalive') return;
  const sender = port.sender;
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab?.id || !ZT.providerInfo.some(p => p.origin === sender.origin)) {
    try { port.disconnect(); } catch {}
    return;
  }
  const timer = setInterval(() => {
    try { port.postMessage({ type: 'BRIDGE_WAKE' }); }
    catch { clearInterval(timer); }
  }, 2500);
  port.onDisconnect.addListener(() => clearInterval(timer));
});
