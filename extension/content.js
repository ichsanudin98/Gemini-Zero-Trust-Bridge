(() => {
  if (window.__GEMINI_ZT_MOUNTED__) return;
  window.__GEMINI_ZT_MOUNTED__ = true;

  const MAX_SAFE_INSERT_CHARS = 16_000;
  const READ_TOOLS = new Set(["list_files", "read_file", "search_text"]);
  const EDIT_TOOLS = new Set(["patch_file", "write_file"]);

  const SYSTEM_PROMPT_CORE = `Kamu terhubung ke workspace lokal melalui Zero-Trust Bridge.
Untuk memakai tool, keluarkan SATU blok JSON valid di dalam code block markdown dengan penanda "__agent_bridge__": "v1".
Tunggu hasil eksekusi dari user sebelum melanjutkan ke langkah berikutnya.

Daftar tool:
1. list_files: { "__agent_bridge__": "v1", "id": "call_1", "tool": "list_files", "args": { "dir": ".", "depth": 2 } }
2. read_file: { "__agent_bridge__": "v1", "id": "call_2", "tool": "read_file", "args": { "filePath": "README.md", "startLine": 1, "endLine": 250 } }
3. search_text: { "__agent_bridge__": "v1", "id": "call_3", "tool": "search_text", "args": { "query": "TODO", "dir": "." } }
4. patch_file: { "__agent_bridge__": "v1", "id": "call_4", "tool": "patch_file", "args": { "filePath": "src/app.js", "oldText": "lama", "newText": "baru" } }
5. write_file: { "__agent_bridge__": "v1", "id": "call_5", "tool": "write_file", "args": { "filePath": "src/new.js", "content": "..." } }
6. run_command: { "__agent_bridge__": "v1", "id": "call_6", "tool": "run_command", "args": { "command": "git", "args": ["status"] } }

Aturan:
- Sebelum merencanakan atau mengubah kode, cek dan baca file panduan proyek di root workspace jika ada (seperti RULES.md, WORKFLOW.md, PLAN.md, PROGRESS.md, atau .ai-handoff.md).
- Setiap menyelesaikan milestone penting atau saat diminta menyimpan konteks, perbarui ringkasan singkat di .ai-handoff.md (tujuan, file berubah, status terakhir, langkah selanjutnya).
- read_file otomatis dibatasi per 250 baris agar chat tetap ringan; gunakan startLine dan endLine jika perlu membaca lanjutan file panjang.
- Selalu gunakan patch_file daripada write_file saat mengedit file yang sudah ada.
- DILARANG menjalankan git push (diblokir permanen). Untuk git add, git commit, atau git rm, jelaskan dulu daftar perubahan dan pesan commitnya agar user bisa memeriksa sebelum menyetujui.
- Jelaskan singkat rencanamu sebelum mengeluarkan blok JSON tool.`;

  const SYSTEM_PROMPT = `${SYSTEM_PROMPT_CORE}\n- Konfirmasi bahwa kamu paham dengan membalas "Siap, sebutkan tugas pertama."`;

  // --- Util Hash, Format & Session Storage ---
  function hashText(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${(h >>> 0).toString(36)}_${str.length}`;
  }

  function storageKey(suffix) {
    return `gemini_zt_v2_${location.pathname}_${suffix}`;
  }

  function loadJsonStorage(suffix, fallback) {
    try {
      const raw = sessionStorage.getItem(storageKey(suffix));
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJsonStorage(suffix, value) {
    try {
      sessionStorage.setItem(storageKey(suffix), JSON.stringify(value));
    } catch {
      // Abaikan jika kuota storage penuh
    }
  }

  function formatTime() {
    return new Date().toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }

  function formatSizeLabel(text = "") {
    const len = text.length;
    const lines = text ? text.split(/\r?\n/).length : 0;
    const kb = len >= 1024 ? `${(len / 1024).toFixed(1)} KB` : `${len} B`;
    return `${kb} • ${lines} baris`;
  }

  function downloadAsTxt(filename, content) {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function summarizeTarget(tool, args = {}) {
    if (tool === "read_file" || tool === "write_file" || tool === "patch_file") {
      return args.filePath || "(no file)";
    }
    if (tool === "list_files") return args.dir || ".";
    if (tool === "search_text") return `"${args.query || ""}"`;
    if (tool === "run_command") {
      const a = Array.isArray(args.args) ? args.args.join(" ") : "";
      return `${args.command || ""} ${a}`.trim();
    }
    return "";
  }

  // --- Ekstraktor Konteks Chat untuk Handoff Antar Akun/Sesi ---
  function compactTurnText(raw = "") {
    const text = raw.replace(/\r\n/g, "\n").trim();
    if (!text) return "";
    if (text.startsWith("[TOOL_RESULT")) {
      const firstLine = text.split("\n")[0];
      return `${firstLine} (isi output disingkat — baca ulang file/git jika perlu detail)`;
    }
    if (text.includes("Kamu terhubung ke workspace lokal melalui Zero-Trust Bridge.")) {
      return "(System prompt Zero-Trust Bridge awal)";
    }
    if (text.length > 1400) {
      return `${text.slice(0, 1400)}\n... (dipotong)`;
    }
    return text;
  }

  function extractRecentChatTurns(maxTurns = 8, maxTotalChars = 6500) {
    const nodes = [...document.querySelectorAll("user-query, model-response")];
    const turns = [];

    for (const el of nodes) {
      const tag = el.tagName.toLowerCase();
      const role = tag === "user-query" ? "USER" : "ASSISTANT";
      const contentEl =
        tag === "user-query"
          ? el.querySelector(".query-text, [class*='query-text']") || el
          : el.querySelector("message-content, .model-response-text") || el;

      const cleaned = compactTurnText(contentEl.innerText || contentEl.textContent || "");
      if (!cleaned) continue;
      turns.push(`${role}: ${cleaned}`);
    }

    const recent = turns.slice(-maxTurns);
    let combined = recent.join("\n\n---\n\n");
    if (combined.length > maxTotalChars) {
      combined = `... (bagian awal dipotong)\n\n${combined.slice(-maxTotalChars)}`;
    }
    return combined;
  }

  function buildHandoffPrompt() {
    const recentLogs = historyLogs
      .slice(0, 12)
      .reverse()
      .map((l) => `- [${l.status}] ${l.time} | ${l.tool} | ${l.target || "-"}`)
      .join("\n");

    const recentChat = extractRecentChatTurns();

    const sections = [
      SYSTEM_PROMPT_CORE,
      "",
      "=== HANDOFF KONTEKS DARI SESI / AKUN SEBELUMNYA ===",
      "Kamu melanjutkan pekerjaan dari sesi sebelumnya di workspace lokal yang sama.",
    ];

    if (recentLogs) {
      sections.push("", "[Riwayat Aksi Tool Terakhir]", recentLogs);
    }
    if (recentChat) {
      sections.push("", "[Cuplikan Percakapan Terakhir]", recentChat);
    }

    sections.push(
      "",
      "INSTRUKSI LANJUTAN:",
      "1. Cek apakah ada file .ai-handoff.md (atau PROGRESS.md) dan jalankan `git status` untuk memverifikasi kondisi terbaru workspace.",
      "2. Ringkas pemahamanmu secara singkat (3-4 poin), lalu langsung ajukan tool call pertama untuk melanjutkan pekerjaan yang belum selesai."
    );

    return sections.join("\n");
  }

  // --- Detektor Peringatan Aksi Berisiko Tinggi ---
  function getDangerInfo(tool, args = {}) {
    if (tool !== "run_command") return null;
    const cmd = String(args.command || "").trim();
    const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
    const sub = cmdArgs[0] || "";

    if (cmd === "git" && sub === "push") {
      return {
        level: "blocked",
        badge: "DIBLOKIR",
        title: "⛔ GIT PUSH DIBLOKIR PERMANEN",
        message: "Server memblokir git push demi keamanan. Klik Reject dan lakukan push manual di terminal jika sudah siap.",
        disableApprove: true,
        requireConfirm: false,
        approveLabel: "⛔ Diblokir (No Push)",
      };
    }

    if (cmd === "rm" || (cmd === "git" && sub === "rm")) {
      const isRawRm = cmd === "rm";
      return {
        level: isRawRm ? "blocked" : "danger",
        badge: isRawRm ? "DIBLOKIR" : "HAPUS FILE",
        title: isRawRm ? "🚨 PERINTAH RM DIBLOKIR" : "🚨 PERINGATAN: GIT RM (HAPUS FILE)",
        message: isRawRm
          ? "Perintah rm langsung diblokir demi menjaga workspace jail. Gunakan git rm (aktifkan toggle di Popup) atau hapus manual."
          : "Aksi ini akan menghapus file dari workspace dan indeks Git. Pastikan toggle Git Write di Popup aktif & cek target file di bawah.",
        disableApprove: isRawRm,
        requireConfirm: !isRawRm,
        confirmText: "Saya sudah cek target file dan yakin menghapusnya",
        approveLabel: isRawRm ? "⛔ Diblokir (No rm)" : "🚨 Approve & Hapus (git rm)",
      };
    }

    if (cmd === "git" && sub === "commit") {
      return {
        level: "danger",
        badge: "GIT COMMIT",
        title: "⚠️ PERINGATAN: GIT COMMIT",
        message: "AI akan membuat commit baru di repo Git lokal. Pastikan pesan commit sudah sesuai (dan toggle Git Write di Popup aktif).",
        disableApprove: false,
        requireConfirm: true,
        confirmText: "Saya sadar & izinkan pembuatan git commit ini",
        approveLabel: "⚠️ Approve git commit",
      };
    }

    if (cmd === "git" && sub === "add") {
      return {
        level: "warning",
        badge: "GIT ADD",
        title: "⚠️ PERINGATAN: GIT ADD (STAGING)",
        message: "AI akan memasukkan file ke staging area Git. Pastikan tidak ada file sensitif atau perubahan yang belum siap.",
        disableApprove: false,
        requireConfirm: false,
        approveLabel: "⚠️ Approve git add",
      };
    }

    return null;
  }

  // --- State ---
  const processedKeys = new Set(loadJsonStorage("processed", []));
  const activePending = new Map();
  let historyLogs = loadJsonStorage("logs", []);
  let currentTab = "pending";
  let isMinimized = false;

  // State Multi-Workspace & Auto-Allow (disinkronkan dari background.js)
  let tabBridgeState = {
    bound: false,
    port: null,
    workspace: null,
    profile: null,
    autoPolicy: {
      autoRead: false,
      autoEdit: false,
      autoInsert: false,
      autoSend: false,
      maxSteps: 5,
    },
  };

  let bootSettled = false; // Mencegah blok JSON lama dari riwayat chat ikut auto-run saat refresh
  let autoPaused = false;
  let isAutoBusy = false;
  let consecutiveAutoSteps = 0;

  setTimeout(() => {
    bootSettled = true;
  }, 2000);

  function persistState() {
    saveJsonStorage("processed", [...processedKeys].slice(-300));
    saveJsonStorage("logs", historyLogs.slice(0, 80));
  }

  function isToolAutoEligible(tool) {
    const p = tabBridgeState.autoPolicy || {};
    if (READ_TOOLS.has(tool)) return Boolean(p.autoRead);
    if (EDIT_TOOLS.has(tool)) return Boolean(p.autoEdit);
    return false; // run_command & lainnya SELALU manual
  }

  function hasAnyAutoEnabled() {
    const p = tabBridgeState.autoPolicy || {};
    return Boolean(p.autoRead || p.autoEdit);
  }

  // --- Mount Closed Shadow DOM ---
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });
  document.documentElement.appendChild(host);

  shadow.innerHTML = `
    <style>
      .panel { width: 385px; max-height: 78vh; display: flex; flex-direction: column; background: #0f172a; color: #e2e8f0; border: 1px solid #334155; border-radius: 12px; font-family: system-ui, -apple-system, sans-serif; box-shadow: 0 12px 32px rgba(0,0,0,0.5); overflow: hidden; }
      .header { display: flex; align-items: center; justify-content: space-between; padding: 9px 10px; background: #1e293b; border-bottom: 1px solid #334155; font-size: 12px; font-weight: 700; gap: 6px; }
      .title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
      .ws-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
      .ws-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: #64748b; }
      .ws-dot.bound { background: #22c55e; box-shadow: 0 0 6px #22c55e; }
      .pill { background: #eab308; color: #0f172a; border-radius: 999px; padding: 1px 6px; font-size: 10px; font-weight: 800; display: none; flex-shrink: 0; }
      .pill.show { display: inline-block; }
      .actions { display: flex; gap: 5px; flex-shrink: 0; }
      .btn { border: none; border-radius: 6px; padding: 5px 8px; font-size: 11px; font-weight: 600; cursor: pointer; transition: opacity .15s; white-space: nowrap; }
      .btn:hover:not(:disabled) { opacity: 0.9; }
      .btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .btn-copy { background: #0284c7; color: #fff; }
      .btn-handoff { background: #7c3aed; color: #fff; }
      .btn-min { background: #334155; color: #e2e8f0; }

      .auto-bar { display: none; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 10px; background: #172554; border-bottom: 1px solid #1d4ed8; font-size: 10px; color: #bfdbfe; }
      .auto-bar.show { display: flex; }
      .auto-bar.paused { background: #422006; border-bottom-color: #a16207; color: #fef08a; }
      .auto-btns { display: flex; gap: 4px; flex-shrink: 0; }
      .btn-auto-pause { background: #ca8a04; color: #0f172a; padding: 3px 7px; font-size: 10px; }
      .btn-auto-off { background: #dc2626; color: #fff; padding: 3px 7px; font-size: 10px; }

      .tabs { display: flex; background: #0b1220; border-bottom: 1px solid #334155; }
      .tab { flex: 1; padding: 8px; background: transparent; border: none; color: #94a3b8; font-size: 11px; font-weight: 700; cursor: pointer; border-bottom: 2px solid transparent; }
      .tab.active { color: #38bdf8; border-bottom-color: #38bdf8; background: #131c31; }
      .toolbar { display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; background: #0b1220; border-bottom: 1px solid #1e293b; font-size: 11px; color: #94a3b8; }
      .btn-link { background: transparent; border: none; color: #94a3b8; font-size: 11px; cursor: pointer; padding: 2px 4px; text-decoration: underline; }
      .btn-link:hover { color: #e2e8f0; }
      .body { padding: 10px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
      .hidden { display: none !important; }
      .empty { font-size: 12px; color: #64748b; text-align: center; padding: 16px 8px; }
      .toast { padding: 7px 10px; font-size: 11px; background: #1e3a8a; color: #dbeafe; border-top: 1px solid #3b82f6; display: none; }
      .toast.show { display: block; }

      .card { background: #1e293b; border: 1px solid #334155; border-left: 4px solid #eab308; border-radius: 8px; padding: 9px; font-size: 12px; }
      .card.state-ready { border-left-color: #3b82f6; }
      .card.state-error { border-left-color: #ef4444; }
      .card.state-warn { border-left-color: #f97316; border-color: #9a3412; }
      .card.state-danger { border-left-color: #ef4444; border-color: #991b1b; background: #26171d; }
      .card-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 5px; }
      .tool-name { font-weight: 700; color: #f8fafc; font-size: 12px; }
      .target-sub { font-size: 11px; color: #94a3b8; margin-bottom: 6px; word-break: break-all; }
      .meta-size { font-size: 10px; color: #94a3b8; margin-top: 4px; }
      .badges { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
      .badge { padding: 2px 6px; border-radius: 4px; font-size: 9px; font-weight: 700; letter-spacing: 0.3px; }
      .b-pending { background: #713f12; color: #fef08a; }
      .b-ready { background: #1e3a8a; color: #bfdbfe; }
      .b-warn { background: #9a3412; color: #fed7aa; }
      .b-read { background: #14532d; color: #bbf7d0; }
      .b-err { background: #7f1d1d; color: #fecaca; }
      .btn-x { background: transparent; border: none; color: #94a3b8; cursor: pointer; font-size: 13px; padding: 0 3px; line-height: 1; }
      .btn-x:hover { color: #f87171; }

      .alert-box { border-radius: 6px; padding: 7px 9px; margin: 6px 0; font-size: 11px; line-height: 1.4; }
      .alert-title { font-weight: 800; margin-bottom: 2px; font-size: 11px; }
      .alert-warning { background: #431407; border: 1px solid #f97316; color: #ffedd5; }
      .alert-danger { background: #450a0a; border: 1px solid #ef4444; color: #fee2e2; }
      .alert-blocked { background: #3b0712; border: 1px solid #f43f5e; color: #ffe4e6; }

      .confirm-row { display: flex; align-items: flex-start; gap: 7px; margin: 7px 0 2px; padding: 6px 8px; background: #0f172a; border: 1px solid #7f1d1d; border-radius: 6px; font-size: 11px; color: #fecaca; cursor: pointer; user-select: none; }
      .confirm-row input { margin-top: 2px; cursor: pointer; accent-color: #ef4444; }

      pre { background: #020617; padding: 7px; border-radius: 6px; overflow-x: auto; max-height: 120px; font-size: 11px; margin: 5px 0; white-space: pre-wrap; word-break: break-word; color: #cbd5e1; }
      .card-btns { display: flex; gap: 6px; margin-top: 7px; }
      .approve { flex: 1; background: #16a34a; color: #fff; }
      .approve-warn { flex: 1; background: #d97706; color: #fff; }
      .approve-danger { flex: 1; background: #b91c1c; color: #fff; }
      .reject { background: #dc2626; color: #fff; }
      .insert { flex: 1; background: #2563eb; color: #fff; }

      .log-item { background: #172033; border: 1px solid #293548; border-left: 3px solid #22c55e; border-radius: 7px; overflow: hidden; }
      .log-item.st-error, .log-item.st-rejected { border-left-color: #ef4444; }
      .log-item.st-skipped { border-left-color: #64748b; }
      .log-row { display: flex; align-items: center; gap: 6px; padding: 7px 8px; cursor: pointer; font-size: 11px; }
      .log-row:hover { background: #1e293b; }
      .log-time { color: #64748b; font-family: monospace; font-size: 10px; flex-shrink: 0; }
      .log-tool { font-weight: 700; color: #38bdf8; flex-shrink: 0; }
      .log-target { color: #cbd5e1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
      .log-detail { padding: 0 8px 8px; border-top: 1px solid #293548; display: none; }
      .log-detail.open { display: block; }
    </style>

    <div class="panel">
      <div class="header">
        <div class="title-wrap" id="titleWrap" title="Bind workspace via Popup Extension">
          <span class="ws-dot" id="wsDot"></span>
          <span class="ws-label" id="wsLabel">🛡️ Unbound</span>
          <span class="pill" id="pendingPill">0</span>
        </div>
        <div class="actions">
          <button class="btn btn-copy" id="copyPrompt" title="Copy System Prompt untuk sesi baru">Prompt</button>
          <button class="btn btn-handoff" id="copyHandoff" title="Export konteks chat & log terakhir untuk pindah akun/tab">Handoff</button>
          <button class="btn btn-min" id="toggleMin">_</button>
        </div>
      </div>

      <div class="auto-bar" id="autoBar">
        <span id="autoSummary">⚡ AUTO</span>
        <div class="auto-btns">
          <button class="btn btn-auto-pause" id="toggleAutoPause">⏸ Pause</button>
          <button class="btn btn-auto-off" id="emergencyOff" title="Matikan semua Auto-Allow segera">Off</button>
        </div>
      </div>

      <div class="tabs" id="tabsBar">
        <button class="tab active" id="tabPending">Pending (0)</button>
        <button class="tab" id="tabLog">Log (0)</button>
      </div>

      <div class="toolbar" id="toolbar">
        <span id="toolbarHint">Menunggu aksi</span>
        <button class="btn-link" id="toolbarAction">Clear</button>
      </div>

      <div class="body" id="bodyList"></div>
      <div class="toast" id="toast"></div>
    </div>
  `;

  const titleWrapEl = shadow.getElementById("titleWrap");
  const wsDotEl = shadow.getElementById("wsDot");
  const wsLabelEl = shadow.getElementById("wsLabel");
  const pendingPillEl = shadow.getElementById("pendingPill");
  const autoBarEl = shadow.getElementById("autoBar");
  const autoSummaryEl = shadow.getElementById("autoSummary");
  const toggleAutoPauseBtn = shadow.getElementById("toggleAutoPause");
  const emergencyOffBtn = shadow.getElementById("emergencyOff");
  const copyPromptBtn = shadow.getElementById("copyPrompt");
  const copyHandoffBtn = shadow.getElementById("copyHandoff");
  const toggleMinBtn = shadow.getElementById("toggleMin");
  const tabsBarEl = shadow.getElementById("tabsBar");
  const tabPendingBtn = shadow.getElementById("tabPending");
  const tabLogBtn = shadow.getElementById("tabLog");
  const toolbarEl = shadow.getElementById("toolbar");
  const toolbarHintEl = shadow.getElementById("toolbarHint");
  const toolbarActionBtn = shadow.getElementById("toolbarAction");
  const bodyListEl = shadow.getElementById("bodyList");
  const toastEl = shadow.getElementById("toast");

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 4500);
  }

  // --- Insert Cepat, Anti-Hang & Anti-Double ke Kotak Chat Gemini ---
  function getGeminiEditor() {
    return document.querySelector(
      'rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]'
    );
  }

  async function insertIntoGeminiInput(text) {
    const editor = getGeminiEditor();
    if (!editor) return false;

    editor.focus();
    const beforeLen = (editor.textContent || "").length;
    const payloadText = beforeLen > 0 ? `\n${text}` : text;

    // 1. Prioritas utama: Atomic Paste Event (tunggu async Quill sebelum cek fallback)
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", payloadText);
      const pasteEvent = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(pasteEvent);

      await new Promise((r) => setTimeout(r, 80));
      if ((editor.textContent || "").length > beforeLen) {
        return true;
      }
      if (pasteEvent.defaultPrevented) {
        await new Promise((r) => setTimeout(r, 150));
        if ((editor.textContent || "").length > beforeLen) {
          return true;
        }
      }
    } catch {
      // Lanjut ke metode berikutnya
    }

    // 2. Teks pendek: execCommand masih ringan
    if (payloadText.length <= 2500) {
      try {
        if (document.execCommand("insertText", false, payloadText)) {
          return true;
        }
      } catch {
        // Lanjut ke metode berikutnya
      }
    }

    // 3. Fallback cepat untuk teks panjang: sisipkan 1 DocumentFragment sekaligus (1x reflow)
    try {
      const frag = document.createDocumentFragment();
      const lines = payloadText.split("\n");
      for (const line of lines) {
        const p = document.createElement("p");
        if (line.length === 0) {
          p.appendChild(document.createElement("br"));
        } else {
          p.textContent = line;
        }
        frag.appendChild(p);
      }
      if (beforeLen === 0) {
        editor.textContent = "";
      }
      editor.appendChild(frag);
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
      return true;
    } catch {
      return false;
    }
  }

  // --- Auto-Send Helper untuk Level 3 ---
  function findGeminiSendButton() {
    const selectors = [
      "button.send-button",
      'button[data-test-id="send-button"]',
      'button[aria-label*="Send message" i]',
      'button[aria-label*="Kirim pesan" i]',
      'button[aria-label="Send" i]',
      'button[aria-label="Kirim" i]',
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (!btn) continue;
      if (btn.disabled || btn.getAttribute("aria-disabled") === "true") continue;
      const aria = (btn.getAttribute("aria-label") || "").toLowerCase();
      if (aria.includes("stop") || aria.includes("henti")) continue;
      if (btn.classList.contains("stop")) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      return btn;
    }
    return null;
  }

  async function waitAndClickSendButton() {
    await new Promise((r) => setTimeout(r, 200));
    for (let i = 0; i < 25; i++) {
      if (autoPaused || !tabBridgeState.autoPolicy?.autoSend) return false;
      const btn = findGeminiSendButton();
      if (btn) {
        btn.click();
        return true;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }

  async function safeInsertWithGuard(text) {
    if (text.length > MAX_SAFE_INSERT_CHARS) {
      navigator.clipboard.writeText(text).catch(() => {});
      showToast("Output terlalu besar untuk auto-insert; disalin ke clipboard (atau klik .txt lalu drag ke chat).");
      return false;
    }
    const ok = await insertIntoGeminiInput(text);
    if (!ok) {
      navigator.clipboard.writeText(text).catch(() => {});
      showToast("Kotak input tidak ketemu — hasil disalin ke clipboard.");
      return false;
    }
    showToast("Output masuk ke chat Gemini. Tekan Enter untuk kirim.");
    return true;
  }

  function pushLog(entry) {
    historyLogs.unshift(entry);
    if (historyLogs.length > 80) historyLogs.length = 80;
    persistState();
  }

  function makeBadge(text, cls) {
    const span = document.createElement("span");
    span.className = `badge ${cls}`;
    span.textContent = text;
    return span;
  }

  // --- Sinkronisasi State Multi-Workspace & Auto-Allow dari Background ---
  async function syncTabState() {
    try {
      const res = await chrome.runtime.sendMessage({ type: "GET_TAB_STATE" });
      if (res?.ok && res.state) {
        tabBridgeState = res.state;
        render();
        processAutoQueue();
      }
    } catch {
      // Extension mungkin baru di-reload
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "BRIDGE_STATE_CHANGED" && msg.state) {
      const prevAutoOn = hasAnyAutoEnabled();
      tabBridgeState = msg.state;
      if (!prevAutoOn && hasAnyAutoEnabled()) {
        autoPaused = false;
        consecutiveAutoSteps = 0;
      }
      render();
      processAutoQueue();
    }
  });

  // Reset penghitung circuit breaker ketika user menekan Enter manual di chat Gemini
  document.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.key !== "Enter" || e.shiftKey) return;
    const el = e.target instanceof Element ? e.target : null;
    if (el && el.closest('rich-textarea, [contenteditable="true"]')) {
      consecutiveAutoSteps = 0;
    }
  });

  // --- Mesin Auto-Allow Berurutan dengan Circuit Breaker ---
  async function processAutoQueue() {
    if (isAutoBusy || autoPaused || !tabBridgeState.bound || !hasAnyAutoEnabled()) return;

    // Cari item pending pertama yang layak auto-run
    let nextItem = null;
    for (const item of activePending.values()) {
      if (item.state === "PENDING" && item.allowAuto && isToolAutoEligible(item.payload.tool)) {
        nextItem = item;
        break;
      }
    }
    if (!nextItem) return;

    const policy = tabBridgeState.autoPolicy;
    const maxSteps = Number(policy.maxSteps) || 5;
    if (consecutiveAutoSteps >= maxSteps) {
      autoPaused = true;
      showToast(`⏸ Batas ${maxSteps} langkah auto tercapai. Cek hasil lalu klik Resume atau Approve manual.`);
      render();
      return;
    }

    isAutoBusy = true;
    try {
      nextItem.state = "RUNNING";
      render();

      const res = await chrome.runtime.sendMessage({
        type: "EXECUTE_TOOL",
        tool: nextItem.payload.tool,
        args: nextItem.payload.args || {},
        isAuto: true,
      });

      const ok = Boolean(res?.ok);
      const textOut = ok ? res.output : (res?.error || "Unknown error");
      nextItem.state = "READY";
      nextItem.isOk = ok;
      nextItem.rawOutput = ok ? textOut : `ERROR: ${textOut}`;
      nextItem.formattedResult = [
        `[TOOL_RESULT id="${nextItem.payload.id || nextItem.key}" tool="${nextItem.payload.tool}" status="${ok ? "OK" : "ERROR"}"]`,
        "```text",
        textOut,
        "```",
      ].join("\n");

      consecutiveAutoSteps += 1;

      if (policy.autoInsert && !autoPaused) {
        if (nextItem.formattedResult.length > MAX_SAFE_INSERT_CHARS) {
          autoPaused = true;
          showToast("Output terlalu besar untuk Auto-Insert; dijeda agar tidak hang (klik .txt/Copy).");
        } else {
          const inserted = await insertIntoGeminiInput(nextItem.formattedResult);
          if (inserted) {
            activePending.delete(nextItem.key);
            processedKeys.add(nextItem.key);
            pushLog({
              time: formatTime(),
              tool: nextItem.payload.tool,
              target: summarizeTarget(nextItem.payload.tool, nextItem.payload.args),
              status: ok ? "DONE" : "ERROR",
              isAuto: true,
              argsText: JSON.stringify(nextItem.payload.args || {}, null, 2),
              outputText: (nextItem.rawOutput || "").slice(0, 1200),
              formattedResult: nextItem.formattedResult,
            });
            render();

            if (policy.autoSend && !autoPaused) {
              const sent = await waitAndClickSendButton();
              if (sent) {
                showToast(`⚡ Auto-Send (${consecutiveAutoSteps}/${maxSteps}): ${nextItem.payload.tool}`);
              } else {
                autoPaused = true;
                showToast("Output masuk chat, tapi tombol Kirim tidak siap. Tekan Enter manual.");
              }
            } else {
              showToast(`⚡ Auto-Run & Insert (${consecutiveAutoSteps}/${maxSteps}). Tekan Enter untuk kirim.`);
            }
          } else {
            autoPaused = true;
            showToast("Auto-Insert gagal menemukan kotak chat; dijeda.");
          }
        }
      } else {
        showToast(`⚡ Auto-Run selesai (${nextItem.payload.tool}). Klik Insert Output ke Chat.`);
      }
    } finally {
      isAutoBusy = false;
      render();
    }

    // Cek apakah masih ada item lain di antrean (hanya jika tidak Auto-Send agar tidak menumpuk)
    if (!autoPaused && !tabBridgeState.autoPolicy?.autoSend) {
      setTimeout(processAutoQueue, 150);
    }
  }

  // --- Render UI ---
  function render() {
    const pendingCount = activePending.size;
    const logCount = historyLogs.length;

    // Header Workspace Indicator
    wsDotEl.classList.toggle("bound", Boolean(tabBridgeState.bound));
    if (tabBridgeState.bound) {
      wsLabelEl.textContent = `${tabBridgeState.workspace} :${tabBridgeState.port}`;
      titleWrapEl.title = `Terikat ke ${tabBridgeState.workspace} (Port ${tabBridgeState.port} | Profile: ${tabBridgeState.profile || "-"})`;
    } else {
      wsLabelEl.textContent = "Unbound (Pilih di Popup)";
      titleWrapEl.title = "Tab ini belum di-bind ke workspace. Klik ikon Extension Popup untuk memilih workspace.";
    }

    // Auto-Allow Status Bar
    const autoOn = hasAnyAutoEnabled();
    autoBarEl.classList.toggle("show", autoOn && !isMinimized);
    autoBarEl.classList.toggle("paused", autoPaused);
    if (autoOn) {
      const p = tabBridgeState.autoPolicy;
      const modes = [];
      if (p.autoRead) modes.push("Read");
      if (p.autoEdit) modes.push("Edit");
      if (p.autoSend) modes.push("Auto-Send");
      else if (p.autoInsert) modes.push("Auto-Insert");

      const prefix = autoPaused ? "⏸ PAUSED" : "⚡ AUTO";
      autoSummaryEl.textContent = `${prefix}: ${modes.join(" + ")} (${consecutiveAutoSteps}/${p.maxSteps || 5})`;
      toggleAutoPauseBtn.textContent = autoPaused ? "▶ Resume" : "⏸ Pause";
    }

    tabPendingBtn.textContent = `Pending (${pendingCount})`;
    tabLogBtn.textContent = `Log (${logCount})`;
    tabPendingBtn.classList.toggle("active", currentTab === "pending");
    tabLogBtn.classList.toggle("active", currentTab === "log");

    pendingPillEl.textContent = String(pendingCount);
    pendingPillEl.classList.toggle("show", pendingCount > 0);

    tabsBarEl.classList.toggle("hidden", isMinimized);
    toolbarEl.classList.toggle("hidden", isMinimized);
    bodyListEl.classList.toggle("hidden", isMinimized);
    toggleMinBtn.textContent = isMinimized ? "+" : "_";
    if (isMinimized) return;

    bodyListEl.textContent = "";

    if (currentTab === "pending") {
      if (!tabBridgeState.bound) {
        toolbarHintEl.textContent = "Klik ikon Extension Popup untuk bind tab ini";
      } else {
        toolbarHintEl.textContent =
          pendingCount > 0 ? "Periksa lalu Approve / Insert" : `Profile: ${tabBridgeState.profile || "strict"}`;
      }
      toolbarActionBtn.textContent = "Skip Semua";
      toolbarActionBtn.classList.toggle("hidden", pendingCount === 0);

      if (pendingCount === 0) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = tabBridgeState.bound
          ? `Terhubung ke ${tabBridgeState.workspace}. Menunggu tool call baru...`
          : "Tab belum terikat ke workspace. Buka Popup Extension untuk Connect / Bind.";
        bodyListEl.appendChild(empty);
        return;
      }

      const items = [...activePending.values()].reverse();
      for (const item of items) {
        bodyListEl.appendChild(buildPendingCard(item));
      }
    } else {
      toolbarHintEl.textContent = "Klik baris untuk lihat detail";
      toolbarActionBtn.textContent = "Clear Log";
      toolbarActionBtn.classList.toggle("hidden", logCount === 0);

      if (logCount === 0) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "Belum ada riwayat eksekusi di sesi ini.";
        bodyListEl.appendChild(empty);
        return;
      }

      for (const log of historyLogs) {
        bodyListEl.appendChild(buildLogRow(log));
      }
    }
  }

  function buildPendingCard(item) {
    const { key, payload, state, formattedResult, rawOutput, isOk } = item;
    const isMutating = ["write_file", "patch_file", "run_command"].includes(payload.tool);
    const danger = getDangerInfo(payload.tool, payload.args);

    const card = document.createElement("div");
    card.className = "card";
    if (state === "READY") {
      card.classList.add(isOk ? "state-ready" : "state-error");
    } else if (danger) {
      card.classList.add(danger.level === "warning" ? "state-warn" : "state-danger");
    }

    const top = document.createElement("div");
    top.className = "card-top";

    const toolName = document.createElement("span");
    toolName.className = "tool-name";
    toolName.textContent = payload.tool;

    const badges = document.createElement("div");
    badges.className = "badges";
    if (danger) {
      badges.appendChild(makeBadge(danger.badge, danger.level === "warning" ? "b-warn" : "b-err"));
    } else {
      badges.appendChild(makeBadge(isMutating ? "WRITE/EXEC" : "READ", isMutating ? "b-warn" : "b-read"));
    }

    if (state === "PENDING") {
      badges.appendChild(makeBadge("PENDING", "b-pending"));
    } else if (state === "RUNNING") {
      badges.appendChild(makeBadge("RUNNING...", "b-ready"));
    } else {
      badges.appendChild(makeBadge(isOk ? "READY TO SEND" : "ERROR", isOk ? "b-ready" : "b-err"));
    }

    const skipBtn = document.createElement("button");
    skipBtn.className = "btn-x";
    skipBtn.title = "Abaikan kartu lama ini";
    skipBtn.textContent = "×";
    skipBtn.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      activePending.delete(key);
      processedKeys.add(key);
      pushLog({
        time: formatTime(),
        tool: payload.tool,
        target: summarizeTarget(payload.tool, payload.args),
        status: "SKIPPED",
        argsText: JSON.stringify(payload.args || {}, null, 2),
        outputText: "(Diabaikan / ditutup oleh user)",
        formattedResult: "",
      });
      render();
    });
    badges.appendChild(skipBtn);

    top.append(toolName, badges);

    const targetSub = document.createElement("div");
    targetSub.className = "target-sub";
    targetSub.textContent = summarizeTarget(payload.tool, payload.args);

    card.append(top, targetSub);

    if (danger && state !== "READY") {
      const alertBox = document.createElement("div");
      alertBox.className = `alert-box alert-${danger.level}`;

      const alertTitle = document.createElement("div");
      alertTitle.className = "alert-title";
      alertTitle.textContent = danger.title;

      const alertMsg = document.createElement("div");
      alertMsg.textContent = danger.message;

      alertBox.append(alertTitle, alertMsg);
      card.appendChild(alertBox);
    }

    const argsPre = document.createElement("pre");
    argsPre.textContent = JSON.stringify(payload.args || {}, null, 2);
    card.appendChild(argsPre);

    if (state === "READY" && rawOutput !== undefined) {
      const metaSize = document.createElement("div");
      metaSize.className = "meta-size";
      metaSize.textContent = `Output: ${formatSizeLabel(rawOutput)}`;
      card.appendChild(metaSize);

      const outPre = document.createElement("pre");
      outPre.textContent = rawOutput.slice(0, 1200) + (rawOutput.length > 1200 ? "\n... (preview dipotong)" : "");
      card.appendChild(outPre);
    }

    const btns = document.createElement("div");
    btns.className = "card-btns";

    if (state === "PENDING" || state === "RUNNING") {
      const approveBtn = document.createElement("button");
      const btnCls = danger
        ? danger.level === "warning"
          ? "approve-warn"
          : "approve-danger"
        : "approve";
      approveBtn.className = `btn ${btnCls}`;
      approveBtn.textContent =
        state === "RUNNING" ? "Menjalankan..." : (danger?.approveLabel || "Approve & Run");

      const needsCheck = Boolean(danger?.requireConfirm);
      approveBtn.disabled =
        state === "RUNNING" || Boolean(danger?.disableApprove) || (needsCheck && !item.confirmed);

      if (needsCheck && state === "PENDING") {
        const confirmLabel = document.createElement("label");
        confirmLabel.className = "confirm-row";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(item.confirmed);
        cb.addEventListener("change", (e) => {
          if (!e.isTrusted) {
            cb.checked = false;
            return;
          }
          item.confirmed = cb.checked;
          approveBtn.disabled = !item.confirmed;
        });

        const cbText = document.createElement("span");
        cbText.textContent = danger.confirmText || "Saya yakin ingin menjalankan perintah ini";

        confirmLabel.append(cb, cbText);
        card.appendChild(confirmLabel);
      }

      const rejectBtn = document.createElement("button");
      rejectBtn.className = "btn reject";
      rejectBtn.textContent = "Reject";
      rejectBtn.disabled = state === "RUNNING";

      approveBtn.addEventListener("click", async (e) => {
        if (!e.isTrusted) return;
        if (danger?.disableApprove) return;
        if (needsCheck && !item.confirmed) return;

        consecutiveAutoSteps = 0; // Aksi manual mereset circuit breaker
        item.state = "RUNNING";
        render();

        const res = await chrome.runtime.sendMessage({
          type: "EXECUTE_TOOL",
          tool: payload.tool,
          args: payload.args || {},
          isAuto: false,
        });

        const ok = Boolean(res?.ok);
        const textOut = ok ? res.output : (res?.error || "Unknown error");
        item.state = "READY";
        item.isOk = ok;
        item.rawOutput = ok ? textOut : `ERROR: ${textOut}`;
        item.formattedResult = [
          `[TOOL_RESULT id="${payload.id || key}" tool="${payload.tool}" status="${ok ? "OK" : "ERROR"}"]`,
          "```text",
          textOut,
          "```",
        ].join("\n");
        render();
      });

      rejectBtn.addEventListener("click", async (e) => {
        if (!e.isTrusted || item.inserting) return;
        item.inserting = true;
        rejectBtn.disabled = true;

        const rejectReason = danger?.disableApprove
          ? `Perintah diblokir oleh kebijakan keamanan (${danger.title}).`
          : "User menolak eksekusi tool ini.";
        const rejectMsg = `[TOOL_RESULT id="${payload.id || key}" tool="${payload.tool}" status="REJECTED_BY_USER"]\n${rejectReason}`;
        await insertIntoGeminiInput(rejectMsg);
        activePending.delete(key);
        processedKeys.add(key);
        pushLog({
          time: formatTime(),
          tool: payload.tool,
          target: summarizeTarget(payload.tool, payload.args),
          status: "REJECTED",
          argsText: JSON.stringify(payload.args || {}, null, 2),
          outputText: rejectReason,
          formattedResult: rejectMsg,
        });
        showToast("Tool ditolak & pesan masuk ke chat Gemini.");
        render();
      });

      btns.append(approveBtn, rejectBtn);
    } else if (state === "READY") {
      const insertBtn = document.createElement("button");
      insertBtn.className = "btn insert";
      insertBtn.textContent = "Insert Output ke Chat";
      insertBtn.disabled = Boolean(item.inserting);
      insertBtn.addEventListener("click", async (e) => {
        if (!e.isTrusted || item.inserting) return;
        item.inserting = true;
        insertBtn.disabled = true;
        consecutiveAutoSteps = 0;

        await safeInsertWithGuard(formattedResult);
        activePending.delete(key);
        processedKeys.add(key);
        pushLog({
          time: formatTime(),
          tool: payload.tool,
          target: summarizeTarget(payload.tool, payload.args),
          status: isOk ? "DONE" : "ERROR",
          argsText: JSON.stringify(payload.args || {}, null, 2),
          outputText: (rawOutput || "").slice(0, 1200),
          formattedResult,
        });
        render();
      });

      const copyBtn = document.createElement("button");
      copyBtn.className = "btn btn-min";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        navigator.clipboard.writeText(formattedResult);
        showToast("Output disalin ke clipboard.");
      });

      const dlBtn = document.createElement("button");
      dlBtn.className = "btn btn-min";
      dlBtn.title = "Download sebagai .txt untuk drag-and-drop ke Gemini";
      dlBtn.textContent = ".txt";
      dlBtn.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        const safeName = `${payload.tool}_${payload.id || Date.now()}.txt`.replace(/[^a-zA-Z0-9._-]/g, "_");
        downloadAsTxt(safeName, formattedResult);
        showToast(`Disimpan ke ${safeName}. Drag file ke chat Gemini jika perlu.`);
      });

      btns.append(insertBtn, copyBtn, dlBtn);
    }

    card.appendChild(btns);
    return card;
  }

  function buildLogRow(log) {
    const wrap = document.createElement("div");
    const stClass =
      log.status === "ERROR"
        ? "st-error"
        : log.status === "REJECTED"
          ? "st-rejected"
          : log.status === "SKIPPED"
            ? "st-skipped"
            : "st-done";
    wrap.className = `log-item ${stClass}`;

    const baseIcon =
      log.status === "DONE" ? "✅" : log.status === "ERROR" ? "🚫" : log.status === "REJECTED" ? "❌" : "⏭️";
    const icon = log.isAuto ? `⚡${baseIcon}` : baseIcon;

    const row = document.createElement("div");
    row.className = "log-row";

    const timeEl = document.createElement("span");
    timeEl.className = "log-time";
    timeEl.textContent = `${icon} ${log.time}`;

    const toolEl = document.createElement("span");
    toolEl.className = "log-tool";
    toolEl.textContent = log.tool;

    const targetEl = document.createElement("span");
    targetEl.className = "log-target";
    targetEl.textContent = log.target || "";

    row.append(timeEl, toolEl, targetEl);

    const detail = document.createElement("div");
    detail.className = "log-detail";

    const argsPre = document.createElement("pre");
    argsPre.textContent = log.argsText || "{}";

    const outPre = document.createElement("pre");
    outPre.textContent = log.outputText || "(tanpa output)";

    detail.append(argsPre, outPre);

    if (log.formattedResult) {
      const btns = document.createElement("div");
      btns.className = "card-btns";

      const reInsert = document.createElement("button");
      reInsert.className = "btn insert";
      reInsert.textContent = "Re-Insert ke Chat";
      reInsert.addEventListener("click", async (e) => {
        if (!e.isTrusted) return;
        reInsert.disabled = true;
        await safeInsertWithGuard(log.formattedResult);
        reInsert.disabled = false;
      });

      const reCopy = document.createElement("button");
      reCopy.className = "btn btn-min";
      reCopy.textContent = "Copy";
      reCopy.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        navigator.clipboard.writeText(log.formattedResult);
        showToast("Output disalin ke clipboard.");
      });

      btns.append(reInsert, reCopy);
      detail.appendChild(btns);
    }

    row.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      detail.classList.toggle("open");
    });

    wrap.append(row, detail);
    return wrap;
  }

  // --- Event Header, Auto-Bar & Tabs ---
  copyPromptBtn.addEventListener("click", async (e) => {
    if (!e.isTrusted) return;
    await navigator.clipboard.writeText(SYSTEM_PROMPT);
    copyPromptBtn.textContent = "Copied!";
    setTimeout(() => (copyPromptBtn.textContent = "Prompt"), 1500);
  });

  copyHandoffBtn.addEventListener("click", async (e) => {
    if (!e.isTrusted) return;
    const handoffText = buildHandoffPrompt();
    await navigator.clipboard.writeText(handoffText);
    copyHandoffBtn.textContent = "Copied!";
    showToast("Handoff Prompt tersalin! Paste di tab/akun Gemini baru.");
    setTimeout(() => (copyHandoffBtn.textContent = "Handoff"), 1800);
  });

  toggleAutoPauseBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    autoPaused = !autoPaused;
    if (!autoPaused) {
      consecutiveAutoSteps = 0;
      showToast("▶ Auto-Allow dilanjutkan.");
      render();
      processAutoQueue();
    } else {
      showToast("⏸ Auto-Allow dijeda untuk tab ini.");
      render();
    }
  });

  emergencyOffBtn.addEventListener("click", async (e) => {
    if (!e.isTrusted) return;
    autoPaused = true;
    const res = await chrome.runtime.sendMessage({ type: "DISABLE_AUTO_EMERGENCY" });
    if (res?.ok && res.autoPolicy) {
      tabBridgeState.autoPolicy = res.autoPolicy;
    }
    showToast("🛑 Semua Auto-Allow dimatikan.");
    render();
  });

  toggleMinBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    isMinimized = !isMinimized;
    render();
  });

  tabPendingBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    currentTab = "pending";
    render();
  });

  tabLogBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    currentTab = "log";
    render();
  });

  toolbarActionBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    if (currentTab === "pending") {
      for (const [key, item] of activePending.entries()) {
        processedKeys.add(key);
        pushLog({
          time: formatTime(),
          tool: item.payload.tool,
          target: summarizeTarget(item.payload.tool, item.payload.args),
          status: "SKIPPED",
          argsText: JSON.stringify(item.payload.args || {}, null, 2),
          outputText: "(Di-skip massal oleh user)",
          formattedResult: "",
        });
      }
      activePending.clear();
      showToast("Semua antrean lama dipindahkan ke Log.");
      render();
    } else {
      historyLogs = [];
      persistState();
      showToast("Riwayat log dibersihkan.");
      render();
    }
  });

  // --- Scanner Blok Kode Gemini (Dioptimalkan dengan WeakMap Cache) ---
  const checkedBlocks = new WeakMap();

  function scanCodeBlocks() {
    const blocks = document.querySelectorAll("code");
    let changed = false;

    for (const block of blocks) {
      const text = block.textContent?.trim();
      if (!text) continue;

      const sig = `${text.length}:${text.slice(-16)}`;
      if (checkedBlocks.get(block) === sig) continue;
      checkedBlocks.set(block, sig);

      if (!text.startsWith("{") || !text.endsWith("}")) continue;
      if (!text.includes('"__agent_bridge__"')) continue;

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue;
      }

      if (parsed?.__agent_bridge__ !== "v1" || typeof parsed.tool !== "string") continue;

      const key = `${parsed.id || "no_id"}_${hashText(text)}`;
      if (processedKeys.has(key) || activePending.has(key)) continue;

      activePending.set(key, {
        key,
        payload: parsed,
        state: "PENDING",
        confirmed: false,
        allowAuto: bootSettled, // Hanya blok baru setelah halaman stabil yang boleh auto-run
      });
      changed = true;
    }

    if (changed) {
      if (currentTab !== "pending") currentTab = "pending";
      render();
      processAutoQueue();
    }
  }

  let scanTimer = null;
  const observer = new MutationObserver((mutations) => {
    const hasRelevant = mutations.some((m) => {
      const el = m.target instanceof Element ? m.target : m.target?.parentElement;
      if (!el) return true;
      return !el.closest('rich-textarea, [contenteditable="true"]');
    });
    if (!hasRelevant) return;

    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanCodeBlocks, 450);
  });

  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  render();
  scanCodeBlocks();
  syncTabState();
})();