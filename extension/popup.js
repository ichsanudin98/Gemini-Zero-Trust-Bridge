const $ = id => document.getElementById(id);
const chainInputs = [...document.querySelectorAll('[data-toolchain]')];
const autoKeys = ['autoRead', 'autoEdit', 'autoTasks', 'autoInsert', 'autoSend'];
const chainNames = { node: 'Node.js', python: 'Python', go: 'Go', gradle: 'Gradle', rust: 'Rust' };
const legacyChains = { strict: [], web: ['node'], mobile: ['gradle'], go: ['go'], python: ['python'], rust: ['rust'] };
let activeProviderName = '', activeTabId, isProviderTab = false, currentState = { sessions: {}, autoPolicy: ZT.defaultPolicy() }, saving = false, initialized = false;
let terminalChoices = [], noticeTimer, appearance = {};
const appearanceIds = ['customPolicy', 'accessSection', 'advanced'];
for (const id of appearanceIds) $(id).addEventListener('toggle', () => {
  if (!initialized) return;
  appearance[id] = $(id).open;
  chrome.storage.local.set({ ztPopupAppearance: appearance }).catch(() => {});
});
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const focusMode = () => (modeButtons.find(button => button.getAttribute('aria-pressed') === 'true') || modeButtons[0]).focus();
async function send(message) {
  try { return await chrome.runtime.sendMessage(message); }
  catch (error) { return { ok: false, error: error.message || 'Ekstensi belum tersedia. Muat ulang popup.' }; }
}
function feedback(text = '') { $('feedback').textContent = text; $('feedback').hidden = !text; }
function saved(id) { clearTimeout(noticeTimer); $('autoBadge').textContent = ''; $('accessBadge').textContent = ''; $(id).textContent = 'Tersimpan'; noticeTimer = setTimeout(() => { $(id).textContent = ''; }, 2500); }
const boundSession = () => currentState.sessions[String(currentState.boundPort)];
const currentPolicy = () => ZT.normalizePolicy(currentState.autoPolicy);
const selectedChains = () => chainInputs.filter(input => input.checked).map(input => input.dataset.toolchain);
function options(select, sessions, placeholder) {
  select.replaceChildren();
  if (placeholder) { const option = new Option(placeholder, ''); select.append(option); }
  for (const session of sessions) select.append(new Option(`${session.workspace} · :${session.port}${session.online ? '' : ' · offline'}`, session.port));
}
function render() {
  const session = boundSession(), sessions = Object.values(currentState.sessions).sort((a, b) => a.port - b.port), connected = isProviderTab && Boolean(session);
  const online = connected && session.online, policy = currentPolicy(), mode = ZT.policyMode(policy);
  $('connectionState').textContent = connected ? session.online ? '● Terhubung' : '○ Server offline' : 'Belum terhubung';
  $('connectionState').dataset.online = String(Boolean(online));
  $('workspaceName').textContent = connected ? session.workspace : 'Hubungkan workspace';
  $('workspaceName').dataset.connected = String(Boolean(connected));
  $('workspaceMeta').textContent = connected ? `Port ${session.port} · ${activeProviderName}${session.dockerMode ? ' · Docker aktif' : ''}` : sessions.length ? 'Pilih koneksi yang tersedia atau hubungkan workspace baru.' : 'Mulai dengan kode koneksi dari terminal.';
  $('notProviderHint').hidden = isProviderTab;
  $('workspacePicker').hidden = !isProviderTab || !sessions.length;
  $('pickerLabel').textContent = connected ? 'Ganti workspace' : 'Pilih workspace';
  options($('tabWorkspaceSelect'), sessions, 'Pilih workspace…'); $('tabWorkspaceSelect').value = String(currentState.boundPort || '');
  $('tabWorkspaceSelect').disabled = saving;
  $('unbind').hidden = !connected; $('unbind').disabled = saving;
  $('workSection').hidden = !connected; $('accessSection').hidden = !connected;
  $('stepLimitGroup').hidden = !connected;
  $('savedSessionsGroup').hidden = !sessions.length;
  $('onboardingSteps').hidden = Boolean(sessions.length);
  for (const button of modeButtons) { button.setAttribute('aria-pressed', String(button.dataset.mode === mode)); button.disabled = !online || saving; }
  $('modeDescription').textContent = ZT.workModes[mode]?.description || 'Mengikuti pilihan otomatisasi di bawah. Mengikuti izin perintah rutin di bawah.';
  for (const key of autoKeys) { $(key).checked = policy[key]; $(key).disabled = !online || saving; }
  const loop = currentState.loopStatus;
  $('loopStatus').dataset.warning = String(!online || !loop || Boolean(loop.paused));
  $('loopStatus').textContent = !online ? 'Server offline. Jalankan server lalu buka kembali popup.' : !loop ? 'Status chat belum tersedia. Muat ulang tab provider.' : loop.paused ? `Dijeda: ${loop.reason}` : loop.waiting ? loop.waiting : `Siap menerima permintaan${policy.maxSteps > 0 ? ` · Batas ${policy.maxSteps} langkah` : ''}`;
  if (!$('maxSteps').querySelector(`option[value="${policy.maxSteps}"]`)) $('maxSteps').append(new Option(`${policy.maxSteps} langkah`, policy.maxSteps));
  $('maxSteps').value = String(policy.maxSteps); $('maxSteps').disabled = !online || saving;
  const timeoutMs = session?.commandTimeout || 30000;
  if (!$('commandTimeout').querySelector(`option[value="${timeoutMs}"]`)) $('commandTimeout').append(new Option(`${Math.round(timeoutMs / 1000)} detik`, timeoutMs));
  $('commandTimeout').value = String(timeoutMs); $('commandTimeout').disabled = !online || saving || typeof session?.commandTimeout !== 'number';
  const chains = session?.toolchains || legacyChains[session?.profile] || [];
  terminalChoices = [...chains]; $('terminalEnabled').checked = chains.length > 0;
  for (const input of chainInputs) input.checked = chains.includes(input.dataset.toolchain);
  $('toolchainOptions').hidden = !chains.length;
  $('allowGitWrite').checked = Boolean(session?.allowGitWrite);
  const supportsChains = Array.isArray(session?.toolchains);
  $('accessControls').disabled = !online || saving;
  $('terminalEnabled').disabled = !online || saving || !supportsChains;
  for (const input of chainInputs) input.disabled = !online || saving || !supportsChains;
  $('accessSummary').textContent = chains.length ? `${chains.map(name => chainNames[name]).join(', ')}` : 'File & Git';
  const accessNotes = [];
  if (!supportsChains && connected) accessNotes.push('Restart server lalu hubungkan kembali untuk memilih beberapa toolchain.');
  else if (session?.restoredConfig) accessNotes.push('Izin dipulihkan dari sesi sebelumnya (berlaku 7 hari).');
  if (session?.dockerMode) accessNotes.push('Perintah dijalankan dalam Docker.');
  $('accessHint').textContent = accessNotes.join(' ');
  $('resetAccess').hidden = !connected || !supportsChains || (!chains.length && !session?.allowGitWrite);
  $('resetAccess').disabled = !online || saving || !supportsChains;
  $('policyInfo').textContent = session ? `Perintah: ${(session.allowedCommands || []).join(', ')}. Git: ${session.allowGitWrite ? 'perubahan lokal diizinkan' : 'baca saja'}. Docker: ${session.dockerMode ? 'aktif' : 'mati'}. Timeout: ${Math.round(timeoutMs / 1000)} dtk.` : '';
  options($('forgetSession'), sessions); $('forgetSession').disabled = saving || !sessions.length;
  for (const id of ['stopServer', 'forget', 'wipeAll']) $(id).disabled = saving || !sessions.length;
  $('connect').disabled = saving;
  $('connectLabel').textContent = sessions.length ? '+ Hubungkan workspace lain' : 'Sambungkan dengan kode';
  if (!sessions.length) $('connectPanel').open = true;
  if (!initialized) { $('connectPanel').open = !sessions.length; $('workspacePicker').open = !connected && sessions.length > 0; for (const id of appearanceIds) $(id).open = typeof appearance[id] === 'boolean' ? appearance[id] : id === 'customPolicy' && mode === 'custom'; initialized = true; }
}
async function refresh({ suggestPort = false } = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeProviderName = ZT.providerFor(tab?.url)?.name || '';
  activeTabId = tab?.id; isProviderTab = Boolean(ZT.providerFor(tab?.url));
  const result = await send({ type: 'GET_POPUP_STATE', activeTabId: isProviderTab ? activeTabId : null });
  if (!result.ok) { feedback(result.error || 'Koneksi belum bisa dimuat. Buka kembali popup.'); return false; }
  currentState = result;
  if (suggestPort && !$('token').value) { let port = 43110; while (currentState.sessions[String(port)]) port++; $('port').value = port; }
  render(); return true;
}
async function mutate(message, badge) {
  if (saving) return false;
  const focused = document.activeElement;
  const restoreFocus = () => { if (document.activeElement === document.body && focused?.isConnected && focused.tagName !== 'BODY' && !focused.disabled && focused.getClientRects().length) focused.focus(); };
  saving = true; feedback();
  for (const control of document.querySelectorAll('button, input, select')) control.disabled = true;
  const result = await send(message);
  if (result.ok) {
    try { await refresh(); } catch (error) { feedback(error.message); }
  }
  saving = false;
  for (const control of document.querySelectorAll('button, input, select')) control.disabled = false;
  render();
  if (result.ok) { if (badge) saved(badge); restoreFocus(); return true; }
  feedback(result.error || 'Perubahan belum tersimpan. Coba lagi.'); restoreFocus(); return false;
}
async function setPolicy(policy) {
  if (!currentState.bindingId || saving) return;
  await mutate({ type: 'UPDATE_AUTO_POLICY', tabId: activeTabId, bindingId: currentState.bindingId, autoPolicy: policy }, 'autoBadge');
}
async function setAccess(chains = selectedChains()) {
  const allowGitWrite = $('allowGitWrite').checked;
  if (!currentState.boundPort || saving) return;
  const data = Array.isArray(boundSession()?.toolchains) ? { toolchains: chains } : {};
  await mutate({ type: 'UPDATE_CONFIG', port: currentState.boundPort, ...data, allowGitWrite }, 'accessBadge');
}
for (const button of modeButtons) button.addEventListener('click', () => {
  $('customPolicy').open = false;
  setPolicy(ZT.modePolicy(button.dataset.mode, currentPolicy().maxSteps));
});
for (const key of autoKeys) $(key).addEventListener('change', () => {
  if (key === 'autoSend' && $('autoSend').checked) $('autoInsert').checked = true;
  if (key === 'autoInsert' && !$('autoInsert').checked) $('autoSend').checked = false;
  const policy = { ...currentPolicy(), ...Object.fromEntries(autoKeys.map(name => [name, $(name).checked])) };
  setPolicy(policy);
});
$('maxSteps').addEventListener('change', () => setPolicy({ ...currentPolicy(), maxSteps: Number($('maxSteps').value) }));
$('commandTimeout').addEventListener('change', () => {
  if (!currentState.boundPort || saving) return;
  mutate({ type: 'UPDATE_CONFIG', port: currentState.boundPort, commandTimeout: Number($('commandTimeout').value) }, 'accessBadge');
});
$('terminalEnabled').addEventListener('change', () => {
  const enabled = $('terminalEnabled').checked;
  $('toolchainOptions').hidden = !enabled;
  if (!enabled) { setAccess([]); return; }
  // Enabling reveals choices; permission is granted only when a toolchain is selected.
  $('toolchainOptions').querySelector('input').focus();
});
for (const input of chainInputs) input.addEventListener('change', () => setAccess());
$('allowGitWrite').addEventListener('change', () => setAccess(terminalChoices));
$('resetAccess').addEventListener('click', () => {
  $('allowGitWrite').checked = false;
  setAccess([]);
});
$('tabWorkspaceSelect').addEventListener('change', async () => {
  if (!$('tabWorkspaceSelect').value) return;
  if (await mutate({ type: 'BIND_TAB', tabId: activeTabId, port: Number($('tabWorkspaceSelect').value) })) { $('workspacePicker').open = false; focusMode(); }
});
$('unbind').addEventListener('click', () => mutate({ type: 'BIND_TAB', tabId: activeTabId, port: null }));
$('connectionCode').addEventListener('input', () => {
  const parsed = ZT.parseConnection($('connectionCode').value);
  $('connectionHint').textContent = parsed ? `Port ${parsed.port} terdeteksi. Klik Hubungkan untuk melanjutkan.` : 'Port dan token dibaca otomatis. Token hanya disimpan selama sesi browser.';
});
function renderRecentWorkspaces() {
  const list = $('recentWorkspaces');
  if (!list) return;
  list.replaceChildren();
  const recents = Array.isArray(appearance.recentWorkspaces) ? appearance.recentWorkspaces : [];
  for (const dir of recents) {
    const opt = document.createElement('option');
    opt.value = dir;
    list.append(opt);
  }
}
$('checkNative').addEventListener('click', async () => {
  $('nativeStatus').hidden = false;
  $('nativeStatus').textContent = 'Memeriksa launcher lokal…';
  $('copyNativeInstall').hidden = true;
  const res = await send({ type: 'PING_NATIVE' });
  $('nativeStatus').textContent = res.ok
    ? `Launcher siap (${res.platform || 'lokal'} · v${res.version || '2.8.1'}).`
    : (res.error || 'Launcher belum aktif.');
  if (!res.ok) $('copyNativeInstall').hidden = false;
});
$('copyNativeInstall').addEventListener('click', async event => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText(`node server/native-host.mjs --install --ext-id ${chrome.runtime.id}`);
    button.textContent = 'Perintah tersalin ✓';
  } catch {
    feedback('Perintah belum tersalin. Coba kembali.');
  }
});
$('nativeLaunch').addEventListener('click', async () => {
  const workspacePath = $('nativeWorkspace').value.trim();
  if (!workspacePath) { feedback('Masukkan path folder workspace lokal terlebih dahulu.'); $('nativeWorkspace').focus(); return; }
  appearance.lastWorkspace = workspacePath;
  const prev = Array.isArray(appearance.recentWorkspaces) ? appearance.recentWorkspaces : [];
  appearance.recentWorkspaces = [workspacePath, ...prev.filter(p => p !== workspacePath)].slice(0, 5);
  renderRecentWorkspaces();
  chrome.storage.local.set({ ztPopupAppearance: appearance }).catch(() => {});
  const port = Number($('port').value);
  const dockerImage = $('nativeDocker').value.trim();
  if (await mutate({ type: 'LAUNCH_NATIVE', workspacePath, ...(dockerImage ? { dockerImage } : {}), port: Number.isInteger(port) && port >= 1024 ? port : undefined, bindTabId: isProviderTab ? activeTabId : null })) {
    $('connectPanel').open = false;
    await refresh({ suggestPort: true });
    if (isProviderTab) focusMode();
  }
});
$('connectForm').addEventListener('submit', async event => {
  event.preventDefault();
  const code = $('connectionCode').value.trim(), parsed = ZT.parseConnection(code);
  if (code && !parsed) { feedback('Kode koneksi tidak valid. Salin ulang kode ztbridge:v1 dari terminal.'); $('connectionCode').focus(); return; }
  const token = parsed?.token || $('token').value.trim(), port = parsed?.port || Number($('port').value);
  if (!token) { feedback('Tempel kode koneksi dari terminal, atau isi port dan token secara terpisah.'); ($('manualConnection').open ? $('token') : $('connectionCode')).focus(); return; }
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) {
    feedback('Port harus 1024–65535 dan token harus 64 karakter dari terminal.'); $('manualConnection').open = true;
    (!Number.isInteger(port) || port < 1024 || port > 65535 ? $('port') : $('token')).focus(); return;
  }
  if (await mutate({ type: 'CONNECT_SESSION', port, token, bindTabId: isProviderTab ? activeTabId : null })) {
    $('token').value = ''; $('connectionCode').value = ''; $('connectionHint').textContent = 'Port dan token dibaca otomatis. Token hanya disimpan selama sesi browser.'; $('connectPanel').open = false; await refresh({ suggestPort: true });
    if (isProviderTab) focusMode();
  }
});
for (const id of ['copyId', 'copyIdInline']) $(id).addEventListener('click', async event => {
  const button = event.currentTarget;
  try { await navigator.clipboard.writeText(chrome.runtime.id); button.textContent = 'ID tersalin ✓'; }
  catch { feedback('ID belum tersalin. Coba kembali.'); }
});
$('stopServer').addEventListener('click', async () => {
  const port = Number($('forgetSession').value);
  if (!Number.isInteger(port)) return;
  await mutate({ type: 'STOP_NATIVE', port });
});
$('forget').addEventListener('click', () => mutate({ type: 'WIPE_SESSION', port: $('forgetSession').value }));
$('wipeAll').addEventListener('click', () => mutate({ type: 'WIPE_SESSION', port: 'ALL' }));
$('attentionChime').addEventListener('change', () => {
  appearance.chime = Boolean($('attentionChime').checked);
  chrome.storage.local.set({ ztPopupAppearance: appearance }).catch(() => {});
});
(async () => {
  try { appearance = (await chrome.storage.local.get('ztPopupAppearance')).ztPopupAppearance || {}; } catch { /* Appearance never blocks connection. */ }
  $('attentionChime').checked = Boolean(appearance.chime);
  renderRecentWorkspaces();
  if (typeof appearance.lastWorkspace === 'string' && !$('nativeWorkspace').value) $('nativeWorkspace').value = appearance.lastWorkspace;
  await refresh({ suggestPort: true });
})().catch(error => feedback(error.message));
