const $ = id => document.getElementById(id);
const chainInputs = [...document.querySelectorAll('[data-toolchain]')];
const autoKeys = ['autoRead', 'autoEdit', 'autoInsert', 'autoSend'];
const chainNames = { node: 'Node.js', python: 'Python', go: 'Go', gradle: 'Gradle' };
const legacyChains = { strict: [], web: ['node'], mobile: ['gradle'], go: ['go'], python: ['python'] };
let activeTabId, isProviderTab = false, currentState = { sessions: {}, autoPolicy: ZT.defaultPolicy() }, saving = false, initialized = false;
let terminalChoices = [], noticeTimer;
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
  $('connectionState').textContent = connected ? session.online ? '● Terhubung' : '○ Server offline' : 'Belum terhubung ke tab ini';
  $('connectionState').style.color = online ? '#86efac' : '#fcd34d';
  $('workspaceName').textContent = connected ? session.workspace : 'Hubungkan workspace lokal';
  $('workspaceMeta').textContent = connected ? `Port ${session.port}${session.dockerMode ? ' · Docker aktif' : ''}` : sessions.length ? 'Pilih koneksi yang tersedia atau hubungkan workspace baru.' : 'Mulai dengan port dan token dari terminal.';
  $('notProviderHint').hidden = isProviderTab;
  $('workspacePicker').hidden = !isProviderTab || !sessions.length;
  $('pickerLabel').textContent = connected ? 'Ganti workspace' : 'Pilih workspace';
  options($('tabWorkspaceSelect'), sessions, 'Pilih workspace…'); $('tabWorkspaceSelect').value = String(currentState.boundPort || '');
  $('tabWorkspaceSelect').disabled = saving;
  $('unbind').hidden = !connected; $('unbind').disabled = saving;
  $('workSection').hidden = !connected; $('accessSection').hidden = !connected;
  $('workMode').value = mode;
  $('modeDescription').textContent = ZT.workModes[mode]?.description || 'Mengikuti pilihan otomatisasi di bawah. Terminal meminta persetujuan.';
  for (const key of autoKeys) { $(key).checked = policy[key]; $(key).disabled = !online || saving; }
  $('workMode').disabled = !online || saving;
  const loop = currentState.loopStatus;
  $('loopStatus').textContent = !online ? 'Server offline. Jalankan server lalu buka kembali popup.' : !loop ? 'Status chat belum tersedia. Muat ulang tab provider.' : loop.paused ? `Dijeda: ${loop.reason}` : `Siap menerima permintaan${policy.maxSteps > 0 ? ` · Batas ${policy.maxSteps} langkah` : ''}`;
  if (!$('maxSteps').querySelector(`option[value="${policy.maxSteps}"]`)) $('maxSteps').append(new Option(`${policy.maxSteps} langkah`, policy.maxSteps));
  $('maxSteps').value = String(policy.maxSteps); $('maxSteps').disabled = !online || saving;
  const chains = session?.toolchains || legacyChains[session?.profile] || [];
  terminalChoices = [...chains]; $('terminalEnabled').checked = chains.length > 0;
  for (const input of chainInputs) input.checked = chains.includes(input.dataset.toolchain);
  $('toolchainOptions').hidden = !chains.length;
  $('allowGitWrite').checked = Boolean(session?.allowGitWrite);
  const supportsChains = Array.isArray(session?.toolchains);
  $('accessControls').disabled = !online || saving;
  $('terminalEnabled').disabled = !online || saving || !supportsChains;
  for (const input of chainInputs) input.disabled = !online || saving || !supportsChains;
  $('accessSummary').textContent = chains.length ? `· ${chains.map(name => chainNames[name]).join(', ')}` : '· File & Git';
  $('accessHint').textContent = !supportsChains && connected ? 'Restart server lalu hubungkan kembali untuk memilih beberapa toolchain.' : session?.dockerMode ? 'Perintah dijalankan dalam Docker.' : '';
  $('policyInfo').textContent = session ? `Perintah: ${(session.allowedCommands || []).join(', ')}. Git: ${session.allowGitWrite ? 'perubahan lokal diizinkan' : 'baca saja'}. Docker: ${session.dockerMode ? 'aktif' : 'mati'}.` : '';
  options($('forgetSession'), sessions); $('forgetSession').disabled = saving || !sessions.length;
  for (const id of ['forget', 'wipeAll']) $(id).disabled = saving || !sessions.length;
  $('connect').disabled = saving;
  $('connectLabel').textContent = sessions.length ? '+ Hubungkan workspace lain' : 'Hubungkan workspace';
  if (!sessions.length) $('connectPanel').open = true;
  if (!initialized) { $('connectPanel').open = !sessions.length; $('workspacePicker').open = !connected && sessions.length > 0; $('customPolicy').open = mode === 'custom'; initialized = true; }
}
async function refresh({ suggestPort = false } = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
$('workMode').addEventListener('change', () => {
  const mode = $('workMode').value;
  $('customPolicy').open = mode === 'custom';
  if (mode === 'custom') { $('autoRead').focus(); return; }
  setPolicy(ZT.modePolicy(mode, currentPolicy().maxSteps));
});
for (const key of autoKeys) $(key).addEventListener('change', () => {
  if (key === 'autoSend' && $('autoSend').checked) $('autoInsert').checked = true;
  if (key === 'autoInsert' && !$('autoInsert').checked) $('autoSend').checked = false;
  const policy = { ...currentPolicy(), ...Object.fromEntries(autoKeys.map(name => [name, $(name).checked])) };
  setPolicy(policy);
});
$('maxSteps').addEventListener('change', () => setPolicy({ ...currentPolicy(), maxSteps: Number($('maxSteps').value) }));
$('terminalEnabled').addEventListener('change', () => {
  const enabled = $('terminalEnabled').checked;
  $('toolchainOptions').hidden = !enabled;
  if (!enabled) { setAccess([]); return; }
  // Enabling reveals choices; permission is granted only when a toolchain is selected.
  $('toolchainOptions').querySelector('input').focus();
});
for (const input of chainInputs) input.addEventListener('change', () => setAccess());
$('allowGitWrite').addEventListener('change', () => setAccess(terminalChoices));
$('tabWorkspaceSelect').addEventListener('change', async () => {
  if (!$('tabWorkspaceSelect').value) return;
  if (await mutate({ type: 'BIND_TAB', tabId: activeTabId, port: Number($('tabWorkspaceSelect').value) })) { $('workspacePicker').open = false; $('workMode').focus(); }
});
$('unbind').addEventListener('click', () => mutate({ type: 'BIND_TAB', tabId: activeTabId, port: null }));
$('connectForm').addEventListener('submit', async event => {
  event.preventDefault();
  const token = $('token').value.trim(), port = Number($('port').value);
  if (!token) { feedback('Masukkan token sesi dari terminal.'); $('token').focus(); return; }
  if (await mutate({ type: 'CONNECT_SESSION', port, token, bindTabId: isProviderTab ? activeTabId : null })) {
    $('token').value = ''; $('connectPanel').open = false; await refresh({ suggestPort: true });
    if (isProviderTab) $('workMode').focus();
  }
});
$('copyId').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(chrome.runtime.id); $('copyId').textContent = 'ID tersalin'; }
  catch { feedback('ID belum tersalin. Coba kembali.'); }
});
$('forget').addEventListener('click', () => mutate({ type: 'WIPE_SESSION', port: $('forgetSession').value }));
$('wipeAll').addEventListener('click', () => mutate({ type: 'WIPE_SESSION', port: 'ALL' }));
refresh({ suggestPort: true }).catch(error => feedback(error.message));
