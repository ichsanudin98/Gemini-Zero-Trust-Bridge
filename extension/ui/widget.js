ZT.createWidget = (actions) => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;color-scheme:dark';
  const shadow = host.attachShadow({ mode: 'closed' });
  document.documentElement.appendChild(host);
  shadow.innerHTML = `<style>
    :host{all:initial} *{box-sizing:border-box} .panel{width:min(410px,calc(100vw - 28px));max-height:80vh;display:flex;flex-direction:column;background:#0f172a;color:#e2e8f0;border:1px solid #475569;border-radius:12px;font:12px system-ui,sans-serif;box-shadow:0 12px 32px #0008;overflow:hidden}
    header{padding:10px;background:#1e293b} .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap} strong{overflow-wrap:anywhere} .grow{flex:1} button{font:inherit;font-weight:600;background:#334155;color:#f1f5f9;border:1px solid #64748b;border-radius:5px;padding:5px 8px;cursor:pointer}button:hover{background:#475569}button:disabled{opacity:.5;cursor:not-allowed}button:focus-visible,textarea:focus-visible,input:focus-visible{outline:2px solid #7dd3fc;outline-offset:2px}.primary{background:#166534}.danger{background:#991b1b}.blue{background:#1e40af} .muted{color:#cbd5e1;font-size:11px}.section{padding:8px 10px;border-bottom:1px solid #334155}.body{padding:8px;overflow:auto;min-height:40px}.card{border:1px solid #475569;border-left:3px solid #eab308;border-radius:7px;padding:9px;margin-bottom:8px;overflow-wrap:anywhere}.card.ready{border-left-color:#60a5fa}.card.error{border-left-color:#f87171}.card .row{margin-top:7px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#020617;padding:8px;max-height:180px;overflow:auto;font:11px ui-monospace,monospace} .diff{max-height:300px}.notice{padding:8px 10px;background:#172554;color:#dbeafe;overflow-wrap:anywhere}.tabs button[aria-pressed=true]{background:#1d4ed8}details{margin-top:6px}summary{cursor:pointer;padding:3px}label{display:block;margin:6px 0}textarea{width:100%;min-height:75px;background:#020617;color:#f1f5f9;border:1px solid #64748b;border-radius:5px;padding:6px;font:inherit}.hidden{display:none!important}.badge{color:#fde68a;font-size:10px}input{accent-color:#38bdf8} .confirm{color:#fecaca}
  </style><section class="panel" aria-label="Zero Trust Bridge">
    <header><div class="row"><strong id="title" class="grow">🛡️ Zero Trust Bridge</strong><button id="min" aria-label="Minimalkan panel">−</button></div>
      <div id="workspace" class="muted"></div><div class="row"><button id="prompt">Prompt</button><button id="handoff">Handoff</button><button id="diagnostics">Diagnostik</button></div></header>
    <div id="expand">
      <div class="section row" id="auto"><span id="autoSummary" class="grow"></span><button id="pause">Pause</button><button id="off" class="danger">Off</button></div>
      <div class="section hidden" id="diagPanel"></div>
      <details class="section"><summary>Catatan handoff</summary><label for="notes">Tujuan, progres, validasi, dan langkah berikutnya</label><textarea id="notes" maxlength="4000" placeholder="Catatan ini ikut Handoff lintas provider"></textarea><button id="saveNotes">Simpan catatan</button></details>
      <div class="section row tabs"><button id="pending" aria-pressed="true">Pending</button><button id="logs" aria-pressed="false">Log</button><span class="grow"></span><button id="clear">Skip Semua</button></div>
      <div id="body" class="body"></div>
    </div><div id="notice" class="notice" role="status" aria-live="polite">Memuat bridge…</div>
  </section>`;
  const $ = id => shadow.getElementById(id);
  const on = (id, fn) => $(id).addEventListener('click', event => { if (event.isTrusted) Promise.resolve(fn()).catch(err => notice(err.message)); });
  const notice = text => { $('notice').textContent = text; };
  let minimized = false, mode = 'pending', diagnosticsOpen = false;
  on('min', () => { minimized = !minimized; $('expand').classList.toggle('hidden', minimized); $('min').textContent = minimized ? '+' : '−'; $('min').setAttribute('aria-label', minimized ? 'Buka panel' : 'Minimalkan panel'); });
  on('prompt', actions.prompt); on('handoff', actions.handoff); on('pause', actions.pause); on('off', actions.off);
  on('diagnostics', () => { diagnosticsOpen = !diagnosticsOpen; $('diagPanel').classList.toggle('hidden', !diagnosticsOpen); actions.refresh(); });
  on('pending', () => { mode = 'pending'; actions.refresh(); }); on('logs', () => { mode = 'logs'; actions.refresh(); });
  on('clear', () => actions.clear(mode)); on('saveNotes', () => actions.notes($('notes').value));
  const el = (tag, text, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; return node; };
  const button = (text, fn, cls, disabled = false) => {
    const btn = el('button', text, cls); btn.disabled = disabled;
    btn.addEventListener('click', event => { if (event.isTrusted) Promise.resolve(fn()).catch(err => notice(err.message)); }); return btn;
  };
  function render({ adapter, state, queue, logs, auto, diagnostics, notes }) {
    $('title').textContent = `🛡️ Zero Trust Bridge · ${adapter.name}`;
    $('workspace').textContent = state.bound ? `${state.workspace} :${state.port} · ${state.profile}${state.dockerMode ? ' · Docker' : ''}` : 'Belum terikat — buka popup ekstensi';
    if (shadow.activeElement !== $('notes')) $('notes').value = notes || '';
    const p = state.autoPolicy || ZT.defaultPolicy(), autoOn = p.autoRead || p.autoEdit;
    $('auto').classList.toggle('hidden', !autoOn);
    $('autoSummary').textContent = `${auto.paused ? '⏸ Dijeda' : '⚡ Auto'}: ${[p.autoRead && 'Read', p.autoEdit && 'Edit', p.autoInsert && 'Insert', p.autoSend && 'Send'].filter(Boolean).join(' + ')} (${auto.steps}/${p.maxSteps})`;
    $('pause').textContent = auto.paused ? 'Resume' : 'Pause';
    $('diagPanel').textContent = `Provider: ${diagnostics.provider} | Editor: ${diagnostics.editor ? 'OK' : 'tidak ditemukan'} | Kirim: ${diagnostics.send ? 'ditemukan' : 'belum siap'} | Respons asisten: ${diagnostics.responses} | Generating: ${diagnostics.generating ? 'ya' : 'tidak'} | Draft: ${diagnostics.draft ? 'ada' : 'kosong'}. Jika selector berubah, gunakan Copy/.txt. CLI di host menjalankan kode proyek dengan hak user; Docker mengisolasi proses, bukan file sensitif dalam mount.`;
    $('pending').textContent = `Pending (${queue.items.size})`; $('logs').textContent = `Log (${logs.length})`;
    $('pending').setAttribute('aria-pressed', String(mode === 'pending')); $('logs').setAttribute('aria-pressed', String(mode === 'logs'));
    $('clear').textContent = mode === 'pending' ? 'Skip Semua' : 'Clear Log';
    const body = $('body'); body.replaceChildren();
    if (mode === 'pending') {
      if (!queue.items.size) body.append(el('p', state.bound ? 'Menunggu tool call baru dari respons asisten.' : 'Connect atau Bind workspace melalui popup.'));
      for (const item of [...queue.items.values()].reverse()) {
        const card = el('article', undefined, `card ${item.state === 'READY' ? 'ready' : item.state === 'ERROR' ? 'error' : ''}`);
        card.append(el('strong', `${item.call.tool} · ${item.call.id}`), el('div', item.state, 'badge'), el('pre', JSON.stringify(item.call.args, null, 2)));
        if (item.preview) {
          card.append(el('p', `Preview · base SHA256: ${item.preview.baseHash}`, 'muted'));
          const details = el('details'); details.open = true; details.append(el('summary', 'Diff perubahan lengkap'));
          details.append(el('pre', item.preview.diff, 'diff')); card.append(details);
        }
        if (item.error) card.append(el('p', item.error));
        if (item.result) card.append(el('pre', item.result.ok ? item.result.output : item.result.error));
        const row = el('div', undefined, 'row'), busy = ['RUNNING', 'PREVIEWING'].includes(item.state);
        if (item.state === 'READY' || item.state === 'ERROR') {
          if (item.result) row.append(button('Insert Output', () => actions.insert(item), 'blue', busy));
          if (item.uncertain) row.append(button('Check Result', () => actions.run(item), 'primary', busy));
          if (!item.result && !item.uncertain) row.append(button('Preview / Coba Lagi', () => actions.prepare(item), '', busy));
        } else {
          const edit = ZT.editTools.has(item.call.tool);
          if (edit && !item.preview) row.append(button('Preview Diff', () => actions.prepare(item), 'blue', busy || !state.bound));
          else {
            const risky = item.call.tool === 'run_command' && item.call.args.command === 'git' && ['commit', 'rm'].includes(item.call.args.args?.[0]);
            if (risky) {
              const label = el('label', undefined, 'confirm'), cb = el('input'); cb.type = 'checkbox'; cb.checked = Boolean(item.confirmed);
              cb.addEventListener('change', event => { if (event.isTrusted) { item.confirmed = cb.checked; actions.refresh(); } });
              label.append(cb, document.createTextNode(' Saya sudah memeriksa dan menyetujui aksi Git ini')); card.append(label);
            }
            row.append(button(busy ? 'Memproses…' : edit ? 'Approve Diff & Apply' : 'Approve & Run', () => actions.run(item), risky ? 'danger' : 'primary', busy || !state.bound || (risky && !item.confirmed)));
          }
        }
        if (item.result) row.append(button('Copy', () => actions.copy(item)), button('.txt', () => actions.download(item)));
        if (item.preview) row.append(button('Diff .txt', () => actions.downloadDiff(item), '', busy));
        row.append(button('Reject', () => actions.reject(item), 'danger', busy), button('Skip', () => actions.skip(item), '', busy));
        card.append(row); body.append(card);
      }
    } else {
      if (!logs.length) body.append(el('p', 'Belum ada riwayat pada percakapan dan workspace ini.'));
      for (const log of logs) {
        const details = el('details', undefined, 'card');
        details.append(el('summary', `${log.isAuto ? '⚡ ' : ''}${log.status} · ${log.call.tool} · ${log.time}`), el('pre', JSON.stringify(log.call.args, null, 2)), el('pre', log.formatted || log.error || ''));
        const row = el('div', undefined, 'row');
        row.append(button('Re-Insert', () => actions.reinsert(log), 'blue'), button('Copy', () => actions.copy(log)), button('.txt', () => actions.download(log)));
        details.append(row); body.append(details);
      }
    }
  }
  return { render, notice, host };
};
