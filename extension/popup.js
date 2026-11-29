const extIdEl = document.getElementById("extId");
const portEl = document.getElementById("port");
const tokenEl = document.getElementById("token");
const statusEl = document.getElementById("status");
const settingsBoxEl = document.getElementById("settingsBox");
const profileEl = document.getElementById("profile");
const allowGitWriteEl = document.getElementById("allowGitWrite");
const policyInfoEl = document.getElementById("policyInfo");
const saveBadgeEl = document.getElementById("saveBadge");

extIdEl.value = chrome.runtime.id;

let badgeTimer = null;
function flashSaved(text, isError = false) {
  saveBadgeEl.textContent = text;
  saveBadgeEl.style.color = isError ? "#f87171" : "#4ade80";
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    saveBadgeEl.textContent = "";
  }, 2200);
}

function setSettingsEnabled(enabled) {
  settingsBoxEl.classList.toggle("disabled", !enabled);
  profileEl.disabled = !enabled;
  allowGitWriteEl.disabled = !enabled;
}

function renderPolicyInfo(res) {
  const cmds = Array.isArray(res.allowedCommands) ? res.allowedCommands.join(", ") : "-";
  const gitMode = res.allowGitWrite ? "READ + ADD/COMMIT/RM (NO PUSH)" : "READ-ONLY";
  policyInfoEl.textContent = `CLI: ${cmds} | Git: ${gitMode}`;
}

async function refreshStatus() {
  const { port } = await chrome.storage.session.get(["port"]);
  if (port) portEl.value = port;

  const res = await chrome.runtime.sendMessage({ type: "HEALTH" });
  if (res?.ok) {
    statusEl.textContent = `Connected | Workspace: ${res.workspace} | Docker: ${res.dockerMode ? "ON" : "OFF"}`;
    statusEl.style.color = "#4ade80";
    profileEl.value = res.profile || "strict";
    allowGitWriteEl.checked = Boolean(res.allowGitWrite);
    renderPolicyInfo(res);
    setSettingsEnabled(true);
  } else {
    statusEl.textContent = `Disconnected: ${res?.error || "Tidak terhubung"}`;
    statusEl.style.color = "#f87171";
    policyInfoEl.textContent = "Hubungkan server dulu untuk mengatur.";
    setSettingsEnabled(false);
  }
}

async function applySettings() {
  setSettingsEnabled(false);
  const res = await chrome.runtime.sendMessage({
    type: "UPDATE_CONFIG",
    profile: profileEl.value,
    allowGitWrite: allowGitWriteEl.checked,
  });

  if (res?.ok) {
    profileEl.value = res.profile;
    allowGitWriteEl.checked = Boolean(res.allowGitWrite);
    renderPolicyInfo(res);
    setSettingsEnabled(true);
    flashSaved("Tersimpan ✓");
  } else {
    flashSaved("Gagal update", true);
    await refreshStatus();
  }
}

document.getElementById("copyId").addEventListener("click", async () => {
  await navigator.clipboard.writeText(chrome.runtime.id);
  statusEl.textContent = "Extension ID tersalin ke clipboard.";
  statusEl.style.color = "#38bdf8";
});

document.getElementById("connect").addEventListener("click", async () => {
  const token = tokenEl.value.trim();
  const port = Number(portEl.value) || 43110;
  if (!token) {
    statusEl.textContent = "Masukkan Session Token terlebih dahulu.";
    statusEl.style.color = "#fbbf24";
    return;
  }
  await chrome.storage.session.set({ token, port });
  tokenEl.value = "";
  await refreshStatus();
});

document.getElementById("disconnect").addEventListener("click", async () => {
  await chrome.storage.session.clear();
  statusEl.textContent = "Token dihapus dari RAM.";
  statusEl.style.color = "#fbbf24";
  policyInfoEl.textContent = "Hubungkan server dulu untuk mengatur.";
  setSettingsEnabled(false);
});

profileEl.addEventListener("change", applySettings);
allowGitWriteEl.addEventListener("change", applySettings);

refreshStatus();