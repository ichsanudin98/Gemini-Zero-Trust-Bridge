globalThis.ZT = globalThis.ZT || {};
ZT.providerInfo = [
  { id: 'gemini', name: 'Gemini', origin: 'https://gemini.google.com' },
  { id: 'chatgpt', name: 'ChatGPT', origin: 'https://chatgpt.com' },
  { id: 'claude', name: 'Claude', origin: 'https://claude.ai' },
];
ZT.providerFor = (url) => {
  try { return ZT.providerInfo.find(p => p.origin === new URL(url).origin) || null; } catch { return null; }
};
ZT.adapters = {};
