ZT.adapters.chatgpt = () => ZT.createAdapter({
  id: 'chatgpt', name: 'ChatGPT',
  editors: ['#prompt-textarea[contenteditable="true"]', '#prompt-textarea', '#mobile-composer-prompt', 'textarea[data-testid="prompt-textarea"]'],
  send: ['button[data-testid="send-button"]', 'button[aria-label="Send message" i]', 'button[aria-label="Kirim pesan" i]'],
  stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop streaming" i]', 'button[aria-label*="Stop generating" i]', 'button[aria-label*="Hentikan" i]'],
  streaming: '[data-message-author-role="assistant"][aria-busy="true"], [data-message-author-role="assistant"] .result-streaming',
  responses: '[data-message-author-role="assistant"]',
  turns: '[data-message-author-role="user"], [data-message-author-role="assistant"]', users: '[data-message-author-role="user"]',
  fileInputs: ['form input[type="file"]', 'input[type="file"]'],
  uploadTriggers: ['button[data-testid="composer-plus-btn"]', 'button[aria-label*="Upload file" i]', 'button[aria-label*="Attach files" i]', 'button[aria-label*="Add files" i]'],
  dropTargets: ['form', '#prompt-textarea'],
});
