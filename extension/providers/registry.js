globalThis.ZT = globalThis.ZT || {};
ZT.providerInfo = [
  { id: 'gemini', name: 'Gemini', origin: 'https://gemini.google.com', newChatUrl: 'https://gemini.google.com/app' },
  { id: 'chatgpt', name: 'ChatGPT', origin: 'https://chatgpt.com', newChatUrl: 'https://chatgpt.com/' },
  { id: 'claude', name: 'Claude', origin: 'https://claude.ai', newChatUrl: 'https://claude.ai/new' },
];
ZT.providerFor = (url) => {
  try { return ZT.providerInfo.find(p => p.origin === new URL(url).origin) || null; } catch { return null; }
};
ZT.adapters = {};
