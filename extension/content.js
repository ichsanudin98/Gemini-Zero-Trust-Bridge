(() => {
  if (globalThis.__ZT_V2_MOUNTED__) return;
  const info = ZT.providerFor(location.href);
  if (!info || !ZT.adapters[info.id]) return;
  globalThis.__ZT_V2_MOUNTED__ = true;
  const adapter = ZT.adapters[info.id](), queue = new ZT.Queue(), auto = new ZT.Automation();
  let state = { bound: false, autoPolicy: ZT.defaultPolicy() }, logs = [], notes = '', path = location.pathname;
  let switching = true, syncSequence = 0, busyItem = null, armed = false, baseline = new WeakMap(), oldUsers = new Map(), scanTimer, pollTimer;
  let observations = new WeakMap(), conflicts = new Set(), scanning = false, initialized = false, suppressed = new WeakSet(), logEpoch = 0, saveSequence = 0;
  let recoveryTimer, deliveryWait = null, formatAttempts = 0;
  let checkedProgressCursor = null, dismissedProgress = null, progressCursor = null, checkingProgress = null, lastProgressCheck = 0, reported = new WeakMap();
  let syncing = false, syncAgain = false, observedPolicyRevision;
  let newChatActive = false, newChatUsers = [], pendingPromotion = false;
  const context = () => Object.fromEntries(['bindingId', 'workspaceId', 'serverId', 'provider', 'conversationId', 'path'].map(key => [key, state[key]]));
  const identity = (s) => JSON.stringify([s.bindingId, s.workspaceId, s.serverId, s.provider, s.conversationId, s.path]);
  const valid = (item) => !switching && state.bound && path === location.pathname && queue.current(item) && identity(item.context) === identity(state);
  let lastAttentionLevel = '', attentionTitleMarked = false, lastScanMs = 0, chimeEnabled = false, sharedAudioCtx = null;
  chrome.storage?.local?.get?.('ztPopupAppearance').then(data => { chimeEnabled = Boolean(data?.ztPopupAppearance?.chime); }).catch(() => {});
  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area === 'local' && changes.ztPopupAppearance) chimeEnabled = Boolean(changes.ztPopupAppearance.newValue?.chime);
  });
  function playAttentionChime() {
    try {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') sharedAudioCtx = new AudioCtx();
      if (sharedAudioCtx.state === 'suspended') sharedAudioCtx.resume().catch(() => {});
      const ctx = sharedAudioCtx, osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.26);
    } catch { /* Audio autoplay or context may be blocked until user gesture. */ }
  }
  function attentionState() {
    if (!state.bound) return '';
    const p = state.autoPolicy || ZT.defaultPolicy(), autoOn = Boolean(p.autoRead || p.autoEdit || p.autoTasks || p.autoInsert);
    const items = [...queue.items.values()];
    if ((autoOn && auto.paused && auto.pauseKind !== 'manual') || items.some(item => item.state === 'ERROR' || (item.result && !item.result.ok))) return 'error';
    if (autoOn && !auto.paused && items.some(item => (item.state === 'PENDING' && !ZT.autoEligible(item.call, p, state)) || item.pendingDraft)) return 'warn';
    return '';
  }
  function updateAttention() {
    const level = attentionState();
    if (level !== lastAttentionLevel) {
      lastAttentionLevel = level;
      try { chrome.runtime.sendMessage({ type: 'SET_TAB_ATTENTION', level }).catch?.(() => {}); } catch { /* Optional in non-extension contexts. */ }
      if (level && document.hidden && chimeEnabled) playAttentionChime();
    }
    if (document.hidden && level) {
      if (!document.title.startsWith('[!] ')) { document.title = `[!] ${document.title}`; attentionTitleMarked = true; }
    } else if (attentionTitleMarked && document.title.startsWith('[!] ')) {
      document.title = document.title.slice(4); attentionTitleMarked = false;
    } else if (!document.hidden) attentionTitleMarked = false;
  }
  const render = () => { updateAttention(); widget.render({ adapter, state, queue, logs, auto, diagnostics: () => ({ ...adapter.diagnostics(), scanMs: lastScanMs }), notes }); };
  function notice(text, options) { widget.notice(text, options); }
  async function persist({ clearLogs = false, saveNotes = false } = {}) {
    if (!state.bound || switching) return;
    const expected = identity(state), sequence = ++saveSequence;
    const response = await ZT.message({ type: 'SAVE_HISTORY', context: context(), seen: [...queue.seen].slice(-500), logs: logs.slice(0, 40),
      logEpoch, clearLogs, ...(progressCursor ? { progressCursor } : {}), ...(saveNotes ? { notes } : {}) });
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
    logs.unshift({ call: { ...item.call, args }, formatted: item.formatted || '', status, isAuto: Boolean(item.isAuto), time: new Date().toLocaleTimeString('id-ID'), error: item.error || '',
      ...(item.result?.undoId ? { undoId: item.result.undoId } : {}), ...(item.undone ? { undone: true } : {}) });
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
      const previousState = state;
      const changed = identity(res.state) !== identity(state);
      const policyChanged = !changed && res.state.policyRevision !== observedPolicyRevision;
      observedPolicyRevision = res.state.policyRevision;
      state = res.state;
      if (policyChanged) { lastProgressCheck = 0; clearTimeout(recoveryTimer); deliveryWait = null; auto.reset(); notice(''); }
      if (changed) {
        const promotedNewChat = Boolean(
          pendingPromotion
          && previousState.bound
          && previousState.bindingId === state.bindingId
          && previousState.workspaceId === state.workspaceId
          && previousState.serverId === state.serverId
          && previousState.conversationId?.includes('#')
          && state.conversationId && !state.conversationId.includes('#')
        );
        pendingPromotion = false; newChatActive = false; newChatUsers = [];
        clearTimeout(recoveryTimer); deliveryWait = null;
        const activeBlocks = initialized && promotedNewChat ? new Set(adapter.blocks({ activeOnly: true }).map(entry => entry.block)) : null;
        suppressed = initialized
          ? new WeakSet(adapter.blocks().filter(entry => !activeBlocks?.has(entry.block)).map(entry => entry.block))
          : new WeakSet();
        initialized = true;
        switching = true; checkedProgressCursor = null; dismissedProgress = null; progressCursor = null; reported = new WeakMap(); lastProgressCheck = 0; formatAttempts = 0; queue.reset(); logs = []; notes = ''; auto.reset(); armed = false;
        baseline = new WeakMap(adapter.responseNodes().map(node => [node, node.textContent])); oldUsers = new Map(adapter.userNodes().map(node => [node, adapter.userText(node)])); observations = new WeakMap(); conflicts.clear();
        path = location.pathname;
        const targetIdentity = identity(state);
        let historyError = false;
        if (state.bound) {
          const saved = await ZT.loadHistory(context());
          if (sequence !== syncSequence || targetIdentity !== identity(state) || path !== location.pathname) return;
          if (!saved.ok) { historyError = true; auto.pause(saved.error); notice(saved.error); }
          else {
            queue.reset(saved.history.seen || []); logs = saved.history.logs || []; notes = saved.history.notes || ''; logEpoch = saved.history.logEpoch || 0; progressCursor = saved.history.progressCursor || null;
          }
        }
        if (!historyError) notice('');
      }
      switching = false; render(); scan();
    } catch (err) { switching = true; auto.pause(err.message); notice(err.message); }
    finally { syncing = false; if (syncAgain) { syncAgain = false; setTimeout(sync, 0); } }
  }
  function arm() {
    if (!state.bound || switching) return;
    if (state.conversationId?.includes('#')) newChatActive = true;
    baseline = new WeakMap(adapter.responseNodes().map(node => [node, node.textContent])); oldUsers = new Map(adapter.userNodes().map(node => [node, adapter.userText(node)])); armed = true; auto.steps = 0; formatAttempts = 0;
    ZT.message({ type: 'RESET_AUTO_STEPS', context: context() });
  }
  function reconcileSent() {
    if (!queue.items.size) return;
    const receipts = adapter.userNodes().map(node => { const text = adapter.userText(node); return { node, text, receipt: ZT.deliveryReceipt(text) }; }).filter(x => x.receipt || x.text.startsWith('[BRIDGE_ERROR ') || x.text.startsWith('[WORKSPACE_SYNC '));
    for (const item of [...queue.items.values()]) {
      if (item.inserting || ['RUNNING', 'PREVIEWING'].includes(item.state)) continue;
      const submitted = (item.formatted && item.deliverySnapshot && adapter.findDelivery(item.formatted, item.deliverySnapshot)) || receipts.find(({ node, text, receipt }) => ((receipt?.id === item.call.id && (!receipt.tool || receipt.tool === item.call.tool) && (!item.formatted || ZT.matchesDelivery(text, item.formatted)))
        || (item.formatted && text.includes(item.formatted.trim())))
        && ((item.source?.isConnected && (item.source.compareDocumentPosition(node) & 4)) || (item.syncProgress && !item.priorUsers.has(node))));
      if (!submitted) continue;
      // A submitted result is a receipt, never a reason to execute the call again.
      item.formatted ||= adapter.userText(submitted.node);
      queue.finish(item); acknowledgeProgress(item.progressCursor || item.result?.progressCursor, false); addLog(item, 'SENT');
      if (auto.waiting?.kind === 'receipt') auto.waiting = null;
      notice('Terkirim · hasil dipindahkan ke riwayat.', { transient: true });
      if (item.stopReason) { auto.pause(item.stopReason, 'repeated'); notice(item.stopReason); item.stopReason = ''; }
      else if (auto.pauseKind === 'delivery') { auto.resume(); notice(''); }
    }
  }
  async function scan() {
    if (scanning || switching || !state.bound || path !== location.pathname) return;
    scanning = true;
    const scanStart = performance.now();
    try {
      reconcileSent();
      let waitForStable = false;
      const generating = adapter.isGenerating();
      for (const entry of adapter.blocks({ activeOnly: true })) {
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
          const diagnostic = { id: `bridge-format-${signature}`, tool: 'invalid_request', args: {} };
          const result = await queue.add(diagnostic, context());
          observation.admitted = true;
          if (result.cancelled) return;
          if (result.item) {
            const item = result.item;
            item.source = response; item.formatError = true; item.state = 'ERROR';
            item.result = { ok: false, error }; item.error = error;
            item.formatted = `[BRIDGE_ERROR id="${diagnostic.id}" type="invalid_request"]\n${error} Request tidak dieksekusi. Keluarkan ulang satu code block JSON valid dengan ID baru; jangan ulang penjelasan atau isi file di luar JSON.`;
            notice(state.autoPolicy.autoSend && formatAttempts >= 2
              ? 'Format request masih tidak valid. Batas 2 feedback otomatis tercapai; periksa request atau kirim feedback manual.'
              : 'Format request tidak valid. Request tidak dieksekusi.');
          }
          continue;
        }
        const result = await queue.add(call, context());
        if (result.cancelled || switching || path !== location.pathname) return;
        const queued = result.item || (!result.conflict && queue.items.get(call.id));
        if (queued) queued.source = response;
        observation.admitted = true;
        if (result.conflict && !conflicts.has(call.id)) {
          conflicts.add(call.id); auto.pause('ID call dipakai ulang dengan isi berbeda.');
          notice(`ID ${call.id} dipakai ulang dengan isi berbeda. Minta provider mengeluarkan call dengan ID baru.`);
        }
      }
      if (await publishSummary(generating)) waitForStable = true;
      if (state.conversationId?.includes('#')) { const users = adapter.userNodes(); if (users.length) newChatUsers = users; }
      if (waitForStable) { clearTimeout(scanTimer); scanTimer = setTimeout(scan, 1300); }
      lastScanMs = Math.round((performance.now() - scanStart) * 10) / 10;
      reconcileSent(); render(); processAuto();
    } catch (err) { auto.pause(`Pemindai dijeda: ${err.message}`); notice(auto.reason); }
    finally { lastScanMs = Math.round((performance.now() - scanStart) * 10) / 10; scanning = false; }
  }
  async function fresh(item) {
    if (!valid(item)) throw new Error('Konteks berubah. Permintaan lama dibatalkan.');
    const res = await ZT.message({ type: 'GET_TAB_STATE' });
    if (!res.ok || !valid(item) || identity(res.state) !== identity(item.context)) throw new Error('Workspace atau percakapan berubah.');
    state = res.state;
    return res.state;
  }
  async function prepare(item, isAuto = false) {
    if (!(await ensureProgress(null, true))) return false;
    if (!valid(item) || busyItem || item.formatError) return false;
    busyItem = item; item.state = 'PREVIEWING'; item.startedAt = Date.now(); item.lastElapsed = 0; item.error = null; item.isAuto = isAuto; render();
    try {
      await fresh(item);
      const res = await ZT.message({ type: 'PREVIEW_TOOL', context: item.context, call: item.call, progressCursor, isAuto });
      if (auto.waiting?.kind === 'connection') auto.waiting = null;
      if (!valid(item)) return false;
      if (!res.ok) throw new Error(res.error);
      item.preview = { ...res, expiresAt: Date.now() + res.expiresInSeconds * 1000 };
      item.state = 'PENDING'; return true;
    } catch (err) {
      if (valid(item)) {
        const advice = item.call.tool === 'write_file'
          ? 'Untuk file baru gunakan "expectedHash": "missing"; untuk file yang sudah ada, baca ulang dulu lalu pakai expectedHash terbarunya.'
          : 'Baca ulang file dan buat call baru dengan oldText unik serta expectedHash terbaru.';
        item.state = 'ERROR'; item.error = err.message; item.result = { ok: false, error: `Preview gagal; file belum diubah. ${err.message} ${advice}` };
        item.formatted = ZT.formatResult(item.call, item.result);
        if (isAuto) { auto.steps++; item.stopReason = auto.record(item.call, item.result); if (item.stopReason && !state.autoPolicy.autoInsert) { auto.pause(item.stopReason, 'repeated'); item.stopReason = ''; } }
        notice(err.message);
      }
      return false;
    } finally { if (busyItem === item) busyItem = null; render(); if (item.result) setTimeout(processAuto, 0); }
  }
  async function run(item, isAuto = false) {
    if (!(await ensureProgress(null, true))) return false;
    if (!valid(item) || busyItem || item.result || item.formatError) return false;
    if (ZT.editTools.has(item.call.tool) && !item.uncertain && (!item.preview || item.preview.expiresAt < Date.now())) {
      item.preview = null; item.state = 'PENDING'; notice('Preview diperlukan atau kedaluwarsa. Buat preview baru.'); render(); return false;
    }
    if (!isAuto && item.call.tool === 'run_command' && item.call.args.command === 'git' && ['commit', 'rm'].includes(item.call.args.args?.[0]) && !item.confirmed) return false;
    busyItem = item; item.state = 'RUNNING'; item.startedAt = Date.now(); item.lastElapsed = 0; item.error = null; item.isAuto = isAuto; render();
    try {
      const latest = await fresh(item);
      if (isAuto && (auto.paused || !ZT.autoEligible(item.call, latest.autoPolicy, latest))) throw new Error('Auto-Allow dimatikan.');
      const res = await ZT.message({ type: 'EXECUTE_TOOL', context: item.context, call: item.call, progressCursor, isAuto, approvalId: item.preview?.approvalId });
      if (auto.waiting?.kind === 'connection') auto.waiting = null;
      if (!valid(item)) { notice('Eksekusi selesai pada konteks sebelumnya. Output tidak disisipkan ke chat baru.'); return false; }
      if (res.needsSync) {
        busyItem = null; item.state = 'PENDING';
        await ensureProgress(res.progress, true); render(); setTimeout(processAuto, 0); return false;
      }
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
    if (result.diagnostic) {
      const diagnostic = ZT.cleanDeliveryDiagnostic(result.diagnostic);
      ZT.message({ type: 'REPORT_DELIVERY_DIAGNOSTIC', context: item.context, diagnostic }, 5000);
    }
    if (result.expectedDraft) item.pendingDraft = result.expectedDraft;
    if (result.dispatched && valid(item) && !auto.paused) {
      auto.waiting = { reason: result.error, kind: 'receipt' }; render(); return;
    }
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
      item.deliverySnapshot ||= adapter.captureDelivery(item.formatted);
      item.deliveryPhase = 'Memastikan hasil masuk…'; render();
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
          baseline = new WeakMap(adapter.responseNodes().map(node => [node, node.textContent])); oldUsers = new Map(adapter.userNodes().map(node => [node, adapter.userText(node)])); armed = true;
          if (item.syncProgress) for (const entry of adapter.blocks()) suppressed.add(entry.block);
          item.deliveryPhase = 'Mengirim…'; render();
          const response = await adapter.send(result.draft, () => !valid(item) || auto.paused || !state.autoPolicy.autoSend);
          if (response.receiptSnapshot) item.deliverySnapshot = response.receiptSnapshot;
          sent = response.ok; item.sendDispatched = Boolean(response.dispatched || sent);
          if (!sent) deliveryFailure(item, response, automatic);
        }
      }
      if (!valid(item)) return false;
      if (sent) { deliveryWait = null; auto.waiting = null; clearTimeout(recoveryTimer); queue.finish(item); acknowledgeProgress(item.progressCursor || item.result?.progressCursor, false); addLog(item, 'SENT');
      notice('Terkirim · hasil dipindahkan ke riwayat.', { transient: true }); }
      if (item.stopReason && (!automatic || sent || !latest.autoPolicy.autoSend)) { auto.pause(item.stopReason, 'repeated'); notice(item.stopReason); item.stopReason = ''; }
      render();
      if (!automatic && auto.pauseKind !== 'repeated') notice('Output masuk ke draft. Tekan Kirim untuk melanjutkan.', { transient: true });
      return true;
    } catch (err) { auto.pause(err.message, 'delivery'); notice(err.message); return false; }
    finally { item.inserting = false; item.deliveryPhase = null; reconcileSent(); render(); }
  }
  async function processAuto() {
    const policy = state.autoPolicy || ZT.defaultPolicy();
    if (auto.waiting?.nextAt > Date.now()) return;
    if (switching || !state.bound || busyItem || auto.busy || auto.paused || adapter.isGenerating()) return;
    // Never advance another operation while a dispatched result or execution remains uncertain.
    if ([...queue.items.values()].some(item => item.uncertain || item.sendDispatched)) return;
    // Deliver completed work first, even at the execution limit or after manual approval.
    const delivery = [...queue.items.values()].find(x => x.result && ['READY', 'ERROR', 'IN_DRAFT'].includes(x.state) && !x.sendDispatched
      && (!x.formatError || (policy.autoSend && (x.formatFeedbackCounted || formatAttempts < 2))) && policy.autoInsert && (x.state !== 'IN_DRAFT' || policy.autoSend));
    if (delivery) {
      auto.busy = true;
      try {
        if (delivery.formatError && !delivery.formatFeedbackCounted) { delivery.formatFeedbackCounted = true; formatAttempts++; }
        await insert(delivery, true);
      } finally { auto.busy = false; render(); }
      if (!auto.paused) setTimeout(processAuto, 300);
      return;
    }
    // Admission identifies current task requests. Execution follows the live
    // permissions only; there is no second, frozen permission on each item.
    for (const pending of [...queue.items.values()]) {
      if (pending.state === 'PENDING' && pending.source?.isConnected && !adapter.requestIsActive(pending.source)) {
        queue.finish(pending); addLog(pending, 'STALE');
      }
    }
    const item = [...queue.items.values()].find(x => x.state === 'PENDING' && ZT.autoEligible(x.call, policy, state));
    if (!item) return;
    if (!(await ensureProgress(null, true))) return;
    if (!auto.permitted(policy)) { render(); return; }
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
  function acknowledgeProgress(cursor, save = true) {
    if (!cursor || ZT.sameProgress(cursor, progressCursor)) return;
    if (progressCursor?.epoch === cursor.epoch && progressCursor.revision > cursor.revision) return;
    progressCursor = cursor; if (save) persist();
  }
  async function ensureProgress(snapshot, required = false) {
    if (!state.progress || switching || !state.bound) return true;
    if (!snapshot && Date.now() - lastProgressCheck < 500 && ZT.sameProgress(checkedProgressCursor, progressCursor)) return true;
    if ([...queue.items.values()].some(item => item.syncProgress)) return false;
    if (checkingProgress) return checkingProgress;
    const expected = identity(state);
    checkingProgress = (async () => {
      const packet = snapshot || await ZT.message({ type: 'GET_PROGRESS', context: context(), sinceCursor: progressCursor });
      lastProgressCheck = Date.now();
      if (identity(state) !== expected || switching) return false;
      if (!packet.ok && !packet.cursor) { auto.waiting = { kind: 'progress', reason: 'Menunggu sinkronisasi progres…', nextAt: Date.now() + 3000 }; render(); return false; }
      checkedProgressCursor = packet.cursor || null;
      if (auto.waiting?.kind === 'progress') auto.waiting = null;
      if (packet.supported === false) return true;
      if (!packet.cursor || ZT.sameProgress(packet.cursor, progressCursor)) return true;
      if (!required && ZT.sameProgress(packet.cursor, dismissedProgress)) return true;
      if (!packet.cursor.revision || (!packet.foreign && progressCursor)) { acknowledgeProgress(packet.cursor); return true; }
      // Old pending requests were reasoned from stale context. Do not execute them after syncing.
      for (const old of [...queue.items.values()]) if (!old.result && !['RUNNING', 'PREVIEWING'].includes(old.state)) {
        old.error = 'Dibatalkan: progres workspace berubah. AI perlu mengevaluasi ulang.';
        queue.finish(old); addLog(old, 'STALE');
      }
      for (const entry of adapter.blocks()) suppressed.add(entry.block);
      const id = `bridge-sync-${packet.cursor.epoch}-${packet.cursor.revision}`;
      queue.seen.delete(id); // Re-offer an unacknowledged sync after an explicit skip when work resumes.
      const added = await queue.add({ id, tool: 'workspace_sync', args: {} }, context());
      if (!added.item || switching || expected !== identity(state)) return false;
      const item = added.item;
      item.syncProgress = true; item.progressCursor = packet.cursor; item.priorUsers = new Map(adapter.userNodes().map(node => [node, adapter.userText(node)]));
      const sourceId = packet.events?.at(-1)?.author?.provider || packet.checkpoint?.author?.provider;
      item.syncSource = ZT.providerInfo.find(p => p.id === sourceId)?.name || sourceId || '';
      item.source = adapter.responseNodes().at(-1); item.state = 'READY';
      item.result = { ok: true, output: ZT.progressText(packet) };
      const bootstrap = !adapter.userNodes().some(node => adapter.userText(node).includes(ZT.prompt));
      item.formatted = `[WORKSPACE_SYNC id="${id}" revision="${packet.cursor.revision}"]\n${bootstrap ? ZT.prompt + '\n\n' : ''}${item.result.output}`;
      notice(state.autoPolicy.autoInsert && state.autoPolicy.autoSend ? 'Menyinkronkan progres terbaru…' : 'Ada progres terbaru. Sinkronkan konteks sebelum melanjutkan.'); render(); setTimeout(processAuto, 0);
      return false;
    })().finally(() => { checkingProgress = null; });
    return checkingProgress;
  }
  async function publishSummary(generating) {
    if (generating || !state.progress || !state.autoPolicy.autoEdit || !armed || !progressCursor || busyItem || auto.busy || auto.paused) return false;
    const response = adapter.responseNodes().at(-1), user = adapter.userNodes().at(-1);
    if (!response || baseline.get(response) === response.textContent || !adapter.afterNewUser(response, oldUsers) || /^\[WORKSPACE_SYNC\b/.test(user ? adapter.userText(user) : '')) return false;
    if ([...response.querySelectorAll('pre code, code')].some(code => code.textContent?.includes('"__agent_bridge__"'))) return false;
    const summary = adapter.summary(response); if (!summary) return false;
    let observation = reported.get(response);
    if (!observation || observation.text !== summary) { observation = { text: summary, since: Date.now(), attempts: 0 }; reported.set(response, observation); }
    if (observation.done) return false;
    if (observation.nextAt > Date.now()) return true;
    if (Date.now() - observation.since < 1200) return true;
    const expected = identity(state);
    const result = await ZT.message({ type: 'REPORT_PROGRESS', context: context(), args: { baseCursor: progressCursor, summary } });
    if (expected !== identity(state) || switching) return false;
    if (result.ok) { observation.done = true; acknowledgeProgress(result.progressCursor); }
    else if (result.needsSync) { observation.done = true; await ensureProgress(result.progress); }
    else if (++observation.attempts < 3) { observation.nextAt = Date.now() + 3000; return true; }
    return false;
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
    handoff: async (mode = 'handoff') => {
      const expected = identity(state), prompt = await bridgePrompt();
      const [progress, ctx] = await Promise.all([
        state.progress ? ZT.message({ type: 'GET_PROGRESS', context: context() }) : null,
        state.bound ? ZT.message({ type: 'GET_HANDOFF_CONTEXT', context: context() }, 2500) : null,
      ]);
      if (expected !== identity(state) || switching || path !== location.pathname) return notice('Workspace berubah. Salin Handoff lagi.');
      if (state.progress && !progress?.ok) return notice('Progres terbaru belum dapat dibaca. Coba Handoff saat koneksi pulih.');
      const touched = new Set();
      for (const l of logs) {
        if (ZT.editTools.has(l.call?.tool) && l.call.args?.filePath) touched.add(l.call.args.filePath);
        if (l.call?.tool === 'run_command' && l.call.args?.command === 'git' && ['add', 'rm'].includes(l.call.args.args?.[0])) {
          for (const arg of l.call.args.args.slice(1)) if (arg && !arg.startsWith('-')) touched.add(arg);
        }
      }
      for (const ev of progress?.events || []) {
        if (ev.author?.provider === state.provider && ev.author?.conversationId === state.conversationId && ev.target && !ev.target.includes(' ')) touched.add(ev.target);
      }
      const handsOffFiles = (ctx?.dirtyFiles || []).filter(file => !touched.has(file));
      const label = (ZT.HANDOFF_MODES?.[mode] || ZT.HANDOFF_MODES?.handoff)?.label || 'Handoff';
      await navigator.clipboard.writeText(ZT.handoff({ prompt, progress, mode, handsOffFiles, provider: adapter.name, workspace: state.workspace, notes, logs, turns: adapter.turns() }));
      notice(`Handoff (${label}) disalin. Paste di tab tujuan dengan workspace yang sama.`, { transient: true });
    },
    notes: async value => { notes = value; const res = await persist({ saveNotes: true }); if (res?.ok) notice('Catatan disimpan.', { transient: true }); else if (!state.bound) notice('Bind workspace sebelum menyimpan catatan.'); },
    pause: async () => {
      if (auto.paused) auto.resume(); else auto.pause('Dijeda olehmu.', 'manual');
      if (!auto.paused) { clearTimeout(recoveryTimer); deliveryWait = null; auto.reset(); arm(); await ZT.message({ type: 'RESET_AUTO_STEPS', context: context() }); }
      notice(auto.paused ? 'Dijeda. Operasi yang sudah berjalan tetap dapat selesai.' : '', { transient: true }); render(); processAuto();
    },
    off: async () => { auto.pause('Auto-Allow dimatikan.', 'manual'); armed = false; const res = await ZT.message({ type: 'DISABLE_AUTO_EMERGENCY', context: context() }); if (res.ok) await sync(); notice(res.ok ? 'Auto-Allow dimatikan.' : res.error, { transient: res.ok }); },
    clear: mode => {
      if (mode === 'logs') { logs = []; persist({ clearLogs: true }); }
      else for (const item of [...queue.items.values()]) if (!['RUNNING', 'PREVIEWING'].includes(item.state)) { if (item.syncProgress) dismissedProgress = item.progressCursor; queue.finish(item); addLog(item, 'SKIPPED'); }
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
    skip: item => { if (valid(item)) { if (item.syncProgress) dismissedProgress = item.progressCursor; queue.finish(item); addLog(item, 'SKIPPED'); render(); } },
    undo: async entry => {
      const undoId = entry.undoId || entry.result?.undoId;
      if (!undoId || entry.undone || !state.bound || switching || path !== location.pathname) return;
      const expected = identity(state);
      const res = await ZT.message({ type: 'UNDO_EDIT', context: context(), undoId });
      if (identity(state) !== expected || path !== location.pathname) return;
      if (!res.ok) return notice(res.error || 'Rollback gagal.');
      entry.undone = true;
      for (const item of queue.items.values()) if (item.result?.undoId === undoId) item.undone = true;
      for (const log of logs) if (log.undoId === undoId) log.undone = true;
      acknowledgeProgress(res.progressCursor, false);
      persist(); render();
      notice(res.deleted ? `File baru ${res.filePath} dihapus.` : `Perubahan pada ${res.filePath} dikembalikan.`, { transient: true });
    },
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
    let ed;
    if (mutations.every(m => widget.host === m.target || widget.host.contains(m.target)
      || ((ed ??= adapter.editor()), ed && (ed === m.target || ed.contains(m.target))))) return;
    clearTimeout(scanTimer); scanTimer = setTimeout(scan, 450);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'data-is-streaming', 'disabled', 'readonly', 'contenteditable', 'aria-disabled', 'aria-hidden', 'hidden', 'inert', 'class', 'style'] });
  pollTimer = setInterval(() => {
    if (path !== location.pathname) {
      pendingPromotion = Boolean(state.bound && state.conversationId?.includes('#') && (newChatActive || newChatUsers.some(node => node.isConnected)));
      switching = true;
      if (!pendingPromotion) { auto.pause('Percakapan berubah.'); notice('Percakapan berubah. Antrean lama dibatalkan.'); }
      armed = false; newChatActive = false; newChatUsers = []; queue.reset(); path = location.pathname;
      render(); sync();
      return;
    }
    if (switching || !state.bound) return;
    const hasDispatched = [...queue.items.values()].some(item => item.sendDispatched && !item.inserting);
    if (document.visibilityState === 'hidden' && !busyItem && !auto.waiting && !hasDispatched) return;
    if (hasDispatched) {
      const pending = queue.items.size; reconcileSent();
      if (queue.items.size !== pending) { auto.waiting = null; render(); processAuto(); }
    }
    if (state.progress && !busyItem && !auto.busy && !auto.paused && !adapter.isGenerating()
      && document.visibilityState !== 'hidden' && Date.now() - lastProgressCheck > 10000
      && ![...queue.items.values()].some(item => item.result)) ensureProgress().then(() => processAuto());
    if (busyItem && ['RUNNING', 'PREVIEWING'].includes(busyItem.state) && busyItem.startedAt) {
      const elapsed = Math.floor((Date.now() - busyItem.startedAt) / 1000);
      if (elapsed !== busyItem.lastElapsed) { busyItem.lastElapsed = elapsed; render(); }
    }
    if (auto.waiting && !auto.paused && (!auto.waiting.nextAt || auto.waiting.nextAt <= Date.now())) processAuto();
  }, 500);
  function wakeDelivery() {
    updateAttention();
    if (document.visibilityState === 'hidden' || switching || auto.paused || !state.bound) return;
    if (auto.waiting) auto.waiting.nextAt = 0;
    lastProgressCheck = 0;
    scan(); processAuto();
  }
  document.addEventListener('visibilitychange', wakeDelivery);
  window.addEventListener('focus', wakeDelivery);
  window.addEventListener('pagehide', () => { observer.disconnect(); clearInterval(pollTimer); clearTimeout(scanTimer); clearTimeout(recoveryTimer); });
  sync();
})();
