(() => {
  if (globalThis.__ZT_V2_MOUNTED__) return;
  const info = ZT.providerFor(location.href);
  if (!info || !ZT.adapters[info.id]) return;
  globalThis.__ZT_V2_MOUNTED__ = true;
  const adapter = ZT.adapters[info.id](), queue = new ZT.Queue(), auto = new ZT.Automation();
  let state = { bound: false, autoPolicy: ZT.defaultPolicy() }, logs = [], notes = '', path = location.pathname;
  let switching = true, syncSequence = 0, busyItem = null, armed = false, baseline = new WeakSet(), oldUsers = new WeakSet(), scanTimer, pollTimer;
  let observations = new WeakMap(), conflicts = new Set(), scanning = false, initialized = false, suppressed = new WeakSet(), logEpoch = 0, saveSequence = 0;
  let recoveryTimer, deliveryWait = null, formatAttempts = 0;
  let syncing = false, syncAgain = false, observedPolicyRevision;
  const context = () => Object.fromEntries(['bindingId', 'workspaceId', 'serverId', 'provider', 'conversationId', 'path'].map(key => [key, state[key]]));
  const identity = (s) => JSON.stringify([s.bindingId, s.workspaceId, s.serverId, s.provider, s.conversationId, s.path]);
  const valid = (item) => !switching && state.bound && path === location.pathname && queue.current(item) && identity(item.context) === identity(state);
  const render = () => widget.render({ adapter, state, queue, logs, auto, diagnostics: adapter.diagnostics(), notes });
  function notice(text, options) { widget.notice(text, options); }
  async function persist({ clearLogs = false, saveNotes = false } = {}) {
    if (!state.bound || switching) return;
    const expected = identity(state), sequence = ++saveSequence;
    const response = await ZT.message({ type: 'SAVE_HISTORY', context: context(), seen: [...queue.seen].slice(-500), logs: logs.slice(0, 40),
      logEpoch, clearLogs, ...(saveNotes ? { notes } : {}) });
    if (!response.ok) notice(`Riwayat belum tersimpan: ${response.error}`);
    else if (response.history && identity(state) === expected && sequence === saveSequence) {
      logs = response.history.logs; logEpoch = response.history.logEpoch || 0;
      for (const [id, signature] of response.history.seen) queue.seen.set(id, signature);
      render();
    }
    return response;
  }
  function addLog(item, status) {
    let args = Object.fromEntries(Object.entries(item.call.args).map(([key, value]) => [key, typeof value === 'string' && value.length > 3000 ? `${value.slice(0, 3000)}\n[riwayat argumen dipotong]` : value]));
    if (JSON.stringify(args).length > 6000) args = { summary: `${JSON.stringify(args).slice(0, 5500)} [riwayat argumen dipotong]` };
    logs.unshift({ call: { ...item.call, args }, formatted: item.formatted || '', status, isAuto: Boolean(item.isAuto), time: new Date().toLocaleTimeString('id-ID'), error: item.error || '' });
    logs.length = Math.min(logs.length, 40);
    while (JSON.stringify(logs).length > 700000 && logs.length > 1) logs.pop();
    persist();
  }
  async function sync() {
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    try {
      const sequence = ++syncSequence;
      const res = await ZT.message({ type: 'GET_TAB_STATE' });
      if (sequence !== syncSequence) return;
      if (!res.ok) { switching = true; auto.pause(res.error); notice(res.error); render(); return; }
      const changed = identity(res.state) !== identity(state);
      const policyChanged = !changed && res.state.policyRevision !== observedPolicyRevision;
      observedPolicyRevision = res.state.policyRevision;
      state = res.state;
      if (policyChanged) { clearTimeout(recoveryTimer); deliveryWait = null; auto.reset(); notice(''); }
      if (changed) {
        clearTimeout(recoveryTimer); deliveryWait = null;
        suppressed = initialized ? new WeakSet(adapter.blocks().map(entry => entry.block)) : new WeakSet();
        initialized = true;
        switching = true; formatAttempts = 0; queue.reset(); logs = []; notes = ''; auto.reset(); armed = false;
        baseline = new WeakSet(adapter.responseNodes()); oldUsers = new WeakSet(adapter.userNodes()); observations = new WeakMap(); conflicts.clear();
        path = location.pathname;
        const targetIdentity = identity(state);
        let historyError = false;
        if (state.bound) {
          const saved = await ZT.loadHistory(context());
          if (sequence !== syncSequence || targetIdentity !== identity(state) || path !== location.pathname) return;
          if (!saved.ok) { historyError = true; auto.pause(saved.error); notice(saved.error); }
          else {
            queue.reset(saved.history.seen || []); logs = saved.history.logs || []; notes = saved.history.notes || ''; logEpoch = saved.history.logEpoch || 0;
          }
        }
        if (!historyError) notice(state.bound ? '' : 'Buka popup untuk Connect / Bind workspace ke tab ini.');
      }
      switching = false; render(); scan();
    } catch (err) { switching = true; auto.pause(err.message); notice(err.message); }
    finally { syncing = false; if (syncAgain) { syncAgain = false; setTimeout(sync, 0); } }
  }
  function arm() {
    if (!state.bound || switching) return;
    baseline = new WeakSet(adapter.responseNodes()); oldUsers = new WeakSet(adapter.userNodes()); armed = true; auto.steps = 0; formatAttempts = 0;
    ZT.message({ type: 'RESET_AUTO_STEPS', context: context() });
  }
  function reconcileSent() {
    const receipts = adapter.userNodes().map(node => { const text = adapter.userText(node); return { node, text, receipt: ZT.resultReceipt(text) }; }).filter(x => x.receipt || x.text.startsWith('[BRIDGE_ERROR '));
    for (const item of [...queue.items.values()]) {
      if (item.inserting || ['RUNNING', 'PREVIEWING'].includes(item.state)) continue;
      const submitted = receipts.find(({ node, text, receipt }) => ((receipt?.id === item.call.id && (!receipt.tool || receipt.tool === item.call.tool))
        || (item.formatted && text.includes(item.formatted.trim())))
        && item.source?.isConnected && (item.source.compareDocumentPosition(node) & 4));
      if (!submitted) continue;
      // A submitted result is a receipt, never a reason to execute the call again.
      item.formatted ||= adapter.userText(submitted.node);
      queue.finish(item); addLog(item, 'SENT');
      notice('Terkirim · hasil dipindahkan ke riwayat.', { transient: true });
      if (item.stopReason) { auto.pause(item.stopReason, 'repeated'); notice(item.stopReason); item.stopReason = ''; }
      else if (auto.pauseKind === 'delivery') { auto.resume(); notice(''); }
    }
  }
  async function scan() {
    if (scanning || switching || !state.bound || path !== location.pathname) return;
    scanning = true;
    try {
      reconcileSent();
      let waitForStable = false;
      const generating = adapter.isGenerating();
      for (const entry of adapter.blocks()) {
        const { block, text, response } = entry;
        if (suppressed.has(block)) continue;
        if (!text.includes('"__agent_bridge__"')) continue;
        let observation = observations.get(block);
        if (!observation || observation.text !== text) {
          observation = { text, since: Date.now() }; observations.set(block, observation);
        }
        // Require both provider idle and unchanged complete JSON for at least 1.2 seconds.
        if (generating || Date.now() - observation.since < 1200) { waitForStable = true; continue; }
        if (observation.admitted) continue;
        const call = ZT.parseCall(text);
        if (!call) {
          const error = ZT.callFormatError(text);
          if (!error) continue;
          const expected = identity(state);
          const signature = await ZT.fingerprint({ tool: 'invalid_request', args: { text } });
          if (switching || expected !== identity(state) || path !== location.pathname) return;
          const allowAuto = armed && entry.latest && !baseline.has(response) && adapter.afterNewUser(response, oldUsers);
          const diagnostic = { id: `bridge-format-${signature}`, tool: 'invalid_request', args: {} };
          const result = await queue.add(diagnostic, context(), false);
          observation.admitted = true;
          if (result.cancelled) return;
          if (result.item) {
            const item = result.item;
            item.source = response; item.formatError = true; item.state = 'ERROR';
            item.result = { ok: false, error }; item.error = error;
            item.formatted = `[BRIDGE_ERROR id="${diagnostic.id}" type="invalid_request"]\n${error} Request tidak dieksekusi. Keluarkan ulang satu code block JSON valid dengan ID baru; jangan ulang penjelasan atau isi file di luar JSON.`;
            item.formatAuto = allowAuto && state.autoPolicy.autoSend && formatAttempts < 2;
            if (item.formatAuto) formatAttempts++;
            notice(allowAuto && state.autoPolicy.autoSend && !item.formatAuto
              ? 'Format request masih tidak valid. Batas 2 feedback otomatis tercapai; periksa request atau kirim feedback manual.'
              : 'Format request tidak valid. Request tidak dieksekusi.');
          }
          continue;
        }
        const result = await queue.add(call, context(), armed && entry.latest && !baseline.has(response) && adapter.afterNewUser(response, oldUsers));
        if (result.cancelled || switching || path !== location.pathname) return;
        const queued = result.item || (!result.conflict && queue.items.get(call.id));
        if (queued) queued.source = response;
        observation.admitted = true;
        if (result.conflict && !conflicts.has(call.id)) {
          conflicts.add(call.id); auto.pause('ID call dipakai ulang dengan isi berbeda.');
          notice(`ID ${call.id} dipakai ulang dengan isi berbeda. Minta provider mengeluarkan call dengan ID baru.`);
        }
      }
      if (waitForStable) { clearTimeout(scanTimer); scanTimer = setTimeout(scan, 1300); }
      reconcileSent(); render(); processAuto();
    } catch (err) { auto.pause(`Pemindai dijeda: ${err.message}`); notice(auto.reason); }
    finally { scanning = false; }
  }
  async function fresh(item) {
    if (!valid(item)) throw new Error('Konteks berubah. Permintaan lama dibatalkan.');
    const res = await ZT.message({ type: 'GET_TAB_STATE' });
    if (!res.ok || !valid(item) || identity(res.state) !== identity(item.context)) throw new Error('Workspace atau percakapan berubah.');
    state = res.state;
    return res.state;
  }
  async function prepare(item, isAuto = false) {
    if (!valid(item) || busyItem || item.formatError) return false;
    busyItem = item; item.state = 'PREVIEWING'; item.error = null; item.isAuto = isAuto; render();
    try {
      await fresh(item);
      const res = await ZT.message({ type: 'PREVIEW_TOOL', context: item.context, call: item.call, isAuto });
      if (auto.waiting?.kind === 'connection') auto.waiting = null;
      if (!valid(item)) return false;
      if (!res.ok) throw new Error(res.error);
      item.preview = { ...res, expiresAt: Date.now() + res.expiresInSeconds * 1000 };
      item.state = 'PENDING'; return true;
    } catch (err) {
      if (valid(item)) {
        item.state = 'ERROR'; item.error = err.message; item.result = { ok: false, error: `Preview gagal; file belum diubah. ${err.message} Baca ulang file dan buat call baru dengan oldText unik serta expectedHash terbaru.` };
        item.formatted = ZT.formatResult(item.call, item.result);
        if (isAuto) { auto.steps++; item.stopReason = auto.record(item.call, item.result); if (item.stopReason && !state.autoPolicy.autoInsert) { auto.pause(item.stopReason, 'repeated'); item.stopReason = ''; } }
        notice(err.message);
      }
      return false;
    } finally { if (busyItem === item) busyItem = null; render(); if (item.result) setTimeout(processAuto, 0); }
  }
  async function run(item, isAuto = false) {
    if (!valid(item) || busyItem || item.result || item.formatError) return false;
    if (ZT.editTools.has(item.call.tool) && !item.uncertain && (!item.preview || item.preview.expiresAt < Date.now())) {
      item.preview = null; item.state = 'PENDING'; notice('Preview diperlukan atau kedaluwarsa. Buat preview baru.'); render(); return false;
    }
    if (!isAuto && item.call.tool === 'run_command' && item.call.args.command === 'git' && ['commit', 'rm'].includes(item.call.args.args?.[0]) && !item.confirmed) return false;
    busyItem = item; item.state = 'RUNNING'; item.error = null; item.isAuto = isAuto; render();
    try {
      const latest = await fresh(item);
      if (isAuto && (auto.paused || !ZT.autoEligible(item.call, latest.autoPolicy, latest))) throw new Error('Auto-Allow dimatikan.');
      const res = await ZT.message({ type: 'EXECUTE_TOOL', context: item.context, call: item.call, isAuto, approvalId: item.preview?.approvalId });
      if (auto.waiting?.kind === 'connection') auto.waiting = null;
      if (!valid(item)) { notice('Eksekusi selesai pada konteks sebelumnya. Output tidak disisipkan ke chat baru.'); return false; }
      if (res.uncertain) {
        item.uncertain = true; item.state = 'ERROR'; item.result = null; item.error = res.error;
        auto.pause('Hasil eksekusi belum pasti. Gunakan Periksa hasil.'); notice(res.error); return false;
      }
      if (res.ok) formatAttempts = 0;
      item.uncertain = false; item.result = res; item.formatted = ZT.formatResult(item.call, res); item.state = res.ok ? 'READY' : 'ERROR';
      if (isAuto) { auto.steps++; item.stopReason = auto.record(item.call, res); if (item.stopReason && !state.autoPolicy.autoInsert) { auto.pause(item.stopReason, 'repeated'); item.stopReason = ''; } }
      if (!isAuto && res.ok) auto.record(item.call, res);
      if (!res.ok) notice('Tool gagal. Hasil error siap dikembalikan ke chat.');
      return true;
    } catch (err) {
      if (valid(item)) { item.state = 'ERROR'; item.error = err.message; auto.pause(err.message); notice(err.message); }
      return false;
    } finally { if (busyItem === item) busyItem = null; render(); }
  }
  function waitForDelivery(item, result) {
    if (!deliveryWait || deliveryWait.id !== item.call.id || deliveryWait.kind !== result.waitKind) deliveryWait = { id: item.call.id, kind: result.waitKind, attempts: 0, since: Date.now() };
    // Readiness waits do not require a new permission grant. Keep the completed
    // result queued and recover when the composer returns, including inactive tabs.
    if (result.needsInsert) { item.state = item.result?.ok ? 'READY' : 'ERROR'; item.draft = null; }
    if (result.expectedDraft) item.pendingDraft = result.expectedDraft;
    const delay = result.waitKind === 'draft' ? 1000 : Math.min(1000 * 2 ** deliveryWait.attempts++, 8000);
    auto.waiting = { reason: result.error, kind: result.waitKind, nextAt: Date.now() + delay };
    clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => { if (!auto.paused && valid(item)) processAuto(); }, delay);
    render();
  }
  function deliveryFailure(item, result, automatic) {
    if (automatic && result.retryable && !result.dispatched && valid(item) && !auto.paused) waitForDelivery(item, result);
    else { auto.pause(result.error, 'delivery'); notice(result.error); }
  }
  async function insert(item, automatic = false) {
    if (!valid(item) || !item.formatted || item.inserting) return false;
    item.inserting = true;
    try {
      const latest = await fresh(item);
      if (automatic && (auto.paused || !latest.autoPolicy.autoInsert)) return false;
      if (item.formatted.length > 16000) { auto.pause('Output terlalu besar. Gunakan Copy atau .txt.', 'delivery'); notice(auto.reason); return false; }
      const result = item.state === 'IN_DRAFT'
        ? { ok: true, draft: item.draft }
        : await adapter.insert(item.formatted, { requireEmpty: automatic, resumeDraft: item.pendingDraft, cancelled: () => !valid(item) || (automatic && (auto.paused || !state.autoPolicy.autoInsert)) });
      if (!valid(item)) return false;
      if (!result.ok) { deliveryFailure(item, result, automatic); return false; }
      auto.waiting = null;
      item.pendingDraft = null; item.state = 'IN_DRAFT'; item.draft = result.draft;
      let sent = false;
      if (automatic && latest.autoPolicy.autoSend && !item.sendDispatched) {
        await fresh(item);
        if (state.autoPolicy.autoSend && state.autoPolicy.autoInsert && !auto.paused) {
          // Arm the next response before clicking, without resetting the step budget.
          baseline = new WeakSet(adapter.responseNodes()); oldUsers = new WeakSet(adapter.userNodes()); armed = true;
          const response = await adapter.send(result.draft, () => !valid(item) || auto.paused || !state.autoPolicy.autoSend);
          sent = response.ok; item.sendDispatched = Boolean(response.dispatched || sent);
          if (!sent) deliveryFailure(item, response, automatic);
        }
      }
      if (!valid(item)) return false;
      if (sent) { deliveryWait = null; auto.waiting = null; clearTimeout(recoveryTimer); queue.finish(item); addLog(item, 'SENT');
      notice('Terkirim · hasil dipindahkan ke riwayat.', { transient: true }); }
      if (item.stopReason && (!automatic || sent || !latest.autoPolicy.autoSend)) { auto.pause(item.stopReason, 'repeated'); notice(item.stopReason); item.stopReason = ''; }
      render();
      if (!automatic && auto.pauseKind !== 'repeated') notice('Output masuk ke draft. Tekan Kirim untuk melanjutkan.', { transient: true });
      return true;
    } catch (err) { auto.pause(err.message, 'delivery'); notice(err.message); return false; }
    finally { item.inserting = false; reconcileSent(); render(); }
  }
  async function processAuto() {
    const policy = state.autoPolicy || ZT.defaultPolicy();
    if (auto.waiting?.nextAt > Date.now()) return;
    if (switching || !state.bound || busyItem || auto.busy || auto.paused || adapter.isGenerating()) return;
    // Deliver completed work first, even at the execution limit or after manual approval.
    const delivery = [...queue.items.values()].find(x => x.result && ['READY', 'ERROR', 'IN_DRAFT'].includes(x.state) && !x.sendDispatched
      && (!x.formatError || (x.formatAuto && policy.autoSend)) && policy.autoInsert && (x.state !== 'IN_DRAFT' || policy.autoSend));
    if (delivery) {
      auto.busy = true;
      try { await insert(delivery, true); } finally { auto.busy = false; render(); }
      if (!auto.paused) setTimeout(processAuto, 300);
      return;
    }
    if (!auto.permitted(policy)) { render(); return; }
    const item = [...queue.items.values()].find(x => x.state === 'PENDING' && x.allowAuto && ZT.autoEligible(x.call, policy, state));
    if (!item) return;
    auto.busy = true;
    try {
      if (ZT.editTools.has(item.call.tool) && !(await prepare(item, true))) {
        if (item.formatted && state.autoPolicy.autoInsert) await insert(item, true);
        return;
      }
      // Auto-Edit is an explicit opt-in; it uses the same preview/hash check as a manual approval.
      if (!(await run(item, true))) return;
      if (state.autoPolicy.autoInsert && !auto.paused) await insert(item, true);
    } finally {
      auto.busy = false; render();
      if (!auto.paused) setTimeout(processAuto, 300);
    }
  }
  async function copy(entry) {
    const value = entry.formatted || (entry.result ? ZT.formatResult(entry.call, entry.result) : '');
    if (!value) return;
    await navigator.clipboard.writeText(value); notice('Output disalin.', { transient: true });
  }
  function downloadText(name, value) {
    const url = URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = name.replace(/[^\w.-]/g, '_'); a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function bridgePrompt() {
    if (!state.bound || switching) return ZT.prompt;
    const expected = identity(state);
    const catalog = await ZT.message({ type: 'GET_SKILLS', context: context() });
    if (expected !== identity(state) || switching || path !== location.pathname) throw new Error('Workspace berubah. Salin Prompt lagi.');
    return ZT.promptWithSkills(catalog);
  }
  const widget = ZT.createWidget({
    refresh: render,
    focusChat: () => { const editor = adapter.editor(); if (editor) { editor.focus(); editor.scrollIntoView({ block: 'nearest', behavior: 'instant' }); } else notice('Editor chat belum ditemukan. Buka draft pada halaman provider.'); },
    prompt: async () => { await navigator.clipboard.writeText(await bridgePrompt()); notice('Prompt disalin. Paste bersama tugasmu.', { transient: true }); },
    handoff: async () => { await navigator.clipboard.writeText(ZT.handoff({ prompt: await bridgePrompt(), provider: adapter.name, workspace: state.workspace, notes, logs, turns: adapter.turns() })); notice('Handoff disalin. Paste di tab tujuan dengan workspace yang sama.', { transient: true }); },
    notes: async value => { notes = value; const res = await persist({ saveNotes: true }); if (res?.ok) notice('Catatan disimpan.', { transient: true }); else if (!state.bound) notice('Bind workspace sebelum menyimpan catatan.'); },
    pause: async () => {
      if (auto.paused) auto.resume(); else auto.pause('Dijeda olehmu.', 'manual');
      if (!auto.paused) { clearTimeout(recoveryTimer); deliveryWait = null; auto.reset(); arm(); await ZT.message({ type: 'RESET_AUTO_STEPS', context: context() }); }
      notice(auto.paused ? 'Dijeda. Operasi yang sudah berjalan tetap dapat selesai.' : '', { transient: true }); render(); processAuto();
    },
    off: async () => { auto.pause('Auto-Allow dimatikan.', 'manual'); armed = false; const res = await ZT.message({ type: 'DISABLE_AUTO_EMERGENCY', context: context() }); if (res.ok) await sync(); notice(res.ok ? 'Auto-Allow dimatikan.' : res.error, { transient: res.ok }); },
    clear: mode => {
      if (mode === 'logs') { logs = []; persist({ clearLogs: true }); }
      else for (const item of [...queue.items.values()]) if (!['RUNNING', 'PREVIEWING'].includes(item.state)) { queue.finish(item); addLog(item, 'SKIPPED'); }
      render();
    },
    prepare, run: async item => { auto.steps = 0; await ZT.message({ type: 'RESET_AUTO_STEPS', context: item.context }); const ok = await run(item); if (ok) processAuto(); return ok; },
    insert: async item => { auto.steps = 0; await ZT.message({ type: 'RESET_AUTO_STEPS', context: item.context }); return insert(item); }, copy,
    reinsert: async entry => {
      const expected = identity(state);
      const latest = await ZT.message({ type: 'GET_TAB_STATE' });
      if (!latest.ok || identity(latest.state) !== expected || path !== location.pathname) return notice('Konteks berubah. Buka log pada workspace yang sesuai.');
      if (!entry.formatted || entry.formatted.length > 16000) return notice('Gunakan Copy atau .txt untuk output besar.');
      const res = await adapter.insert(entry.formatted, { cancelled: () => identity(state) !== expected || path !== location.pathname }); notice(res.ok ? 'Output log masuk ke draft.' : res.error, { transient: res.ok });
    },
    download: item => downloadText(`${item.call.tool}_${item.call.id}.txt`, item.formatted || ''),
    downloadDiff: item => downloadText(`diff_${item.call.id}.txt`, item.preview.diff),
    reject: async item => {
      if (!valid(item)) return;
      item.rejected = true; item.result = { ok: false, error: 'User menolak permintaan tool ini.' }; item.formatted = ZT.formatResult(item.call, item.result); item.state = 'READY';
      await insert(item); render();
    },
    skip: item => { if (valid(item)) { queue.finish(item); addLog(item, 'SKIPPED'); render(); } },
  });
  document.addEventListener('keydown', event => {
    if (event.isTrusted && event.key === 'Enter' && !event.shiftKey && adapter.isEditor(event.target)) arm();
  }, true);
  document.addEventListener('click', event => { if (event.isTrusted && adapter.isSendTarget(event.target)) arm(); }, true);
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.type === 'BRIDGE_STATE_CHANGED') sync();
    if (msg?.type === 'BRIDGE_RECOVERY_WAIT' && identity(msg.context) === identity(state) && !auto.paused) { auto.waiting = { reason: msg.reason, kind: 'connection' }; render(); }
    if (msg?.type === 'GET_LOOP_STATUS') respond({ paused: auto.paused, waiting: auto.waiting?.reason || '', reason: auto.reason || (auto.paused ? 'Perlu diperiksa di panel chat.' : ''), steps: auto.steps });
  });
  const observer = new MutationObserver(mutations => {
    if (mutations.every(m => widget.host === m.target || widget.host.contains(m.target) || adapter.isEditor(m.target))) return;
    clearTimeout(scanTimer); scanTimer = setTimeout(scan, 450);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'data-is-streaming', 'disabled', 'readonly', 'contenteditable', 'aria-disabled', 'aria-hidden', 'hidden', 'inert', 'class', 'style'] });
  pollTimer = setInterval(() => {
    if (auto.waiting && !auto.paused && (!auto.waiting.nextAt || auto.waiting.nextAt <= Date.now())) processAuto();
    if (path !== location.pathname) {
      switching = true; auto.pause('Percakapan berubah.'); armed = false; queue.reset(); path = location.pathname;
      notice('Percakapan berubah. Antrean lama dibatalkan.'); render(); sync();
    }
  }, 500);
  function wakeDelivery() {
    if (document.visibilityState === 'hidden' || switching || auto.paused || !state.bound) return;
    if (auto.waiting) auto.waiting.nextAt = 0;
    scan(); processAuto();
  }
  document.addEventListener('visibilitychange', wakeDelivery);
  window.addEventListener('focus', wakeDelivery);
  window.addEventListener('pagehide', () => { observer.disconnect(); clearInterval(pollTimer); clearTimeout(scanTimer); clearTimeout(recoveryTimer); });
  sync();
})();
