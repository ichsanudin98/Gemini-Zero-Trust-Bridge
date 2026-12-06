// Test-only bridge. Never loaded by the extension manifest.
const fixtureFonts = document.createElement('link'); fixtureFonts.rel = 'stylesheet'; fixtureFonts.href = '/extension/ui/fonts.css'; document.head.append(fixtureFonts);
const fixtureProvider = document.body.dataset.provider;
ZT.providerFor = () => ({ id: fixtureProvider, name: fixtureProvider });
let fixtureCopiedText = '';
// Capture writes in regression fixtures so tests never change the user's clipboard.
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { fixtureCopiedText = value; } } });
let fixtureHandler, fixtureExecutions = 0, fixtureSends = 0, fixtureView, fixtureActions, fixtureShadow;
const fixtureAttach = Element.prototype.attachShadow;
// Open shadow is opt-in for visual automation against local fixture data only.
const fixtureVisual = new URL(location.href).searchParams.has('visual');
Element.prototype.attachShadow = function(options) { fixtureShadow = fixtureAttach.call(this, fixtureVisual ? { ...options, mode: 'open' } : options); return fixtureShadow; };
Object.defineProperty(ZT, 'createWidget', { configurable: true, set(factory) {
  Object.defineProperty(ZT, 'createWidget', { configurable: true, value: actions => {
    fixtureActions = actions;
    const widget = factory(actions), original = widget.render;
    widget.render = value => { fixtureView = value; return original(value); };
    return widget;
  } });
} });
let fixturePolicy = fixtureVisual && new URL(location.href).searchParams.has('auto') ? ZT.modePolicy('read') : ZT.offPolicy(), fixturePolicyRevision = 0, fixturePreviewError = null, fixtureAcceptSend = true;
const fixtureState = () => ({ bound: true, port: 43110, workspace: 'fixture-workspace', workspaceId: 'fixture', serverId: 'fixture-server',
  bindingId: 'fixture-binding', provider: fixtureProvider, conversationId: location.pathname, path: location.pathname,
  profile: 'strict', toolchains: ['node', 'python', 'go', 'gradle'], allowGitWrite: true, autoPolicy: fixturePolicy, policyRevision: fixturePolicyRevision });
