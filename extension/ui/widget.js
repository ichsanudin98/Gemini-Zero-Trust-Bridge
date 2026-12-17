ZT.createWidget = (actions) => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;color-scheme:dark';
  const shadow = host.attachShadow({ mode: 'closed' });
  document.documentElement.appendChild(host);
  shadow.innerHTML = `<style>:host { all: initial; }
* { box-sizing: border-box; }
.panel { --ink:#eff4f2; --muted:#adb9b6; --line:#384448; --accent:#77e0cc; width:min(420px,calc(100vw - 28px)); max-height:80vh; display:flex; flex-direction:column; overflow:hidden; color:var(--ink); background:#111416; border:1px solid var(--line); border-radius:16px; font:14px/1.5 'ZT Plex Sans',system-ui,sans-serif; font-synthesis:none; box-shadow:0 12px 32px #0005; }
header { padding:16px 18px 12px; background:#1a2225; }
.row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.grow { flex:1; min-width:0; }
.brand { display:flex; align-items:center; gap:10px; }
.brand img { width:28px; height:28px; }
#title { font-size:15px; font-weight:600; letter-spacing:-.2px; }
#workspace { font-size:12px; }
.tools { display:flex; gap:8px; margin-top:12px; }
button { font:inherit; font-size:14px; font-weight:600; color:var(--ink); border:1px solid #617872; background:transparent; border-radius:7px; padding:9px 12px; cursor:pointer; transition:background-color .15s, border-color .15s; }
button:hover { background:#252c30; }
button:disabled { opacity:.55; cursor:not-allowed; }
button:focus-visible,textarea:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.plain,#min,#pause,#off { border:0; color:var(--muted); background:transparent; font-size:13px; padding:7px 9px; }
.tools button,.tools select { border:1px solid #3c4b4f; background:#222c30; color:var(--ink); font:inherit; font-size:13px; font-weight:600; padding:6px 10px; border-radius:7px; }
#min { font-size:19px; width:34px; height:34px; padding:0; }
.tools button:hover { background:#2c383a; border-color:#617872; }
#min:hover,#pause:hover,#off:hover,.plain:hover { background:#2c383a; color:var(--ink); }
.primary,.blue { background:var(--accent); color:#102b27; border-color:var(--accent); min-height:44px; }
.primary:hover,.blue:hover { background:#a0eedc; }
.danger { color:#f3aaa4; border-color:transparent; }
.danger:hover { background:#3b2829; }
.section { padding:10px 18px; border-bottom:1px solid var(--line); }
#auto { font-size:13px; flex-wrap:nowrap; }
#autoSummary { overflow-wrap:anywhere; color:#cfdfd9; }
#auto[data-paused=true] #autoSummary { color:#f0cf8b; }
#pause,#off { padding:4px 7px; font-size:12px; }
#expand { overflow:auto; min-height:0; }
.tabs { gap:18px; padding:0 18px; flex-wrap:nowrap; }
.tabs button { border:0; border-bottom:2px solid transparent; border-radius:0; padding:12px 0; color:var(--muted); font-size:13px; white-space:nowrap; }
.tabs button[aria-pressed=true] { color:var(--accent); border-bottom-color:var(--accent); }
.tabs button:hover { background:transparent; color:var(--ink); }
.tabs #clear { font-size:12px; font-weight:400; margin-left:auto; white-space:normal; }
.count { margin-left:5px; padding:1px 5px; border-radius:4px; background:#30413d; color:#d2e6dc; font-size:11px; }
.body { min-height:40px; }
.empty { padding:20px 18px; margin:0; color:var(--muted); line-height:1.55; }
.unbound { padding:16px 18px; }
.unbound p { margin:0 0 8px; }
.unbound p:last-of-type { margin-bottom:10px; }
.unbound .plain { padding:5px 0; font-weight:500; }
.card { padding:18px; overflow-wrap:anywhere; border-bottom:1px solid var(--line); }
.card:last-child { border-bottom:0; }
h3 { margin:0; font-size:14px; font-weight:600; }
.activity-title { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px; }
.badge { font-size:12px; font-weight:600; padding:4px 8px; border-radius:6px; color:#f0cf8b; background:#3a3021; }
.ready .badge,.in-draft .badge { color:var(--accent); background:#203c36; }
.error .badge { color:#f3aaa4; background:#3b2829; }
.target { font-size:16px; font-weight:600; margin:8px 0 12px; color:var(--ink); }
.muted { color:var(--muted); font-size:13px; }
p { margin:10px 0; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; background:#090d0f; color:#c8d8d2; border:1px solid #303b3f; border-radius:7px; padding:12px; max-height:180px; overflow:auto; font:12px/1.65 'ZT JetBrains Mono',ui-monospace,monospace; }
.diff { max-height:280px; padding:0; }
.diff span { display:block; padding:1px 12px; min-height:1.65em; }
.diff .meta { color:#91a7a1; background:#182024; }
.diff .add { color:#a7dec0; background:#153329; }
.diff .remove { color:#e5b2b2; background:#352427; }
details { margin-top:12px; color:var(--muted); font-size:13px; }
summary { cursor:pointer; padding:3px 0; }
.card .actions { margin-top:16px; }
.actions > .primary,.actions > .blue { flex:1; }
.status-title { font-size:19px; letter-spacing:-.3px; }
.status-icon { width:36px; height:36px; display:flex; align-items:center; justify-content:center; border-radius:9px; color:#a8dfb5; background:#22362b; margin-bottom:14px; font-size:20px; }
.error .status-icon { color:#f3aaa4; background:#3b2829; }
.error-reason { padding:12px; border-radius:7px; color:#f3aaa4; background:#3b2829; font-size:13px; }
.delivery { color:var(--muted); line-height:1.55; }
.notice { padding:12px 18px; color:#cfdfd9; background:#203c36; font-size:14px; overflow-wrap:anywhere; }
.notice[data-tone=warn] { color:#f0cf8b; background:#3a3021; }
.notice[data-tone=error] { color:#f3aaa4; background:#3b2829; }
.selector-warn { margin:0; padding:9px 18px; color:#f0cf8b; background:#3a3021; font-size:12px; border-bottom:1px solid var(--line); }
.batch-bar { padding:10px 18px; border-bottom:1px solid var(--line); display:flex; align-items:center; justify-content:space-between; gap:8px; }
.utility { margin:0; padding:10px 18px; border-top:1px solid var(--line); }
.utility > summary { font-size:13px; }
.utility button { margin-top:8px; }
label { display:block; margin:10px 0 6px; }
textarea { width:100%; min-height:85px; resize:vertical; color:var(--ink); background:#252c30; border:1px solid #617872; border-radius:7px; padding:10px; font:inherit; }
input { accent-color:var(--accent); }
.confirm { color:#f3aaa4; }
.hidden { display:none!important; }
@media(prefers-reduced-motion:reduce) { button { transition:none; } }
</style><section class="panel" aria-label="Zero Trust Bridge">
    <header><div class="row"><div class="brand grow"><img id="brandIcon" alt=""><div class="grow"><div id="title">Zero Trust Bridge</div><div id="workspace" class="muted"></div></div></div><button id="min" aria-label="Minimalkan panel" aria-expanded="true">−</button></div>
      <div class="tools"><button id="prompt">Prompt</button><button id="handoff">Handoff</button><select id="handoffMode" aria-label="Mode handoff"><option value="handoff">Lanjutkan</option><option value="second_opinion">Second Opinion</option><option value="fix_review">Review &amp; Fix</option></select><button id="rotateTab" title="Buka tab baru dengan handoff lalu tutup tab lama untuk membebaskan RAM">Rotasi</button></div></header>
    <div id="expand">
      <div class="section row" id="auto"><span id="autoSummary" class="grow"></span><button id="pause">Jeda</button><button id="off">Off</button></div>
      <div class="section row tabs"><button id="pending" aria-pressed="true">Aktivitas</button><button id="logs" aria-pressed="false">Riwayat</button><span class="grow"></span><button id="clear">Lewati semua</button></div>
      <div id="body" class="body"></div>
      <details class="utility"><summary>Catatan &amp; diagnostik</summary><label for="notes">Catatan handoff</label><textarea id="notes" maxlength="4000" placeholder="Tujuan, progres, dan langkah berikutnya"></textarea><button id="saveNotes">Simpan catatan</button><div><button id="diagnostics">Diagnostik</button></div><p class="hidden" id="diagPanel"></p></details>
    </div><div id="notice" class="notice hidden" role="status" aria-live="polite"></div>
  </section>`;
  const $ = id => shadow.getElementById(id);
  $('brandIcon').src = chrome.runtime.getURL('icons/icon-48.png');
  const on = (id, fn) => $(id).addEventListener('click', event => { if (event.isTrusted) Promise.resolve(fn()).catch(err => notice(err.message)); });
  let noticeTimer;
  const notice = (text, { transient = false, tone } = {}) => {
    clearTimeout(noticeTimer);
    const resolvedTone = tone || (/gagal|error|ditolak|dipakai ulang|terlalu besar|belum dapat|berubah|tidak valid/i.test(text) ? 'error' : /dijeda|menunggu|progres terbaru|periksa|diunduh/i.test(text) ? 'warn' : 'info');
    $('notice').dataset.tone = resolvedTone;
    $('notice').textContent = text; $('notice').classList.toggle('hidden', !text);
    if (transient && text) noticeTimer = setTimeout(() => { $('notice').textContent = ''; $('notice').classList.add('hidden'); }, 3000);
  };
  let minimized = false, mode = 'pending', diagnosticsOpen = false, appearanceTouched = false;
  const utility = shadow.querySelector('.utility');
  function applyMinimized() {
    $('expand').classList.toggle('hidden', minimized); $('min').textContent = minimized ? '+' : '−';
    $('min').setAttribute('aria-expanded', String(!minimized)); $('min').setAttribute('aria-label', minimized ? 'Buka panel' : 'Minimalkan panel');
  }
  const saveAppearance = () => {
    appearanceTouched = true;
    chrome.storage.local.set({ ztPanelAppearance: { minimized, utilityOpen: utility.open } }).catch(() => {});
  };
  chrome.storage.local.get('ztPanelAppearance').then(data => {
    if (appearanceTouched) return;
    const saved = data.ztPanelAppearance || {}; minimized = saved.minimized === true;
    utility.open = saved.utilityOpen === true; applyMinimized();
  }).catch(() => {});
  utility.addEventListener('toggle', saveAppearance);
  // Preserve disclosure, scroll and keyboard state without retaining provider payloads.
  const entryViews = new Map();
  let renderScope = '';
  function rememberBody() {
    const body = $('body'), active = shadow.activeElement;
    const focus = active && body.contains(active) ? { key: active.closest('[data-entry]')?.dataset.entry,
      tag: active.tagName, text: active.textContent } : null;
    for (const entry of body.children) if (entry.dataset.entry) {
      entryViews.set(entry.dataset.entry, {
        details: [...(entry.tagName === 'DETAILS' ? [entry] : []), ...entry.querySelectorAll('details')].map(d => [d.querySelector('summary')?.textContent, d.open]),
        scroll: [...entry.querySelectorAll('pre')].map(pre => [pre.scrollTop, pre.scrollLeft]),
      });
    }
    while (entryViews.size > 200) entryViews.delete(entryViews.keys().next().value);
    const top = $('expand').getBoundingClientRect().top;
    const anchor = [...body.children].find(entry => entry.dataset.entry && entry.getBoundingClientRect().bottom > top);
    return { focus, scroll: $('expand').scrollTop, anchor: anchor && { key: anchor.dataset.entry, offset: anchor.getBoundingClientRect().top - top } };
  }
  function restoreBody(saved) {
    for (const entry of $('body').children) {
      const view = entryViews.get(entry.dataset.entry);
      if (view) {
        for (const d of [...(entry.tagName === 'DETAILS' ? [entry] : []), ...entry.querySelectorAll('details')]) {
          const prior = view.details.find(([label]) => label === d.querySelector('summary')?.textContent);
          if (prior) d.open = prior[1];
        }
        [...entry.querySelectorAll('pre')].forEach((pre, i) => { if (view.scroll[i]) [pre.scrollTop, pre.scrollLeft] = view.scroll[i]; });
      }
      if (saved.focus?.key && saved.focus.key === entry.dataset.entry) {
        const candidates = [...entry.querySelectorAll(saved.focus.tag)];
        const target = candidates.find(node => node.textContent === saved.focus.text) || entry.querySelector('h3,summary');
        if (target && !target.disabled) { if (target.tagName === 'H3') target.tabIndex = -1; target.focus({ preventScroll: true }); }
      }
    }
    $('expand').scrollTop = saved.scroll;
    if (saved.scroll > 0 && saved.anchor) {
      const anchor = [...$('body').children].find(entry => entry.dataset.entry === saved.anchor.key);
      if (anchor) $('expand').scrollTop += anchor.getBoundingClientRect().top - $('expand').getBoundingClientRect().top - saved.anchor.offset;
    }
  }
  on('min', () => { minimized = !minimized; applyMinimized(); saveAppearance(); });
  on('prompt', actions.prompt); on('handoff', () => actions.handoff($('handoffMode').value)); on('rotateTab', () => actions.rotateTab?.($('handoffMode').value)); on('pause', actions.pause); on('off', actions.off);
  on('diagnostics', () => { diagnosticsOpen = !diagnosticsOpen; $('diagPanel').classList.toggle('hidden', !diagnosticsOpen); actions.refresh(); });
  on('pending', () => { mode = 'pending'; actions.refresh(); }); on('logs', () => { mode = 'logs'; actions.refresh(); });
  on('clear', () => actions.clear(mode)); on('saveNotes', () => actions.notes($('notes').value));
  const el = (tag, text, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; return node; };
  const button = (text, fn, cls, disabled = false) => {
    const btn = el('button', text, cls); btn.disabled = disabled;
    btn.addEventListener('click', event => { if (event.isTrusted) Promise.resolve(fn()).catch(err => notice(err.message)); }); return btn;
  };
  const labels = { read_progress: 'Baca progres', update_progress: 'Simpan progres', workspace_sync: 'Sinkronisasi konteks', list_skills: 'Cari skill lokal', read_skill: 'Baca skill', list_files: 'Daftar file', read_file: 'Baca file', read_files: 'Baca beberapa file', file_outline: 'Outline file', search_text: 'Cari teks', patch_file: 'Ubah file', write_file: 'Tulis file', delete_file: 'Hapus file', move_file: 'Pindah file', run_command: 'Jalankan perintah' };
  const states = { PENDING: 'Perlu persetujuan', PREVIEWING: 'Menyiapkan diff…', RUNNING: 'Menjalankan…', READY: 'Hasil siap', IN_DRAFT: 'Di draft', ERROR: 'Perlu diperiksa' };
  const historyStates = { STALE: 'Dibatalkan · konteks berubah', SENT: 'Terkirim', SKIPPED: 'Dilewati', REJECTED: 'Ditolak', ERROR: 'Gagal', OK: 'Selesai' };
  function renderDiff(diff) {
    const pre = el('pre', undefined, 'diff'); pre.setAttribute('aria-label', 'Diff perubahan');
    for (const line of String(diff).split('\n')) pre.append(el('span', line || ' ', line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++') ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : ''));
    return pre;
  }
  const tabLabel = (id, text, count) => { $(id).replaceChildren(document.createTextNode(text), el('span', String(count), 'count')); };
  const toolsBar = shadow.querySelector('.tools'), tabsBar = shadow.querySelector('.tabs');
  let lastBodyKey = '';
  const argsKeyCache = new WeakMap();
  const argsKey = args => {
    if (!args || typeof args !== 'object') return '';
    let cached = argsKeyCache.get(args);
    if (cached === undefined) {
      const text = JSON.stringify(args);
      cached = `${text.length}:${text.slice(0, 120)}:${text.slice(-64)}`;
      argsKeyCache.set(args, cached);
    }
    return cached;
  };
  function render({ adapter, state, queue, logs, auto, diagnostics, notes }) {
    $('title').textContent = 'Zero Trust Bridge';
    $('workspace').textContent = state.bound ? `${state.workspace} · ${adapter.name} · :${state.port}${state.serverOnline === false ? ' · offline' : ''}${state.dockerMode ? ' · Docker' : ''}` : 'Belum terhubung';
    if (shadow.activeElement !== $('notes')) $('notes').value = notes || '';
    const p = state.autoPolicy || ZT.defaultPolicy(), autoOn = p.autoRead || p.autoEdit || p.autoTasks || p.autoInsert;
    toolsBar.classList.toggle('hidden', !state.bound);
    tabsBar.classList.toggle('hidden', !state.bound);
    utility.classList.toggle('hidden', !state.bound);
    $('auto').classList.toggle('hidden', !state.bound);
    $('auto').dataset.paused = String(auto.paused && autoOn && auto.pauseKind !== 'manual');
    $('autoSummary').textContent = `${!autoOn ? 'Otomatisasi mati' : auto.paused ? auto.pauseKind === 'manual' ? 'Dijeda' : 'Perlu perhatian' : auto.waiting ? auto.waiting.reason : ZT.policyLabel(p)}${p.maxSteps > 0 ? ` · ${auto.steps}/${p.maxSteps}` : ''}${auto.paused && autoOn ? ` · ${auto.reason || 'Periksa hasil atau draft.'}` : ''}`;
    $('pause').textContent = auto.paused ? 'Lanjutkan' : 'Jeda';
    $('pause').hidden = !autoOn; $('off').hidden = !autoOn;
    let diagText = '', selectorWarn = '';
    if (diagnosticsOpen || state.bound || !state.bound) {
      const diag = typeof diagnostics === 'function' ? diagnostics() : diagnostics;
      if (diag?.selectorIssues?.length) {
        selectorWarn = `Selector ${diag.provider || 'halaman'} berubah (${diag.selectorIssues.join(', ')}). Cek Diagnostik atau gunakan Salin/.txt.`;
      }
      if (diagnosticsOpen || !state.bound) {
        const selectorStatus = diag?.selectorIssues?.length ? `PERINGATAN (${diag.selectorIssues.join(', ')})` : 'OK';
        diagText = `Provider: ${diag?.provider || '-'} | Build: ${diag?.build || 'unknown'} | Selector: ${selectorStatus} | Editor: ${diag?.editor ? 'OK' : 'tidak ditemukan'} | Kirim: ${diag?.send ? 'ditemukan' : 'belum siap'} | Respons asisten: ${diag?.responses ?? 0}${Number.isFinite(diag?.scanMs) ? ` | Scan: ${diag.scanMs} ms` : ''} | Generating: ${diag?.generating ? `ya (${diag.generatingBy || '?'})` : 'tidak'} | Draft: ${diag?.draft ? 'ada' : 'kosong'}. Jika selector berubah, gunakan Copy/.txt. ${diag?.delivery ? ` Verifikasi editor: ${JSON.stringify(ZT.cleanDeliveryDiagnostic(diag.delivery))}.` : ''} CLI di host menjalankan kode proyek dengan hak user; Docker mengisolasi proses, bukan file sensitif dalam mount.`;
        $('diagPanel').textContent = diagText;
      }
    }
    const serverOffline = Boolean(state.bound && state.serverOnline === false);
    const manualReads = mode === 'pending' && state.bound && !serverOffline
      ? [...queue.items.values()].filter(item => item.state === 'PENDING' && !item.result && ZT.readTools?.has(item.call.tool) && !ZT.autoEligible(item.call, p, state))
      : [];
    tabLabel('pending', 'Aktivitas', queue.items.size); tabLabel('logs', 'Riwayat', logs.length);
    $('pending').setAttribute('aria-pressed', String(mode === 'pending')); $('logs').setAttribute('aria-pressed', String(mode === 'logs'));
    $('clear').textContent = mode === 'pending' ? 'Lewati semua' : 'Hapus riwayat';
    $('clear').classList.toggle('hidden', mode === 'pending' ? !queue.items.size : !logs.length);
    const nextScope = JSON.stringify([state.bindingId, state.workspaceId, state.provider, state.conversationId, state.path]);
    const queueKey = [...queue.items.values()].map(item => [item.call.id, argsKey(item.call.args), item.state, item.error || '', item.deliveryPhase || '', item.fileAttached || '', item.formatted?.length || 0, Boolean(item.confirmed), Boolean(item.undone), Boolean(item.inserting), Boolean(item.sendDispatched), Boolean(item.pendingDraft), Boolean(item.preview), Boolean(item.result), Boolean(item.result?.ok), item.result?.error || '']);
    const logsKey = `${logs.length}:${logs[0]?.call?.id || ''}:${logs.map(l => l.undone ? 1 : 0).join('')}`;
    const nextBodyKey = JSON.stringify([nextScope, Boolean(state.bound), serverOffline, state.serverError || '', mode, diagnosticsOpen && !state.bound ? diagText : diagnosticsOpen, selectorWarn, manualReads.length, p, Boolean(state.allowGitWrite), auto.paused, auto.pauseKind, auto.reason || '', auto.waiting?.kind || '', auto.waiting?.reason || '', queueKey, logsKey]);
    if (nextBodyKey === lastBodyKey) {
      for (const badge of $('body').querySelectorAll('.badge[data-elapsed-for]')) {
        const item = queue.items.get(badge.dataset.elapsedFor);
        if (item && ['RUNNING', 'PREVIEWING'].includes(item.state)) {
          const elapsed = item.startedAt ? Math.floor((Date.now() - item.startedAt) / 1000) : 0;
          badge.textContent = `${states[item.state] || item.state}${elapsed >= 1 ? ` (${elapsed} dtk)` : ''}`;
        }
      }
      for (const pre of $('body').querySelectorAll('pre[data-live-for]')) {
        const item = queue.items.get(pre.dataset.liveFor);
        if (item && item.state === 'RUNNING' && item.liveOutput) {
          pre.hidden = false;
          if (pre.textContent !== item.liveOutput) { pre.textContent = item.liveOutput; pre.scrollTop = pre.scrollHeight; }
        } else {
          pre.hidden = true;
        }
      }
      return;
    }
    const savedView = nextScope === renderScope ? rememberBody() : { focus: null, scroll: 0 };
    if (nextScope !== renderScope) entryViews.clear();
    renderScope = nextScope;
    lastBodyKey = nextBodyKey;
    const body = $('body'); body.replaceChildren();
    if (!state.bound) {
      const box = el('div', undefined, 'unbound');
      box.append(
        el('p', 'Tab ini belum terhubung ke workspace.'),
        el('p', 'Klik ikon Zero Trust Bridge di toolbar Chrome untuk menghubungkan, lalu mulai dari mode Manual atau Baca.', 'muted'),
        button(diagnosticsOpen ? 'Sembunyikan diagnostik' : 'Diagnostik halaman', () => {
          diagnosticsOpen = !diagnosticsOpen; $('diagPanel').classList.toggle('hidden', !diagnosticsOpen); actions.refresh();
        }, 'plain'),
      );
      if (diagnosticsOpen) box.append(el('p', diagText, 'muted'));
      body.append(box);
      restoreBody(savedView);
      return;
    }
    if (serverOffline) {
      const offlineWarn = el('p', state.serverError || 'Server lokal offline atau sesi berubah. Jalankan server lalu cek di popup ekstensi.', 'selector-warn');
      offlineWarn.setAttribute('role', 'status');
      body.append(offlineWarn);
    }
    if (selectorWarn) {
      const warn = el('p', selectorWarn, 'selector-warn');
      warn.setAttribute('role', 'status');
      body.append(warn);
    }
    if (mode === 'pending') {
      const turns = adapter.turnCount?.() || 0;
      if (turns >= 30 && actions.rotateTab && !queue.items.size) {
        const rotateBar = el('div', undefined, 'batch-bar');
        rotateBar.append(
          el('span', `Chat cukup panjang (${turns} turn). Rotasi tab untuk segarkan RAM.`, 'muted'),
          button('Rotasi Tab', () => actions.rotateTab($('handoffMode').value)),
        );
        body.append(rotateBar);
      }
      if (manualReads.length >= 2 && actions.runReads) {
        const batchBar = el('div', undefined, 'batch-bar');
        batchBar.append(
          el('span', `${manualReads.length} permintaan baca menunggu persetujuan`, 'muted'),
          button(`Jalankan ${manualReads.length} baca`, () => actions.runReads(manualReads), 'blue'),
        );
        body.append(batchBar);
      }
      if (!queue.items.size) body.append(el('p', logs.length ? 'Siap menerima permintaan berikutnya dari AI.' : 'Siap. Klik Prompt di atas, lalu tempel bersama tugasmu di chat.', 'empty'));
      for (const item of [...queue.items.values()].reverse()) {
        const failed = item.result ? !item.result.ok : item.state === 'ERROR';
        const permittedAuto = ZT.autoEligible(item.call, p, state), queuedAuto = permittedAuto;
        const awaitingReceipt = [...queue.items.values()].some(entry => entry.sendDispatched);
        const pendingLabel = queuedAuto ? auto.paused ? 'Dijeda' : awaitingReceipt ? 'Menunggu konfirmasi' : 'Antrean otomatis' : 'Perlu persetujuan';
        const delivered = item.state === 'IN_DRAFT', completed = Boolean(item.result);
        const card = el('article', undefined, `card ${failed ? 'error' : delivered ? 'in-draft' : completed ? 'ready' : ''}`);
        card.dataset.entry = `pending:${item.call.id}`;
        const inlineLimit = ZT.INLINE_RESULT_LIMIT || 2500;
        const overInline = Boolean(item.result && !item.syncProgress && (item.formatted?.length || 0) > inlineLimit);
        const target = item.syncProgress ? `${item.syncSource ? `Dari ${item.syncSource} · ` : ''}Revisi ${item.progressCursor.revision}` : item.result?.skill?.name ? `${item.result.skill.name} · ${item.call.args.path || 'SKILL.md'}` : ZT.target(item.call);
        if (completed) {
          const symbol = el('div', failed ? '!' : '✓', 'status-icon'); symbol.setAttribute('aria-hidden', 'true'); card.append(symbol);
          card.append(el('h3', item.syncProgress ? 'Progres terbaru siap' : item.formatError ? 'Format request tidak valid' : item.rejected ? 'Permintaan ditolak' : failed ? 'Permintaan belum berhasil' : item.result.unchanged ? 'File tidak berubah' : ZT.editTools.has(item.call.tool) ? 'Perubahan diterapkan' : 'Hasil siap', 'status-title'));
          if (!item.formatError) card.append(el('p', target, 'muted'));
          if (failed) {
            const errText = item.result.error || item.error || 'Periksa detail error.';
            card.append(el('p', errText, 'error-reason'));
            const hint = ZT.errorHint?.(errText);
            if (hint) card.append(el('p', `Petunjuk: ${hint}`, 'muted'));
          }
          const delivery = item.deliveryPhase
            || (item.pendingDraft ? 'Hasil sudah dicoba dimasukkan. Isi draft belum terverifikasi lengkap.' : '')
            || (delivered
              ? item.sendDispatched
                ? 'Menunggu konfirmasi pesan terkirim. Diperiksa otomatis tanpa mengirim ulang.'
                : `${failed ? 'Error' : 'Hasil'} sudah masuk draft ${adapter.name}. Kirim di chat untuk melanjutkan.`
              : overInline
                ? `Output ${item.formatted.length} karakter (> batas inline ${inlineLimit}). Saat dikirim dipotong inline per baris; versi utuh tersedia di Lainnya.`
                : `${failed ? 'Error' : 'Hasil'} siap dimasukkan ke chat${failed ? ' agar AI dapat memperbaiki permintaannya' : ''}.`);
          card.append(el('p', delivery, 'delivery'));
        } else {
          const heading = el('div', undefined, 'activity-title');
          const elapsed = item.startedAt && ['RUNNING', 'PREVIEWING'].includes(item.state) ? Math.floor((Date.now() - item.startedAt) / 1000) : 0;
          const stateBadge = item.state === 'PENDING' ? pendingLabel : `${states[item.state] || item.state}${elapsed >= 1 ? ` (${elapsed} dtk)` : ''}`;
          const badge = el('span', stateBadge, 'badge');
          if (['RUNNING', 'PREVIEWING'].includes(item.state)) badge.dataset.elapsedFor = item.call.id;
          heading.append(el('h3', labels[item.call.tool] || item.call.tool), badge); card.append(heading, el('div', target, 'target'));
          if (item.state === 'PENDING' && queuedAuto && awaitingReceipt) card.append(el('p', 'Menunggu hasil sebelumnya tercatat terkirim. Akan lanjut otomatis.', 'muted'));
          if (item.call.tool === 'run_command') {
            const kind = ZT.commandKind(item.call);
            const reason = kind === 'manual' ? 'Perintah ini membutuhkan persetujuan, meskipun otomatisasi aktif.' : ['task', 'git-local'].includes(kind) && !p.autoTasks ? 'Perintah rutin. Aktifkan Baca + edit atau opsi perintah rutin di popup agar berjalan otomatis.' : kind === 'git-local' && !state.allowGitWrite ? 'Izinkan perubahan Git lokal pada Akses perintah agar add/commit dapat otomatis.' : kind === 'task' && !ZT.autoEligible(item.call, p, state) ? 'Toolchain perintah ini belum diizinkan pada workspace.' : '';
            if (reason) card.append(el('p', reason, 'muted'));
            if (item.state === 'RUNNING') {
              const live = el('pre', item.liveOutput || '');
              live.dataset.liveFor = item.call.id;
              live.hidden = !item.liveOutput;
              card.append(live);
            }
          }
          if (item.error) {
            card.append(el('p', item.error, 'error-reason'));
            const hint = ZT.errorHint?.(item.error);
            if (hint) card.append(el('p', `Petunjuk: ${hint}`, 'muted'));
          }
        }
        if (item.preview) {
          if (completed) { const details = el('details'); details.append(el('summary', 'Lihat perubahan'), renderDiff(item.preview.diff)); card.append(details); }
          else { card.append(renderDiff(item.preview.diff), el('p', 'Versi file cocok saat preview. Diperiksa kembali sebelum diterapkan.', 'muted')); }
        }
        if (!item.formatError && !item.syncProgress) {
          const requestDetails = el('details'); requestDetails.append(el('summary', 'Detail permintaan'), el('pre', JSON.stringify(item.call, null, 2))); card.append(requestDetails);
        }
        if (item.result && !item.formatError) {
          const output = item.result.ok ? item.result.output : item.result.error;
          const resultDetails = el('details'); resultDetails.append(el('summary', item.syncProgress ? 'Lihat progres terbaru' : item.result.ok ? 'Lihat hasil tool' : 'Detail error'), el('pre', output)); card.append(resultDetails);
        }
        const row = el('div', undefined, 'row actions'), busy = item.inserting || ['RUNNING', 'PREVIEWING'].includes(item.state);
        if (item.state === 'IN_DRAFT') {
          row.append(button('Kembali ke chat', actions.focusChat));
        } else if (item.state === 'READY' || item.state === 'ERROR') {
          if (item.result) row.append(button(item.deliveryPhase || (item.pendingDraft ? 'Periksa draft lagi' : '') || (item.syncProgress ? 'Sinkronkan konteks' : item.formatError ? 'Minta AI memperbaiki' : item.result.ok ? 'Masukkan ke draft' : 'Masukkan error ke draft'), () => actions.insert(item), 'blue', busy || Boolean(item.inserting)));
          if (item.uncertain) row.append(button('Periksa hasil', () => actions.run(item), 'primary', busy));
          if (!item.result && !item.uncertain) row.append(button(ZT.editTools.has(item.call.tool) ? 'Siapkan ulang diff' : 'Coba lagi', () => ZT.editTools.has(item.call.tool) ? actions.prepare(item) : actions.run(item), '', busy));
        } else {
          const edit = ZT.editTools.has(item.call.tool);
          if (edit && !item.preview) row.append(button('Lihat perubahan', () => actions.prepare(item), 'blue', busy || !state.bound));
          else {
            const risky = item.call.tool === 'run_command' && item.call.args.command === 'git' && ['commit', 'rm'].includes(item.call.args.args?.[0]);
            const isDelete = item.call.tool === 'delete_file';
            if (risky) {
              const label = el('label', undefined, 'confirm'), cb = el('input'); cb.type = 'checkbox'; cb.checked = Boolean(item.confirmed);
              cb.addEventListener('change', event => { if (event.isTrusted) { item.confirmed = cb.checked; actions.refresh(); } });
              label.append(cb, document.createTextNode(' Saya sudah memeriksa dan menyetujui aksi Git ini')); card.append(label);
            }
            const actionLabel = busy ? 'Memproses…' : queuedAuto && !auto.paused ? 'Menunggu otomatis…' : isDelete ? 'Hapus file' : edit ? 'Terapkan perubahan' : 'Jalankan';
            row.append(button(actionLabel, () => actions.run(item), risky || isDelete ? 'danger' : 'primary', busy || (queuedAuto && !auto.paused) || !state.bound || (risky && !item.confirmed)));
          }
        }
        if (!item.result) row.append(button('Tolak', () => actions.reject(item), 'danger', busy));
        const more = el('details'); more.append(el('summary', 'Lainnya'));
        const extra = el('div', undefined, 'row');
        if (item.result) {
          if (overInline && actions.attach) extra.append(button('Lampirkan file', () => actions.attach(item), '', busy));
          extra.append(button('Salin hasil', () => actions.copy(item)), button('Unduh .txt', () => actions.download(item)));
        }
        if (item.result?.ok && item.result?.undoId && !item.undone) extra.append(button('Urungkan edit', () => actions.undo(item), 'danger', busy));
        if (item.preview) extra.append(button('Unduh diff', () => actions.downloadDiff(item), '', busy));
        extra.append(button('Lewati', () => actions.skip(item), '', busy)); more.append(extra);
        card.append(row, more); body.append(card);
      }
    } else {
      if (!logs.length) body.append(el('p', 'Belum ada riwayat pada percakapan dan workspace ini.', 'empty'));
      for (const log of logs) {
        const details = el('details', undefined, 'card');
        details.dataset.entry = `log:${log.call.id}`;
        const summary = el('summary', `${historyStates[log.status] || log.status} · ${labels[log.call.tool] || log.call.tool} · ${log.time}${log.isAuto ? ' · otomatis' : ''}${log.undone ? ' · dikembalikan' : ''}`);
        const contentSlot = el('div');
        const row = el('div', undefined, 'row');
        const largeLog = (log.formatted?.length || 0) > (ZT.INLINE_RESULT_LIMIT || 2500);
        row.append(button('Masukkan ke draft', () => actions.reinsert(log), 'blue'), ...(largeLog && actions.attach ? [button('Lampirkan file', () => actions.attach(log))] : []), button('Salin hasil', () => actions.copy(log)), button('Unduh .txt', () => actions.download(log)));
        if (log.undoId && !log.undone) row.append(button('Urungkan edit', () => actions.undo(log), 'danger'));
        const hydrate = () => {
          if (details.dataset.hydrated) return;
          details.dataset.hydrated = '1';
          const bodyText = log.formatted || log.error || '';
          contentSlot.append(el('pre', JSON.stringify(log.call.args, null, 2)), el('pre', bodyText));
          const hint = (log.status === 'ERROR' || log.error || log.formatted?.includes('status="ERROR"')) ? ZT.errorHint?.(log.error || bodyText) : '';
          if (hint) contentSlot.append(el('p', `Petunjuk: ${hint}`, 'muted'));
        };
        details.addEventListener('toggle', () => { if (details.open) hydrate(); });
        details.append(summary, contentSlot, row); body.append(details);
        if (entryViews.get(details.dataset.entry)?.details?.[0]?.[1]) hydrate();
      }
    }
    restoreBody(savedView);
  }
  return { render, notice, host };
};
