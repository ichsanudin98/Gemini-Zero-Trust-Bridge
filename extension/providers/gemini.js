ZT.adapters.gemini = () => ZT.createAdapter({
  id: 'gemini', name: 'Gemini', nativeInsert: true,
  editors: ['rich-textarea [contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', '[role="textbox"][contenteditable="true"]'],
  send: ['button.send-button', 'button[data-test-id="send-button"]', 'button[aria-label*="Send message" i]', 'button[aria-label*="Kirim pesan" i]'],
  stop: ['button[aria-label*="Stop response" i]', 'button[aria-label*="Stop generating" i]', 'button[aria-label*="Hentikan" i]', 'button.stop-button'],
  streaming: 'model-response[aria-busy="true"], model-response .response-content[aria-busy="true"], model-response message-content[aria-busy="true"]',
  responses: 'model-response', turns: 'user-query, model-response', users: 'user-query',
  fileInputs: ['input[type="file"][name="Filedata"]', 'uploader input[type="file"]', 'input[type="file"]'],
  uploadTriggers: ['button[aria-label*="Add files" i]', 'button[aria-label*="Upload" i]', 'button[aria-label*="Tambah file" i]', 'button[mattooltip*="Add" i]'],
  dropTargets: ['rich-textarea', '.text-input-field', 'div.ql-editor'],
});
