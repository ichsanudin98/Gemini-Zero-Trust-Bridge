ZT.createAdapter = (config, doc = document, loc = location) => {
  const visible = el => {
    if (!el?.isConnected || !el.getBoundingClientRect().width || !el.getBoundingClientRect().height || el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    for (let node = el; node?.nodeType === 1; node = node.parentElement) {
      const style = doc.defaultView.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
    }
    return true;
  };
  const enabled = el => visible(el) && !el.disabled && !el.readOnly && !el.closest('[aria-disabled="true"]');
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
  const editor = () => {
    const candidates = [...new Set(config.editors.flatMap(selector => [...doc.querySelectorAll(selector)]))]
      .filter(el => enabled(el) && (el.tagName === 'TEXTAREA' || el.isContentEditable));
    const focused = doc.activeElement;
    return candidates.find(el => el === focused || el.contains(focused)) || candidates[0] || null;
  };
  const sendButton = () => first(config.send)?.closest('button') || first(config.send);
  const busy = () => Boolean(first(config.stop) || [...doc.querySelectorAll(config.streaming)].some(visible));
  const responseNodes = () => [...doc.querySelectorAll(config.responses)].filter(el => visible(el) && !el.parentElement?.closest(config.responses));
  const userNodes = () => [...doc.querySelectorAll(config.users)].filter(visible);
  const isEditor = (target) => { const el = editor(); return Boolean(el && (el === target || el.contains(target))); };
  const normalized = value => value.replace(/\r\n/g, '\n').trim();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitingEditor = (error = 'Menunggu editor siap…', extra = {}) => ({ ok: false, retryable: true, waitKind: 'editor', error, ...extra });
  async function insert(value, { requireEmpty = false, resumeDraft, cancelled = () => false } = {}) {
    const el = editor();
    if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
    if (!el || busy()) return waitingEditor(busy() ? 'Menunggu AI selesai menjawab…' : undefined);
    const before = text(el);
    // A delayed insertion from our previous attempt may have completed meanwhile.
    if (resumeDraft && normalized(before) === normalized(resumeDraft)) return { ok: true, draft: normalized(before) };
    if (requireEmpty && before.trim()) return { ok: false, retryable: true, waitKind: 'draft', error: 'Menunggu draft kamu kosong…' };
    const expected = before ? `${before}\n${value}` : value;
    el.focus();
    if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
    if (editor() !== el || busy()) return waitingEditor();
    if (text(el) !== before) return { ok: false, retryable: true, waitKind: 'draft', error: 'Menunggu draft kamu kosong…' };
    if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return { ok: false, error: 'Setter editor tidak tersedia.' };
      setter.call(el, expected);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const range = doc.createRange(); range.selectNodeContents(el); range.collapse(false);
      const selection = doc.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      let handled = false;
      try {
        const transfer = new DataTransfer(); transfer.setData('text/plain', before ? `\n${value}` : value);
        const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
        el.dispatchEvent(event);
        await wait(250);
        // A provider that consumed paste may commit later; do not insert a second copy.
        handled = event.defaultPrevented || normalized(text(el)) === normalized(expected);
      } catch { /* Try the existing browser editing path only on the same untouched editor. */ }
      if (!handled && !cancelled() && el.isConnected && editor() === el && text(el) === before && !busy()) {
        // Restore selection after a provider rerender/focus change, without editing another composer.
        const range = doc.createRange(); range.selectNodeContents(el); range.collapse(false);
        const selection = doc.getSelection(); selection.removeAllRanges(); selection.addRange(range); el.focus();
        doc.execCommand('insertText', false, before ? `\n${value}` : value);
      }
    }
    // Provider state can commit asynchronously or replace the composer after input.
    for (let i = 0; i < 8; i++) {
      await wait(150);
      if (cancelled()) return { ok: false, error: 'Penyisipan dihentikan karena konteks/kebijakan berubah. Periksa draft.' };
      const current = editor();
      if (current && normalized(text(current)) === normalized(expected)) return { ok: true, draft: normalized(expected) };
      if (current && text(current).trim() && text(current) !== before) return { ok: false, error: 'Draft berubah atau teks hanya masuk sebagian. Periksa draft sebelum melanjutkan.' };
    }
    const current = editor();
    if (!current || text(current) === before || !text(current).trim()) return waitingEditor('Menunggu editor menerima hasil…', { expectedDraft: expected });
    return { ok: false, error: 'Editor tidak mengonfirmasi teks lengkap. Periksa draft.' };
  }
  async function send(expected, cancelled = () => false) {
    for (let i = 0; i < 20; i++) {
      if (cancelled()) return { ok: false, error: 'Auto-Send dibatalkan.' };
      if (busy()) return waitingEditor('Menunggu AI selesai menjawab…');
      const el = editor(), button = sendButton();
      if (!el) return waitingEditor();
      if (normalized(text(el)) !== normalized(expected)) {
        // Before dispatch, an empty replacement editor is safe to refill with the stored result.
        if (!text(el).trim()) return waitingEditor('Editor dimuat ulang; menyiapkan hasil kembali…', { needsInsert: true });
        return { ok: false, error: 'Draft berubah; Auto-Send dihentikan.' };
      }
      if (button && enabled(button)) {
        const previousUsers = new WeakSet(userNodes());
        button.click();
        // Only a newly observed matching user message confirms acceptance. Empty or
        // replaced composers and unrelated generation indicators are not receipts.
        for (let j = 0; j < 30; j++) {
          await wait(200);
          if (cancelled()) return { ok: false, dispatched: true, error: 'Konteks berubah setelah klik Kirim. Periksa percakapan.' };
          if (userNodes().some(node => {
            if (previousUsers.has(node)) return false;
            const actual = userText(node);
            if (normalized(actual) === normalized(expected)) return true;
            // Provider chrome may append copy/action labels to a rendered message.
            // A matching anchored protocol receipt is authoritative, as in controller reconciliation.
            const receipt = ZT.resultReceipt?.(actual), wanted = ZT.resultReceipt?.(expected);
            return Boolean(receipt && wanted && receipt.id === wanted.id && receipt.status === wanted.status
              && (!receipt.tool || !wanted.tool || receipt.tool === wanted.tool));
          })) return { ok: true, dispatched: true };
        }
        return { ok: false, dispatched: true, error: 'Klik Kirim sudah dikirim tetapi penerimaan belum terkonfirmasi. Periksa chat; jangan kirim ulang otomatis.' };
      }
      await wait(150);
    }
    return { ok: false, retryable: true, waitKind: 'send', error: 'Menunggu tombol Kirim siap…' };
  }
  const userText = node => text(node.querySelector('.query-text') || node).trim();
  return {
    id: config.id, name: config.name,
    capabilities: { scan: true, insert: true, autoSend: true, handoff: true },
    conversationPath: () => loc.pathname,
    editor, isEditor, isGenerating: busy, responseNodes, userNodes,
    userText,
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
