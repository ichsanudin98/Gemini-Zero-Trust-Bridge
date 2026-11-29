async function callLocalServer(endpoint, payload = {}) {
  const { token, port = 43110 } = await chrome.storage.session.get(["token", "port"]);
  if (!token) {
    return { ok: false, error: "Belum terhubung. Masukkan Session Token di popup extension." };
  }

  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1024 || numericPort > 65535) {
    return { ok: false, error: "Port tidak valid." };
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
    const data = await res.json();
    return data;
  } catch (err) {
    return { ok: false, error: `Gagal konek ke server lokal (${err.message}).` };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const isFromPopup = sender.id === chrome.runtime.id && !sender.tab;
  const isFromGemini =
    sender.id === chrome.runtime.id &&
    sender.origin === "https://gemini.google.com";

  if (!isFromPopup && !isFromGemini) {
    sendResponse({ ok: false, error: "Unauthorized message sender." });
    return false;
  }

  if (msg.type === "HEALTH") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "HEALTH hanya diizinkan dari popup." });
      return false;
    }
    callLocalServer("/health").then(sendResponse);
    return true;
  }

  if (msg.type === "UPDATE_CONFIG") {
    if (!isFromPopup) {
      sendResponse({ ok: false, error: "Pengaturan hanya boleh diubah dari Popup Extension." });
      return false;
    }
    callLocalServer("/config", {
      profile: msg.profile,
      allowGitWrite: msg.allowGitWrite,
    }).then(sendResponse);
    return true;
  }

  if (msg.type === "EXECUTE_TOOL") {
    if (!isFromGemini) {
      sendResponse({ ok: false, error: "Eksekusi hanya diizinkan dari gemini.google.com." });
      return false;
    }
    callLocalServer("/execute", { tool: msg.tool, args: msg.args }).then(sendResponse);
    return true;
  }

  return false;
});