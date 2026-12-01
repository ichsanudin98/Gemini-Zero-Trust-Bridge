const statusEl = document.getElementById("status");
const tabBadgeEl = document.getElementById("tabBadge");
const autoBadgeEl = document.getElementById("autoBadge");
const notGeminiHintEl = document.getElementById("notGeminiHint");
const geminiBindControlsEl = document.getElementById("geminiBindControls");
const tabWorkspaceSelectEl = document.getElementById("tabWorkspaceSelect");
const boundSettingsEl = document.getElementById("boundSettings");
const profileEl = document.getElementById("profile");
const allowGitWriteEl = document.getElementById("allowGitWrite");
const policyInfoEl = document.getElementById("policyInfo");
const sessionListEl = document.getElementById("sessionList");
const portEl = document.getElementById("port");
const tokenEl = document.getElementById("token");

const autoReadEl = document.getElementById("autoRead");
const autoEditEl = document.getElementById("autoEdit");
const autoInsertEl = document.getElementById("autoInsert");
const autoSendEl = document.getElementById("autoSend");
const maxStepsEl = document.getElementById("maxSteps");

let activeTabId = null;
let isGeminiTab = false;
let currentState = { sessions: {}, tabBindings: {}, boundPort: null, autoPolicy: {} };

function setStatus(text, color = "#94a3b8") {
  statusEl.textContent = text;
  statusEl.style.color = color;
}

function flashBadge(el, text, isError = false) {
  el.textContent = text;
  el.style.color = isError ? "#f87171" : "#4ade80";
  setTimeout(() => {
    if (el.textContent === text) el.textContent = "";
  }, 2000);
}

async function detectActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id || null;
  isGeminiTab = Boolean(tab?.url && tab.url.startsWith("https://gemini.google.com/"));
}

function suggestNextPort(sessions) {
  let p = 43110;
  while (sessions[String(p)]) p++;
  return p;
}

