ZT.adapters.claude = () => ZT.createAdapter({
  id: 'claude', name: 'Claude',
  editors: ['div.ProseMirror[contenteditable="true"]', '[contenteditable="true"][role="textbox"]', '[contenteditable="true"][data-placeholder]'],
  send: ['button[aria-label="Send message" i]', 'button[aria-label="Send Message" i]', 'button[data-testid="send-button"]', 'button[aria-label="Kirim pesan" i]'],
  stop: ['button[aria-label="Stop response" i]', 'button[aria-label="Stop generating" i]', 'button[data-testid="stop-button"]', 'button[aria-label*="Hentikan" i]'],
  streaming: '[data-is-streaming="true"], [data-testid="assistant-message"][aria-busy="true"]',
  responses: '[data-is-streaming], [data-testid="assistant-message"], .font-claude-response',
  turns: '[data-testid="user-message"], [data-is-streaming], [data-testid="assistant-message"], .font-claude-response', users: '[data-testid="user-message"]',
  fileInputs: ['input[data-testid="file-upload"]', 'input[type="file"]'],
  uploadTriggers: ['button[aria-label*="Attach" i]', 'button[data-testid="file-upload-button"]', 'button[aria-label*="Add content" i]'],
  dropTargets: ['fieldset', 'div.ProseMirror', '[contenteditable="true"]'],
});