globalThis.chrome = { storage: { local: { get: async key => ({ [key]: structuredClone((globalThis.fixtureAppearance || (fixtureVisual ? JSON.parse(sessionStorage.getItem('ztFixtureAppearance') || '{}') : {}))[key]) }), set: async data => { globalThis.fixtureAppearance = { ...globalThis.fixtureAppearance, ...structuredClone(data) }; if (fixtureVisual) sessionStorage.setItem('ztFixtureAppearance', JSON.stringify(globalThis.fixtureAppearance)); } } }, runtime: {
  getURL: file => `/extension/${file}`,
  onMessage: { addListener: fn => { fixtureHandler = fn; } },
  sendMessage: async msg => {
    if (msg.type === 'GET_TAB_STATE') return { ok: true, state: fixtureState() };
    if (msg.type === 'GET_SKILLS') return { ok: true, total: 1, skills: [{ id: 'skill-' + '1'.repeat(24), name: 'fixture-review', description: 'Review fixture code.' }] };
    if (msg.type === 'GET_HISTORY') return { ok: true, history: { seen: [], logs: [], notes: '' } };
    if (msg.type === 'PREVIEW_TOOL' && fixturePreviewError) return { ok: false, error: fixturePreviewError };
    if (msg.type === 'PREVIEW_TOOL') return { ok: true, approvalId: 'test-preview', baseHash: 'test-hash', newHash: 'new-test-hash', diff: '--- a/demo.js\n+++ b/demo.js\n@@ -1,1 +1,1 @@\n-old\n+new', expiresInSeconds: 300 };
    if (msg.type === 'EXECUTE_TOOL') { fixtureExecutions++; if (msg.call.tool === 'read_skill') return { ok: true, output: 'Read the relevant files, review the change, and verify the result.', skill: { name: 'fixture-review' } }; return { ok: true, output: 'fixture output', fileHash: 'test-hash' }; }
    return { ok: true };
  },
} };
let fixtureEditor = document.querySelector('textarea, [contenteditable="true"]');
function fixtureAddUser(text) {
  const node = document.createElement(fixtureProvider === 'gemini' ? 'user-query' : 'div');
  if (fixtureProvider === 'chatgpt') node.setAttribute('data-message-author-role', 'user');
  if (fixtureProvider === 'claude') node.setAttribute('data-testid', 'user-message');
  node.textContent = text; fixtureEditor.parentElement.insertBefore(node, fixtureEditor); return node;
}
document.addEventListener('paste', event => {
  if (event.target !== fixtureEditor && !fixtureEditor.contains(event.target)) return;
  event.preventDefault();
  const value = event.clipboardData.getData('text/plain');
  if (fixtureEditor.tagName === 'TEXTAREA') fixtureEditor.value += value;
  else {
    const full = ZT.adapters[fixtureProvider]().userText(fixtureEditor) + value;
    fixtureEditor.replaceChildren(...full.split('\n').map(line => {
      const p = document.createElement('p'); if (line) p.textContent = line; else p.append(document.createElement('br')); return p;
    }));
  }
  fixtureEditor.dispatchEvent(new Event('input', { bubbles: true }));
});
document.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
  fixtureSends++;
  if (!fixtureAcceptSend) return;
  fixtureAddUser(fixtureEditor.value || ZT.adapters[fixtureProvider]().userText(fixtureEditor) || 'fixture user message');
  if (fixtureEditor.tagName === 'TEXTAREA') fixtureEditor.value = '';
  else fixtureEditor.textContent = '';
});
globalThis.fixture = {
  get copiedText() { return fixtureCopiedText; }, get executions() { return fixtureExecutions; }, get sends() { return fixtureSends; }, state: fixtureState,
  get view() { return fixtureView; }, get actions() { return fixtureActions; }, get shadow() { return fixtureShadow; },
  addUser: fixtureAddUser,
  replaceEditor() {
    const next = fixtureEditor.cloneNode(false); next.removeAttribute('readonly'); next.removeAttribute('disabled');
    fixtureEditor.replaceWith(next); fixtureEditor = next; return next;
  },
  setAcceptSend(value) { fixtureAcceptSend = value; },
  setPreviewError(value) { fixturePreviewError = value; },
  setPolicy(policy) { fixturePolicy = ZT.normalizePolicy(policy); fixturePolicyRevision++; fixtureHandler({ type: 'BRIDGE_STATE_CHANGED' }); },
  addAssistant(call) {
    const node = document.createElement(fixtureProvider === 'gemini' ? 'model-response' : 'div');
    if (fixtureProvider === 'chatgpt') node.setAttribute('data-message-author-role', 'assistant');
    if (fixtureProvider === 'claude') node.setAttribute('data-is-streaming', 'false');
    const pre = document.createElement('pre'), code = document.createElement('code');
    code.textContent = JSON.stringify({ __agent_bridge__: 'v1', ...call }); pre.append(code); node.append(pre);
    fixtureEditor.parentElement.insertBefore(node, fixtureEditor); return node;
  },
};

// Static malformed output for visual review; never enabled in production.
if (fixtureVisual && new URL(location.href).searchParams.has('format')) {
  ZT.adapters[fixtureProvider]().blocks()[0].block.textContent = '{"__agent_bridge__":"v1","id":"format-demo","tool":"write_file","args":{"content":"line one\nline two"}}';
}

if (fixtureVisual && new URL(location.href).searchParams.has('skills')) {
  ZT.adapters[fixtureProvider]().blocks()[0].block.textContent = JSON.stringify({ __agent_bridge__: 'v1', id: 'skill-demo', tool: 'read_skill', args: { skillId: 'skill-' + '1'.repeat(24) } });
}