function renderState() {
  const { sessions, boundPort, autoPolicy } = currentState;
  const sessionArr = Object.values(sessions).sort((a, b) => a.port - b.port);

  // 1. Bagian Tab Binding
  notGeminiHintEl.style.display = isGeminiTab ? "none" : "block";
  geminiBindControlsEl.style.display = isGeminiTab ? "block" : "none";

  tabWorkspaceSelectEl.textContent = "";
  const optNone = document.createElement("option");
  optNone.value = "";
  optNone.textContent = sessionArr.length > 0 ? "— Tidak Terikat (Unbound) —" : "— Belum ada workspace terhubung —";
  tabWorkspaceSelectEl.appendChild(optNone);

  for (const s of sessionArr) {
    const opt = document.createElement("option");
    opt.value = String(s.port);
    opt.textContent = `:${s.port} — ${s.workspace} ${s.online ? `[${s.profile}]` : "(OFFLINE)"}`;
    tabWorkspaceSelectEl.appendChild(opt);
  }

  tabWorkspaceSelectEl.value = boundPort && sessions[String(boundPort)] ? String(boundPort) : "";
  tabWorkspaceSelectEl.disabled = sessionArr.length === 0;

  const boundSession = boundPort ? sessions[String(boundPort)] : null;
  if (isGeminiTab && boundSession && boundSession.online) {
    boundSettingsEl.style.display = "block";
    profileEl.value = boundSession.profile || "strict";
    allowGitWriteEl.checked = Boolean(boundSession.allowGitWrite);
    const cmds = Array.isArray(boundSession.allowedCommands) ? boundSession.allowedCommands.join(", ") : "-";
    const gitMode = boundSession.allowGitWrite ? "READ + ADD/COMMIT/RM (NO PUSH)" : "READ-ONLY";
    policyInfoEl.textContent = `CLI: ${cmds} | Git: ${gitMode} | Docker: ${boundSession.dockerMode ? "ON" : "OFF"}`;
  } else {
    boundSettingsEl.style.display = "none";
  }

  // 2. Daftar Session Pool
  sessionListEl.textContent = "";
  if (sessionArr.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Belum ada workspace lokal yang terhubung.";
    sessionListEl.appendChild(empty);
  } else {
    for (const s of sessionArr) {
      const item = document.createElement("div");
      const isBoundHere = isGeminiTab && Number(boundPort) === Number(s.port);
      item.className = `session-item${isBoundHere ? " bound" : ""}`;

      const meta = document.createElement("div");
      meta.className = "session-meta";

      const dot = document.createElement("span");
      dot.textContent = s.online ? "● " : "○ ";
      dot.style.color = s.online ? "#4ade80" : "#f87171";

      const portSpan = document.createElement("span");
      portSpan.className = "session-port";
      portSpan.textContent = `:${s.port} `;

      const wsSpan = document.createElement("span");
      wsSpan.textContent = s.workspace;

      meta.append(dot, portSpan, wsSpan);

      const btns = document.createElement("div");
      btns.className = "row";

      if (isGeminiTab && !isBoundHere && s.online) {
        const bindBtn = document.createElement("button");
        bindBtn.className = "secondary mini";
        bindBtn.textContent = "Bind";
        bindBtn.addEventListener("click", () => bindTabToPort(s.port));
        btns.appendChild(bindBtn);
      } else if (isBoundHere) {
        const activeTag = document.createElement("span");
        activeTag.className = "badge b-ok";
        activeTag.textContent = "Tab Ini";
        btns.appendChild(activeTag);
      }

      const wipeBtn = document.createElement("button");
      wipeBtn.className = "danger mini";
      wipeBtn.textContent = "×";
      wipeBtn.title = `Hapus sesi port ${s.port}`;
      wipeBtn.addEventListener("click", () => wipeSession(s.port));
      btns.appendChild(wipeBtn);

      item.append(meta, btns);
      sessionListEl.appendChild(item);
    }
  }

  // 3. Auto-Allow Policy
  autoReadEl.checked = Boolean(autoPolicy.autoRead);
  autoEditEl.checked = Boolean(autoPolicy.autoEdit);
  autoInsertEl.checked = Boolean(autoPolicy.autoInsert);
  autoSendEl.checked = Boolean(autoPolicy.autoSend);
  maxStepsEl.value = String(autoPolicy.maxSteps || 5);

  // Status bar atas
  if (sessionArr.length === 0) {
    setStatus("Belum ada workspace terhubung. Jalankan ztbridge lalu Connect di bawah.", "#fbbf24");
  } else if (isGeminiTab && boundSession) {
    setStatus(
      boundSession.online
        ? `Tab ini terhubung ke ${boundSession.workspace} (:${boundSession.port})`
        : `Server ${boundSession.workspace} (:${boundSession.port}) sedang OFFLINE`,
      boundSession.online ? "#4ade80" : "#f87171"
    );
  } else if (isGeminiTab) {
    setStatus(`${sessionArr.length} workspace siap. Pilih workspace di atas untuk tab ini.`, "#38bdf8");
  } else {
    setStatus(`${sessionArr.length} workspace aktif di background. Buka gemini.google.com.`, "#38bdf8");
  }
}

async function refreshAll({ updateSuggestedPort = false } = {}) {
  await detectActiveTab();
  const res = await chrome.runtime.sendMessage({
    type: "GET_POPUP_STATE",
    activeTabId: isGeminiTab ? activeTabId : null,
  });
  if (res?.ok) {
    currentState = res;
    if (updateSuggestedPort && !tokenEl.value.trim()) {
      portEl.value = String(suggestNextPort(res.sessions));
    }
    renderState();
  } else {
    setStatus(res?.error || "Gagal memuat state.", "#f87171");
  }
}

async function bindTabToPort(port) {
  if (!isGeminiTab || !activeTabId) return;
  const res = await chrome.runtime.sendMessage({
    type: "BIND_TAB",
    tabId: activeTabId,
    port: port ? Number(port) : null,
  });
  if (res?.ok) {
    flashBadge(tabBadgeEl, port ? `Bound :${port} ✓` : "Unbound");
    await refreshAll();
  } else {
    flashBadge(tabBadgeEl, "Gagal", true);
  }
}

