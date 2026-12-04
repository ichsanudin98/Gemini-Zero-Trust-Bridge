ZT.createAdapter = (config, doc = document, loc = location) => {
  const visible = (el) => Boolean(el && el.getBoundingClientRect().width && el.getBoundingClientRect().height && !el.closest('[hidden], [aria-hidden="true"]'));
  const first = (selectors) => selectors.flatMap(s => [...doc.querySelectorAll(s)]).find(visible) || null;
  // Quill/ProseMirror represent pasted newlines as paragraphs. innerText can
  // introduce extra paragraph spacing, while textContent drops the newlines.
  const text = (el) => {
    if ('value' in el) return el.value;
    const read = node => {
      if (node.nodeType === 3) return node.nodeValue;
      if (node.nodeName === 'BR') return '\n';
      const children = [...node.childNodes];
      return children.map((child, i) => {
        const value = read(child);
        const block = /^(P|DIV|LI|PRE)$/.test(child.nodeName);
        return value + (block && i < children.length - 1 && !value.endsWith('\n') ? '\n' : '');
      }).join('');
    };
    return read(el).replace(/\r\n/g, '\n');
  };
  const editor = () => first(config.editors);
  const sendButton = () => first(config.send)?.closest('button') || first(config.send);
  const busy = () => Boolean(first(config.stop) || doc.querySelector(config.streaming));
  const responseNodes = () => [...doc.querySelectorAll(config.responses)].filter(el => visible(el) && !el.parentElement?.closest(config.responses));
  const userNodes = () => [...doc.querySelectorAll(config.users)].filter(visible);
  const isEditor = (target) => { const el = editor(); return Boolean(el && (el === target || el.contains(target))); };
  async function insert(value, { requireEmpty = false, cancelled = () => false } = {}) {
    const el = editor();
    if (cancelled() || !el || busy() || (requireEmpty && text(el).trim())) return { ok: false, error: 'Editor belum siap, konteks berubah, atau ada draft. Gunakan Copy / .txt.' };
    const before = text(el), expected = before ? `${before}\n${value}` : value;
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return { ok: false, error: 'Setter editor tidak tersedia.' };
      setter.call(el, expected);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      // Keep the existing Gemini paste path; verify full content, not only its length.
      const range = doc.createRange(); range.selectNodeContents(el); range.collapse(false);
      const selection = doc.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      let handled = false;
      try {
        const transfer = new DataTransfer(); transfer.setData('text/plain', before ? `\n${value}` : value);
        const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
        el.dispatchEvent(event);
        await new Promise(r => setTimeout(r, 250));
        handled = text(el).includes(value);
      } catch { /* use the browser editing command below */ }
      if (!handled && !cancelled() && text(el).trim() === before.trim()) {
        doc.execCommand('insertText', false, before ? `\n${value}` : value);
      }
    }
    await new Promise(r => setTimeout(r, 150));
    if (cancelled()) return { ok: false, error: 'Penyisipan dihentikan karena konteks/kebijakan berubah. Periksa draft.' };
    const actual = text(editor() || el).replace(/\r\n/g, '\n').trim();
    return actual === expected.replace(/\r\n/g, '\n').trim()
      ? { ok: true, draft: actual }
      : { ok: false, error: 'Editor tidak mengonfirmasi teks lengkap. Periksa draft; jangan kirim otomatis.' };
  }
  async function send(expected, cancelled = () => false) {
    // Never click while generating, with a changed draft, or after navigation/policy change.
    for (let i = 0; i < 20; i++) {
      if (cancelled() || busy()) return { ok: false, error: 'Auto-Send dibatalkan atau respons masih berjalan.' };
      const el = editor(), button = sendButton();
      if (!el || text(el).trim() !== expected.trim()) return { ok: false, error: 'Draft berubah; Auto-Send dihentikan.' };
      if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
        button.click();
        // A dispatched click is never retried. Observe acceptance instead.
        for (let j = 0; j < 15; j++) {
          await new Promise(r => setTimeout(r, 200));
          if (cancelled()) return { ok: false, dispatched: true, error: 'Konteks berubah setelah klik Kirim. Periksa percakapan.' };
          if (busy() || !(text(editor() || el).trim())) return { ok: true };
        }
        return { ok: false, dispatched: true, error: 'Klik Kirim sudah dikirim tetapi penerimaan belum terkonfirmasi. Periksa chat; jangan kirim ulang otomatis.' };
      }
      await new Promise(r => setTimeout(r, 150));
    }
    return { ok: false, error: 'Tombol Kirim belum siap. Tekan Kirim manual.' };
  }
  return {
    id: config.id, name: config.name,
    capabilities: { scan: true, insert: true, autoSend: true, handoff: true },
    conversationPath: () => loc.pathname,
    editor, isEditor, isGenerating: busy, responseNodes, userNodes,
    userText: node => text(node.querySelector('.query-text') || node).trim(),
    afterNewUser: (response, oldUsers) => {
      const latest = userNodes().at(-1);
      return Boolean(latest && !oldUsers.has(latest) && (latest.compareDocumentPosition(response) & 4));
    },
    isSendTarget: (target) => { const btn = sendButton(); return Boolean(btn && (target === btn || btn.contains(target))); },
    blocks: () => responseNodes().flatMap((response, index, all) => [...response.querySelectorAll('pre code, code')]
      .filter(block => !block.parentElement?.closest('code'))
      .map(block => ({ block, response, latest: index === all.length - 1, text: block.textContent?.trim() || '' }))),
    turns: () => [...doc.querySelectorAll(config.turns)].filter(visible).map(el => ({
      role: el.matches(config.users) ? 'USER' : 'ASSISTANT', text: (el.innerText || el.textContent || '').trim(),
    })),
    diagnostics: () => ({ provider: config.name, editor: Boolean(editor()), send: Boolean(sendButton()),
      responses: responseNodes().length, generating: busy(), draft: Boolean(editor() && text(editor()).trim()),
      capabilities: { scan: true, insert: Boolean(editor()), autoSend: Boolean(editor() && sendButton()), handoff: true } }),
    insert, send,
  };
};
