// Test-only bridge. Never loaded by the extension manifest.
const fixtureProvider = document.body.dataset.provider;
ZT.providerFor = () => ({ id: fixtureProvider, name: fixtureProvider });
let fixtureHandler, fixtureExecutions = 0, fixtureSends = 0, fixtureView, fixtureActions, fixtureShadow;
const fixtureAttach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function(options) { fixtureShadow = fixtureAttach.call(this, options); return fixtureShadow; };
Object.defineProperty(ZT, 'createWidget', { configurable: true, set(factory) {
  Object.defineProperty(ZT, 'createWidget', { configurable: true, value: actions => {
    fixtureActions = actions;
    const widget = factory(actions), original = widget.render;
    widget.render = value => { fixtureView = value; return original(value); };
    return widget;
  } });
} });
let fixturePolicy = ZT.defaultPolicy(), fixturePolicyRevision = 0, fixturePreviewError = null, fixtureAcceptSend = true;
const fixtureState = () => ({ bound: true, port: 43110, workspace: 'fixture-workspace', workspaceId: 'fixture', serverId: 'fixture-server',
  bindingId: 'fixture-binding', provider: fixtureProvider, conversationId: location.pathname, path: location.pathname,
  profile: 'strict', autoPolicy: fixturePolicy, policyRevision: fixturePolicyRevision });
globalThis.chrome = { runtime: {
  onMessage: { addListener: fn => { fixtureHandler = fn; } },
  sendMessage: async msg => {
    if (msg.type === 'GET_TAB_STATE') return { ok: true, state: fixtureState() };
    if (msg.type === 'GET_HISTORY') return { ok: true, history: { seen: [], logs: [], notes: '' } };
    if (msg.type === 'PREVIEW_TOOL' && fixturePreviewError) return { ok: false, error: fixturePreviewError };
    if (msg.type === 'PREVIEW_TOOL') return { ok: true, approvalId: 'test-preview', baseHash: 'test-hash', newHash: 'new-test-hash', diff: '--- a/demo.js\n+++ b/demo.js\n@@ -1,1 +1,1 @@\n-old\n+new', expiresInSeconds: 300 };
    if (msg.type === 'EXECUTE_TOOL') { fixtureExecutions++; return { ok: true, output: 'fixture output', fileHash: 'test-hash' }; }
    return { ok: true };
  },
} };
const fixtureEditor = document.querySelector('textarea, [contenteditable="true"]');
function fixtureAddUser(text) {
  const node = document.createElement(fixtureProvider === 'gemini' ? 'user-query' : 'div');
  if (fixtureProvider === 'chatgpt') node.setAttribute('data-message-author-role', 'user');
  if (fixtureProvider === 'claude') node.setAttribute('data-testid', 'user-message');
  node.textContent = text; fixtureEditor.parentElement.insertBefore(node, fixtureEditor); return node;
}
fixtureEditor.addEventListener('paste', event => {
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
  get executions() { return fixtureExecutions; }, get sends() { return fixtureSends; }, state: fixtureState,
  get view() { return fixtureView; }, get actions() { return fixtureActions; }, get shadow() { return fixtureShadow; },
  addUser: fixtureAddUser,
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