async function wipeSession(port) {
  await chrome.runtime.sendMessage({ type: "WIPE_SESSION", port });
  await refreshAll({ updateSuggestedPort: true });
}

async function applyLiveConfig() {
  const boundPort = currentState.boundPort;
  if (!boundPort) return;
  profileEl.disabled = true;
  allowGitWriteEl.disabled = true;

  const res = await chrome.runtime.sendMessage({
    type: "UPDATE_CONFIG",
    port: boundPort,
    profile: profileEl.value,
    allowGitWrite: allowGitWriteEl.checked,
  });

  profileEl.disabled = false;
  allowGitWriteEl.disabled = false;

  if (res?.ok) {
    flashBadge(tabBadgeEl, "Tersimpan ✓");
    await refreshAll();
  } else {
    flashBadge(tabBadgeEl, "Gagal update", true);
    await refreshAll();
  }
}

async function applyAutoPolicy() {
  if (autoSendEl.checked && !autoInsertEl.checked) {
    autoInsertEl.checked = true;
  }
  if (!autoInsertEl.checked && autoSendEl.checked) {
    autoSendEl.checked = false;
  }

  const res = await chrome.runtime.sendMessage({
    type: "UPDATE_AUTO_POLICY",
    autoPolicy: {
      autoRead: autoReadEl.checked,
      autoEdit: autoEditEl.checked,
      autoInsert: autoInsertEl.checked,
      autoSend: autoSendEl.checked,
      maxSteps: Number(maxStepsEl.value) || 5,
    },
  });

  if (res?.ok) {
    currentState.autoPolicy = res.autoPolicy;
    flashBadge(autoBadgeEl, "Aktif ✓");
    renderState();
  } else {
    flashBadge(autoBadgeEl, "Gagal", true);
  }
}

// --- Event Listeners ---
document.getElementById("copyId").addEventListener("click", async () => {
  await navigator.clipboard.writeText(chrome.runtime.id);
  setStatus(`Extension ID tersalin: ${chrome.runtime.id}`, "#38bdf8");
});

document.getElementById("connect").addEventListener("click", async () => {
  const port = Number(portEl.value) || 43110;
  const token = tokenEl.value.trim();
  if (!token) {
    setStatus("Masukkan Session Token terlebih dahulu.", "#fbbf24");
    return;
  }

  setStatus(`Menghubungkan ke port ${port}...`, "#38bdf8");
  const res = await chrome.runtime.sendMessage({
    type: "CONNECT_SESSION",
    port,
    token,
    bindTabId: isGeminiTab ? activeTabId : null,
  });

  if (res?.ok) {
    tokenEl.value = "";
    flashBadge(tabBadgeEl, "Connected ✓");
    await refreshAll({ updateSuggestedPort: true });
  } else {
    setStatus(res?.error || "Gagal terhubung.", "#f87171");
  }
});

document.getElementById("wipeAll").addEventListener("click", () => wipeSession("ALL"));
tabWorkspaceSelectEl.addEventListener("change", () => bindTabToPort(tabWorkspaceSelectEl.value));
profileEl.addEventListener("change", applyLiveConfig);
allowGitWriteEl.addEventListener("change", applyLiveConfig);

autoReadEl.addEventListener("change", applyAutoPolicy);
autoEditEl.addEventListener("change", applyAutoPolicy);
autoInsertEl.addEventListener("change", () => {
  if (!autoInsertEl.checked) autoSendEl.checked = false;
  applyAutoPolicy();
});
autoSendEl.addEventListener("change", () => {
  if (autoSendEl.checked) autoInsertEl.checked = true;
  applyAutoPolicy();
});
maxStepsEl.addEventListener("change", applyAutoPolicy);

refreshAll({ updateSuggestedPort: true });