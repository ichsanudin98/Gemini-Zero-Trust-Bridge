const DEFAULT_AUTO_POLICY = {
  autoRead: false,
  autoEdit: false,
  autoInsert: false,
  autoSend: false,
  maxSteps: 5,
};

const READ_TOOLS = new Set(["list_files", "read_file", "search_text"]);
const EDIT_TOOLS = new Set(["patch_file", "write_file"]);

async function getStore() {
  const data = await chrome.storage.session.get(["sessions", "tabBindings", "autoPolicy"]);
  return {
    sessions: data.sessions && typeof data.sessions === "object" ? data.sessions : {},
    tabBindings: data.tabBindings && typeof data.tabBindings === "object" ? data.tabBindings : {},
    autoPolicy: { ...DEFAULT_AUTO_POLICY, ...(data.autoPolicy || {}) },
  };
}

async function saveStore(patch) {
  await chrome.storage.session.set(patch);
}

async function callServer(port, token, endpoint, payload = {}) {
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1024 || numericPort > 65535) {
    return { ok: false, error: "Port tidak valid." };
  }
  if (!token) {
    return { ok: false, error: "Token sesi tidak ditemukan." };
  }

  try {
    const res = await fetch(`http://127.0.0.1:${numericPort}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: `Gagal konek ke server port ${numericPort} (${err.message}).` };
  }
}

async function notifyTab(tabId) {
  if (!tabId) return;
  try {
    const { sessions, tabBindings, autoPolicy } = await getStore();
    const port = tabBindings[String(tabId)] || null;
    const session = port ? sessions[String(port)] || null : null;
    await chrome.tabs.sendMessage(tabId, {
      type: "BRIDGE_STATE_CHANGED",
      state: {
        bound: Boolean(session),
        port: session?.port || null,
        workspace: session?.workspace || null,
        profile: session?.profile || null,
        autoPolicy,
      },
    });
  } catch {
    // Tab bukan halaman Gemini atau belum termuat
  }
}

async function notifyAllGeminiTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
    await Promise.all(tabs.map((t) => notifyTab(t.id)));
  } catch {
    // Abaikan jika tidak ada tab Gemini
  }
}

// Bersihkan binding otomatis saat tab ditutup
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { tabBindings } = await getStore();
  if (Object.hasOwn(tabBindings, String(tabId))) {
    delete tabBindings[String(tabId)];
    await saveStore({ tabBindings });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const isFromPopup = sender.id === chrome.runtime.id && !sender.tab;
  const isFromGemini =
    sender.id === chrome.runtime.id &&
    sender.origin === "https://gemini.google.com" &&
    Boolean(sender.tab?.id);

  if (!isFromPopup && !isFromGemini) {
    sendResponse({ ok: false, error: "Unauthorized message sender." });
    return false;
  }

  // --- Endpoint Khusus Popup Extension ---
  if (msg.type === "GET_POPUP_STATE") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Hanya diizinkan dari Popup." });
      return false;
    }

    (async () => {
      const { sessions, tabBindings, autoPolicy } = await getStore();
      const ports = Object.keys(sessions);
      const updatedSessions = {};

      await Promise.all(
        ports.map(async (p) => {
          const s = sessions[p];
          const health = await callServer(s.port, s.token, "/health");
          if (health?.ok) {
            updatedSessions[p] = {
              ...s,
              online: true,
              workspace: health.workspace,
              profile: health.profile,
              allowGitWrite: Boolean(health.allowGitWrite),
              allowedCommands: health.allowedCommands || [],
              dockerMode: Boolean(health.dockerMode),
            };
          } else {
            updatedSessions[p] = {
              ...s,
              online: false,
              lastError: health?.error || "Offline",
            };
          }
        })
      );

      await saveStore({ sessions: updatedSessions });
      const activeTabId = msg.activeTabId ? String(msg.activeTabId) : null;
      const boundPort = activeTabId ? tabBindings[activeTabId] || null : null;

      // Jangan pernah kirim token mentah kembali ke UI kecuali tidak diperlukan
      const safeSessions = {};
      for (const [p, s] of Object.entries(updatedSessions)) {
        const { token, ...rest } = s;
        safeSessions[p] = rest;
      }

      sendResponse({
        ok: true,
        sessions: safeSessions,
        tabBindings,
        boundPort,
        autoPolicy,
      });
    })();
    return true;
  }

  if (msg.type === "CONNECT_SESSION") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Hanya diizinkan dari Popup." });
      return false;
    }

    (async () => {
      const port = Number(msg.port);
      const token = String(msg.token || "").trim();
      const health = await callServer(port, token, "/health");
      if (!health?.ok) {
        sendResponse({ ok: false, error: health?.error || "Gagal terhubung ke server." });
        return;
      }

      const { sessions, tabBindings } = await getStore();
      sessions[String(port)] = {
        port,
        token,
        online: true,
        workspace: health.workspace,
        profile: health.profile,
        allowGitWrite: Boolean(health.allowGitWrite),
        allowedCommands: health.allowedCommands || [],
        dockerMode: Boolean(health.dockerMode),
      };

      if (msg.bindTabId) {
        tabBindings[String(msg.bindTabId)] = port;
      }

      await saveStore({ sessions, tabBindings });
      if (msg.bindTabId) {
        await notifyTab(Number(msg.bindTabId));
      }
      sendResponse({ ok: true, workspace: health.workspace, port });
    })();
    return true;
  }

  if (msg.type === "BIND_TAB") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Hanya diizinkan dari Popup." });
      return false;
    }

    (async () => {
      const tabId = Number(msg.tabId);
      const { sessions, tabBindings } = await getStore();
      if (!msg.port) {
        delete tabBindings[String(tabId)];
      } else {
        const port = Number(msg.port);
        if (!sessions[String(port)]) {
          sendResponse({ ok: false, error: `Sesi port ${port} tidak ditemukan.` });
          return;
        }
        tabBindings[String(tabId)] = port;
      }
      await saveStore({ tabBindings });
      await notifyTab(tabId);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === "WIPE_SESSION") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Hanya diizinkan dari Popup." });
      return false;
    }

    (async () => {
      const { sessions, tabBindings } = await getStore();
      if (msg.port === "ALL") {
        await saveStore({ sessions: {}, tabBindings: {}, autoPolicy: { ...DEFAULT_AUTO_POLICY } });
        await notifyAllGeminiTabs();
        sendResponse({ ok: true });
        return;
      }

      const key = String(msg.port);
      delete sessions[key];
      const affectedTabs = [];
      for (const [tid, boundPort] of Object.entries(tabBindings)) {
        if (String(boundPort) === key) {
          delete tabBindings[tid];
          affectedTabs.push(Number(tid));
        }
      }
      await saveStore({ sessions, tabBindings });
      await Promise.all(affectedTabs.map((tid) => notifyTab(tid)));
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === "UPDATE_CONFIG") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Pengaturan hanya boleh diubah dari Popup Extension." });
      return false;
    }

    (async () => {
      const port = Number(msg.port);
      const { sessions } = await getStore();
      const s = sessions[String(port)];
      if (!s) {
        sendResponse({ ok: false, error: "Sesi workspace tidak ditemukan." });
        return;
      }
      const res = await callServer(s.port, s.token, "/config", {
        profile: msg.profile,
        allowGitWrite: msg.allowGitWrite,
      });
      if (res?.ok) {
        sessions[String(port)] = {
          ...s,
          online: true,
          profile: res.profile,
          allowGitWrite: Boolean(res.allowGitWrite),
          allowedCommands: res.allowedCommands || [],
        };
        await saveStore({ sessions });
        await notifyAllGeminiTabs();
      }
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === "UPDATE_AUTO_POLICY") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Auto-Allow hanya boleh diubah dari Popup Extension." });
      return false;
    }

    (async () => {
      const incoming = msg.autoPolicy || {};
      const autoSend = Boolean(incoming.autoSend);
      const autoInsert = autoSend ? true : Boolean(incoming.autoInsert);
      const maxSteps = Math.min(Math.max(Number(incoming.maxSteps) || 5, 1), 30);

      const autoPolicy = {
        autoRead: Boolean(incoming.autoRead),
        autoEdit: Boolean(incoming.autoEdit),
        autoInsert,
        autoSend,
        maxSteps,
      };
      await saveStore({ autoPolicy });
      await notifyAllGeminiTabs();
      sendResponse({ ok: true, autoPolicy });
    })();
    return true;
  }

  // --- Endpoint dari Content Script (gemini.google.com) ---
  if (msg.type === "GET_TAB_STATE") {
    if (!isFromGemini) {
      sendResponse({ ok: false, error: "Hanya dari gemini.google.com." });
      return false;
    }

    (async () => {
      const { sessions, tabBindings, autoPolicy } = await getStore();
      const port = tabBindings[String(sender.tab.id)] || null;
      const session = port ? sessions[String(port)] || null : null;
      sendResponse({
        ok: true,
        state: {
          bound: Boolean(session),
          port: session?.port || null,
          workspace: session?.workspace || null,
          profile: session?.profile || null,
          autoPolicy,
        },
      });
    })();
    return true;
  }

  // Kill-switch satu arah dari widget (HANYA bisa mematikan, tidak pernah bisa menyalakan)
  if (msg.type === "DISABLE_AUTO_EMERGENCY") {
    if (!isFromGemini) {
      sendResponse({ ok: false, error: "Unauthorized." });
      return false;
    }

    (async () => {
      const { autoPolicy } = await getStore();
      const disabled = {
        ...autoPolicy,
        autoRead: false,
        autoEdit: false,
        autoInsert: false,
        autoSend: false,
      };
      await saveStore({ autoPolicy: disabled });
      await notifyAllGeminiTabs();
      sendResponse({ ok: true, autoPolicy: disabled });
    })();
    return true;
  }

  if (msg.type === "EXECUTE_TOOL") {
    if (!isFromGemini) {
      sendResponse({ ok: false, error: "Eksekusi hanya diizinkan dari gemini.google.com." });
      return false;
    }

    (async () => {
      const { sessions, tabBindings, autoPolicy } = await getStore();
      const port = tabBindings[String(sender.tab.id)];
      const session = port ? sessions[String(port)] : null;

      if (!session) {
        sendResponse({
          ok: false,
          error: "Tab ini belum di-bind ke workspace mana pun. Klik ikon Popup Extension lalu pilih/connect workspace.",
        });
        return;
      }

      // Validasi Zero-Trust di Background untuk jalur Auto-Allow
      if (msg.isAuto) {
        const tool = String(msg.tool || "");
        if (READ_TOOLS.has(tool)) {
          if (!autoPolicy.autoRead) {
            sendResponse({ ok: false, error: "Auto-Allow Read-Only sedang tidak aktif." });
            return;
          }
        } else if (EDIT_TOOLS.has(tool)) {
          if (!autoPolicy.autoEdit) {
            sendResponse({ ok: false, error: "Auto-Allow Edit File sedang tidak aktif." });
            return;
          }
        } else {
          sendResponse({
            ok: false,
            error: `Tool '${tool}' tidak pernah diizinkan lewat Auto-Allow. Wajib klik Approve manual.`,
          });
          return;
        }
      }

      const res = await callServer(session.port, session.token, "/execute", {
        tool: msg.tool,
        args: msg.args,
      });
      sendResponse(res);
    })();
    return true;
  }

  return false;
});