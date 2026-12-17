ZT.createAdapter = (config, doc = document, loc = location) => {
  const visible = el => {
    if (!el?.isConnected || el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    if (typeof el.checkVisibility === 'function') {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    } else {
      for (let node = el; node?.nodeType === 1; node = node.parentElement) {
        const style = doc.defaultView.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
      }
    }
    const rect = el.getBoundingClientRect();
    return Boolean(rect.width && rect.height);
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
      let value = '';
      children.forEach((child, i) => {
        const block = /^(P|DIV|LI|PRE|UL|OL|BLOCKQUOTE|H[1-6])$/.test(child.nodeName);
        // Native contenteditable input can leave the first line as a bare text
        // node followed by DIV/P lines. A boundary is needed before that block,
        // as well as after it; otherwise the first two lines become joined.
        if (block && value && !value.endsWith('\n')) value += '\n';
        value += read(child);
        if (block && i < children.length - 1 && !value.endsWith('\n')) value += '\n';
      });
      return value;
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
  const stopButton = () => config.stop.flatMap(s => [...doc.querySelectorAll(s)]).find(enabled) || null;
  const streamingActive = () => {
    const markers = [...doc.querySelectorAll(config.streaming)].filter(visible);
    if (!markers.length) return false;
    const latest = responseNodes({ limit: 4 }).at(-1);
    if (!latest) return true;
    return markers.some(el => {
      const owner = el.closest(config.responses);
      return !owner || owner === latest;
    });
  };
  const busy = () => Boolean(stopButton() || streamingActive());
  const tailVisible = (selector, limit, extraFilter) => {
    const all = [...doc.querySelectorAll(selector)];
    const start = limit > 0 && all.length > limit ? all.length - limit : 0;
    const out = [];
    for (let i = start; i < all.length; i++) {
      const el = all[i];
      if (visible(el) && (!extraFilter || extraFilter(el))) out.push(el);
    }
    return out;
  };
  const responseNodes = ({ limit = 0 } = {}) => tailVisible(config.responses, limit, el => !el.parentElement?.closest(config.responses));
  const userNodes = ({ limit = 0 } = {}) => tailVisible(config.users, limit);
  const isEditor = (target) => { const el = editor(); return Boolean(el && (el === target || el.contains(target))); };
  const BUILD_VERSION = globalThis.chrome?.runtime?.getManifest?.()?.version || '2.8.2';
  const normalized = value => value.replace(/\r\n?/g, '\n').trim();
  let lastDeliveryDiagnostic = null, writeStrategy = 'none';
  const matchesDraft = (el, expected) => normalized(text(el)) === normalized(expected)
    || (el.isContentEditable && normalized(el.innerText || '') === normalized(expected));
  const charKind = char => char === undefined ? 'end' : char === '\n' ? 'newline' : char === '\r' ? 'return' : char === '\t' ? 'tab'
    : char === ' ' ? 'space' : char === '\u00a0' ? 'nbsp' : /[\u200b\u200c\u200d\ufeff]/.test(char) ? 'invisible' : 'text';
  function diagnose(el, expected, outcome) {
    const actual = el ? normalized(text(el)) : '', wanted = normalized(expected);
    let mismatch = 0; while (mismatch < actual.length && mismatch < wanted.length && actual[mismatch] === wanted[mismatch]) mismatch++;
    const count = (value, pattern) => (value.match(pattern) || []).length;
    lastDeliveryDiagnostic = { build: BUILD_VERSION, strategy: writeStrategy, outcome, expectedLength: wanted.length, actualLength: actual.length,
      expectedLines: count(wanted, /\n/g) + 1, actualLines: count(actual, /\n/g) + 1, mismatch,
      expectedKind: charKind(wanted[mismatch]), actualKind: charKind(actual[mismatch]),
      renderedMatch: Boolean(el?.isContentEditable && normalized(el.innerText || '') === wanted),
      nbsp: count(actual, /\u00a0/g), invisible: count(actual, /[\u200b\u200c\u200d\ufeff]/g),
      paragraphs: el?.querySelectorAll('p').length || 0, divs: el?.querySelectorAll('div').length || 0,
      breaks: el?.querySelectorAll('br').length || 0, lists: el?.querySelectorAll('li').length || 0 };
    return lastDeliveryDiagnostic;
  }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitingEditor = (error = 'Menunggu editor siap…', extra = {}) => ({ ok: false, retryable: true, waitKind: 'editor', error, ...extra });
  async function insert(value, { requireEmpty = false, resumeDraft, cancelled = () => false } = {}) {
    const el = editor();
    if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
    if (!el || busy()) return waitingEditor(busy() ? 'Menunggu AI selesai menjawab…' : undefined);
    const before = text(el);
    // A previous attempt owns this exact payload. Observe it again rather than
    // appending a second copy, including when the provider commits after a timeout.
    if (resumeDraft && before.trim()) return verifyDraft(resumeDraft, before, cancelled, true);
    // A reload may lose in-memory draft ownership while the provider retains
    // its own result. A matching receipt only allows rechecking; verification
    // still requires the complete payload before sending.
    if (requireEmpty && before.trim() && (matchesDraft(el, value) || ZT.matchesDelivery(before, value))) return verifyDraft(value, before, cancelled, true);
    if (requireEmpty && before.trim()) return { ok: false, retryable: true, waitKind: 'draft', error: 'Menunggu draft kamu kosong…' };
    const hasDraft = Boolean(before.trim());
    const trailingEmptyBlock = el.isContentEditable && hasDraft && el.lastElementChild
      && /^(P|DIV)$/.test(el.lastElementChild.nodeName) && !el.lastElementChild.textContent && before.endsWith('\n');
    const chunk = !hasDraft || trailingEmptyBlock ? value : `\n${value}`;
    const expected = !hasDraft ? value
      : trailingEmptyBlock ? `${before.endsWith('\n\n') ? before.slice(0, -1) : before}${value}`
      : `${before}\n${value}`;
    el.focus();
    if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
    if (editor() !== el || busy()) return waitingEditor();
    if (text(el) !== before) return { ok: false, retryable: true, waitKind: 'draft', error: 'Menunggu draft kamu kosong…' };
    if (el.tagName === 'TEXTAREA') {
      writeStrategy = 'textarea';
      const setter = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return { ok: false, error: 'Setter editor tidak tersedia.' };
      setter.call(el, expected);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const placeCaret = () => {
        const range = doc.createRange();
        range.selectNodeContents(trailingEmptyBlock ? el.lastElementChild : el);
        range.collapse(false);
        const selection = doc.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      };
      placeCaret();
      let handled = false;
      // Gemini should receive a plain native edit before its clipboard pipeline
      // gets a chance to reinterpret Markdown/rich content. When unfocused or
      // hidden, execCommand often no-ops in Chromium so prefer synthetic paste.
      const preferNative = Boolean(config.nativeInsert && !doc.hidden && (typeof doc.hasFocus !== 'function' || doc.hasFocus()));
      if (preferNative) {
        writeStrategy = 'native';
        try { handled = doc.execCommand('insertText', false, chunk); } catch { /* Untouched editor can use paste fallback. */ }
        handled = handled || !el.isConnected || editor() !== el || text(el) !== before;
      }
      if (!handled && !cancelled() && !busy()) {
        writeStrategy = 'paste';
        try {
          const transfer = new DataTransfer(); transfer.setData('text/plain', chunk);
          const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
          el.dispatchEvent(event);
          await wait(250);
          handled = event.defaultPrevented || matchesDraft(el, expected);
        } catch { /* The native fallback is only safe on the same untouched editor. */ }
      }
      if (!handled && !preferNative && !cancelled() && el.isConnected && editor() === el && text(el) === before && !busy()) {
        placeCaret(); el.focus();
        writeStrategy = 'native-fallback';
        doc.execCommand('insertText', false, chunk);
      }
    }
    return verifyDraft(expected, before, cancelled);
  }
  async function verifyDraft(expected, before, cancelled, resuming = false) {
    // Providers may expose intermediate text or replace the composer. Require a
    // stable complete draft, and allow the full settling window before failing.
    let matchedEditor = null, matchedAt = 0, edited = false;
    const userEdit = event => { if (event.isTrusted && isEditor(event.target)) edited = true; };
    doc.addEventListener('beforeinput', userEdit, true);
    doc.addEventListener('input', userEdit, true);
    try {
      const deadline = Date.now() + (doc.hidden ? 6000 : 3000);
      while (Date.now() < deadline) {
        await wait(doc.hidden ? 250 : 100);
        if (cancelled()) return { ok: false, expectedDraft: expected, error: 'Penyisipan dihentikan karena konteks/kebijakan berubah. Periksa draft.' };
        if (edited) return { ok: false, expectedDraft: expected, error: 'Draft diedit saat hasil dimasukkan. Periksa draft sebelum melanjutkan.' };
        const current = editor();
        if (current && matchesDraft(current, expected)) {
          if (matchedEditor !== current) { matchedEditor = current; matchedAt = Date.now(); }
          else if (Date.now() - matchedAt >= 200) { diagnose(current, expected, 'verified'); return { ok: true, draft: normalized(expected) }; }
        } else { matchedEditor = null; matchedAt = 0; }
      }
      const current = editor();
      if (current && matchesDraft(current, expected)) {
        return waitingEditor('Memastikan hasil masuk…', { expectedDraft: expected });
      }
      if (!current || (text(current) === before && !resuming) || !text(current).trim()) {
        return waitingEditor('Menunggu editor menerima hasil…', { expectedDraft: expected });
      }
      const diagnostic = diagnose(current, expected, 'mismatch');
      return { ok: false, expectedDraft: expected, diagnostic,
        error: `Editor belum mengonfirmasi teks lengkap. ZT-DRAFT ${diagnostic.strategy} ${diagnostic.expectedLength}/${diagnostic.actualLength} @${diagnostic.mismatch} ${diagnostic.expectedKind}>${diagnostic.actualKind}.` };
    } finally {
      doc.removeEventListener('beforeinput', userEdit, true);
      doc.removeEventListener('input', userEdit, true);
    }
  }
  async function send(expected, cancelled = () => false) {
    for (let i = 0; i < 20; i++) {
      if (cancelled()) return { ok: false, error: 'Auto-Send dibatalkan.' };
      if (busy()) return waitingEditor('Menunggu AI selesai menjawab…');
      const el = editor(), button = sendButton();
      if (!el) return waitingEditor();
      if (!matchesDraft(el, expected)) {
        // Before dispatch, an empty replacement editor is safe to refill with the stored result.
        if (!text(el).trim()) return waitingEditor('Editor dimuat ulang; menyiapkan hasil kembali…', { needsInsert: true });
        return { ok: false, error: 'Draft berubah; Auto-Send dihentikan.' };
      }
      if (button && enabled(button)) {
        const receiptSnapshot = captureDelivery(expected);
        button.click();
        // Only a newly observed matching user message confirms acceptance. Empty or
        // replaced composers and unrelated generation indicators are not receipts.
        const sendDeadline = Date.now() + (doc.hidden ? 10000 : 6000);
        while (Date.now() < sendDeadline) {
          await wait(doc.hidden ? 400 : 200);
          if (cancelled()) return { ok: false, dispatched: true, receiptSnapshot, error: 'Konteks berubah setelah klik Kirim. Periksa percakapan.' };
          if (findDelivery(expected, receiptSnapshot)) return { ok: true, dispatched: true, receiptSnapshot };
        }
        return { ok: false, dispatched: true, receiptSnapshot, error: 'Menunggu konfirmasi pesan terkirim. Bridge memeriksa ulang otomatis tanpa mengirim ulang.' };
      }
      await wait(150);
    }
    return { ok: false, retryable: true, waitKind: 'send', error: 'Menunggu tombol Kirim siap…' };
  }
  const nonContent = 'button, script, style, [aria-hidden="true"]:not(.query-text-line), .cdk-visually-hidden, .sr-only, .visually-hidden, [class*="screen-reader"]';
  const userTextCache = new WeakMap(), bareTokens = new WeakMap();
  const userText = node => {
    if (!node) return '';
    if ('value' in node) return String(node.value || '').trim();
    const contentNode = node.querySelector('.query-text') || node;
    const cacheable = !node.isContentEditable;
    const raw = cacheable ? (contentNode.textContent || '') : '';
    const cached = cacheable ? userTextCache.get(node) : null;
    if (cached && cached.contentNode === contentNode && cached.raw === raw) return cached.value;
    let value;
    if (!contentNode.querySelector(nonContent)) value = text(contentNode).trim();
    else {
      const content = contentNode.cloneNode(true);
      content.querySelectorAll(nonContent).forEach(el => el.remove());
      value = text(content).trim();
    }
    if (cacheable) userTextCache.set(node, { contentNode, raw, value });
    return value;
  };
  const lastHumanUser = () => {
    const users = userNodes({ limit: 24 });
    for (let i = users.length - 1; i >= 0; i--) {
      if (!ZT.deliveryReceipt(userText(users[i]))) return users[i];
    }
    return null;
  };
  const isResponseActive = (response, anchorUser, responses) => {
    if (!response?.isConnected) return false;
    return anchorUser ? Boolean(anchorUser.compareDocumentPosition(response) & 4) : response === responses.at(-1);
  };
  // A unique matching receipt appearing after dispatch is authoritative even if
  // the provider reuses a user node or detaches the preceding assistant response.
  // An already-present match cannot confirm a fresh send after a history rerender.
  const captureDelivery = expected => {
    const users = userNodes({ limit: 16 });
    for (let i = users.length - 1; i >= 0; i--) {
      if (ZT.matchesDelivery(userText(users[i]), expected)) return { alreadyPresent: true };
    }
    return { alreadyPresent: false };
  };
  const findDelivery = (expected, snapshot) => {
    if (!snapshot || snapshot.alreadyPresent) return null;
    const users = userNodes({ limit: 16 });
    for (let i = users.length - 1; i >= 0; i--) {
      if (ZT.matchesDelivery(userText(users[i]), expected)) return users[i];
    }
    return null;
  };
  const acceptsTextFile = input => {
    const accept = String(input?.getAttribute('accept') || '').trim().toLowerCase();
    if (!accept) return true;
    return accept.split(',').map(part => part.trim()).some(token => token === '*/*' || token === 'text/*' || token === 'text/plain' || token === '.txt');
  };
  const findFileInput = el => {
    const selectors = config.fileInputs?.length ? config.fileInputs : ['input[type="file"]'];
    for (let node = el, depth = 0; node && node !== doc.body && node !== doc.documentElement && depth < 10; node = node.parentElement, depth++) {
      for (const selector of selectors) {
        const match = [...node.querySelectorAll(selector)].find(input => input.tagName === 'INPUT' && input.type === 'file' && !input.disabled && acceptsTextFile(input));
        if (match) return match;
      }
    }
    const pageInputs = [...new Set(selectors.flatMap(s => [...doc.querySelectorAll(s)]))]
      .filter(input => input.tagName === 'INPUT' && input.type === 'file' && !input.disabled && acceptsTextFile(input));
    return pageInputs.length === 1 ? pageInputs[0] : null;
  };
  async function attachFile(name, content, { type = 'text/plain', cancelled = () => false } = {}) {
    const el = editor();
    if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
    if (!el || busy()) return waitingEditor(busy() ? 'Menunggu AI selesai menjawab…' : undefined);
    if (typeof DataTransfer !== 'function' || typeof File !== 'function') {
      return { ok: false, retryable: false, unsupportedAttachment: true, fileName: name, error: 'Browser tidak mendukung lampiran file otomatis.' };
    }
    const cleanName = String(name || 'result.txt').replace(/[^\w.-]/g, '_');
    const file = new File([String(content || '')], cleanName, { type });
    const buildTransfer = () => { const dt = new DataTransfer(); dt.items.add(file); return dt; };
    let input = findFileInput(el);
    if (!input && config.uploadTriggers?.length) {
      for (const selector of config.uploadTriggers) {
        const trigger = [...doc.querySelectorAll(selector)].find(btn => visible(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
        if (!trigger) continue;
        trigger.click();
        await wait(150);
        if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
        input = findFileInput(el);
        if (input) break;
      }
    }
    if (input) {
      try {
        const dt = buildTransfer();
        input.files = dt.files;
        if (input.files?.length) {
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          await wait(180);
          if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
          return { ok: true, method: 'file-input', fileName: cleanName };
        }
      } catch { /* Fall back to drop/paste when synthetic file-input assignment is rejected. */ }
    }
    const dropCandidates = [...new Set([
      ...(config.dropTargets || []).flatMap(selector => [...doc.querySelectorAll(selector)]).filter(target => visible(target) && (target === el || target.contains(el) || el.contains(target))),
      el,
    ])];
    for (const target of dropCandidates) {
      if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
      try {
        const dt = buildTransfer();
        const DragCtor = typeof DragEvent === 'function' ? DragEvent : Event;
        target.dispatchEvent(new DragCtor('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const overEvent = new DragCtor('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
        if (!('dataTransfer' in overEvent)) Object.defineProperty(overEvent, 'dataTransfer', { value: dt });
        target.dispatchEvent(overEvent);
        const dropEvent = new DragCtor('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
        if (!('dataTransfer' in dropEvent)) Object.defineProperty(dropEvent, 'dataTransfer', { value: dt });
        target.dispatchEvent(dropEvent);
        if (overEvent.defaultPrevented && dropEvent.defaultPrevented) {
          await wait(180);
          if (cancelled()) return { ok: false, error: 'Konteks atau kebijakan berubah.' };
          return { ok: true, method: 'drop', fileName: cleanName };
        }
      } catch { /* Try next drop target. */ }
    }
    return { ok: false, retryable: false, unsupportedAttachment: true, fileName: cleanName,
      error: 'Upload lampiran otomatis tidak tersedia di halaman ini. Klik Lampirkan file atau Unduh .txt.' };
  }
  const isSupersededTurn = source => {
    if (!source?.isConnected) return true;
    const responses = responseNodes({ limit: 20 });
    if (!isResponseActive(source, lastHumanUser(), responses)) return true;
    const sentAfter = userNodes({ limit: 20 }).find(u => Boolean(source.compareDocumentPosition(u) & 4));
    if (!sentAfter) return false;
    return responses.some(r => r !== source && Boolean(sentAfter.compareDocumentPosition(r) & 4));
  };
  const optimizeHistory = (keepRecent = 12) => {
    if (!config.turns) return 0;
    const all = doc.querySelectorAll(config.turns);
    const cutoff = all.length - keepRecent;
    let hiddenCount = 0;
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (i < cutoff) {
        if (el.dataset.ztCv !== '1') {
          el.style.contentVisibility = 'auto';
          el.style.containIntrinsicSize = 'auto 320px';
          el.dataset.ztCv = '1';
        }
        hiddenCount++;
      } else if (el.dataset.ztCv === '1') {
        el.style.contentVisibility = '';
        el.style.containIntrinsicSize = '';
        delete el.dataset.ztCv;
      }
    }
    return hiddenCount;
  };
  const turnCount = () => config.turns ? doc.querySelectorAll(config.turns).length : 0;
  return {
    id: config.id, name: config.name,
    capabilities: { scan: true, insert: true, attach: true, autoSend: true, handoff: true },
    conversationPath: () => loc.pathname,
    summary: node => {
      const copy = node.cloneNode(true);
      copy.querySelectorAll(`pre, code, ${nonContent}`).forEach(el => el.remove());
      return text(copy).trim().slice(0, 1800);
    },
    editor, isEditor, isGenerating: busy, responseNodes, userNodes,
    // Tool results are continuations of the same task, not a new user request.
    requestIsActive: response => isResponseActive(response, lastHumanUser(), responseNodes({ limit: 20 })),
    isSupersededTurn, optimizeHistory, turnCount,
    userText, captureDelivery, findDelivery,
    afterNewUser: (response, oldUsers) => {
      const latest = userNodes({ limit: 12 }).at(-1);
      return Boolean(latest && (oldUsers instanceof Map ? oldUsers.get(latest) !== userText(latest) : !oldUsers.has(latest)) && (latest.compareDocumentPosition(response) & 4));
    },
    isSendTarget: (target) => { const btn = sendButton(); return Boolean(btn && (target === btn || btn.contains(target))); },
    blocks: ({ activeOnly = false } = {}) => {
      const responses = responseNodes({ limit: activeOnly ? 20 : 0 });
      const target = activeOnly ? (() => { const anchor = lastHumanUser(); return responses.filter(r => isResponseActive(r, anchor, responses)); })() : responses;
      const out = [];
      for (let index = 0; index < target.length; index++) {
        const response = target[index], latest = index === target.length - 1;
        const codeBlocks = [...response.querySelectorAll('pre code, code, pre:not(:has(code))')]
          .filter(block => !block.parentElement?.closest('code'))
          .map(block => ({ block, response, latest, text: block.textContent?.trim() || '' }));
        out.push(...codeBlocks);
        if (typeof ZT.extractBareCalls === 'function' && (response.textContent || '').includes('"__agent_bridge__')) {
          const copy = response.cloneNode(true);
          copy.querySelectorAll(`pre, code, ${nonContent}`).forEach(el => el.remove());
          const bareList = ZT.extractBareCalls(text(copy));
          if (bareList.length) {
            let tokens = bareTokens.get(response);
            if (!tokens) { tokens = new Map(); bareTokens.set(response, tokens); }
            bareList.forEach((bareText, i) => {
              let token = tokens.get(i);
              if (!token) { token = { bare: true, index: i }; tokens.set(i, token); }
              out.push({ block: token, response, latest, text: bareText });
            });
          }
        }
      }
      return out;
    },
    turns: ({ limit = 24 } = {}) => {
      const all = [...doc.querySelectorAll(config.turns)], out = [];
      for (let i = all.length - 1; i >= 0 && out.length < limit; i--) {
        const el = all[i];
        if (!visible(el)) continue;
        out.push({ role: el.matches(config.users) ? 'USER' : 'ASSISTANT', text: (el.innerText || el.textContent || '').trim() });
      }
      return out.reverse();
    },
    diagnostics: () => {
      const ed = editor(), sendBtn = sendButton(), responses = responseNodes(), users = userNodes();
      const hasEditorNode = config.editors.some(s => Boolean(doc.querySelector(s)));
      const selectorIssues = [];
      if (!hasEditorNode) selectorIssues.push('editor');
      if (users.length && !responses.length && !busy()) selectorIssues.push('responses');
      const hasStop = Boolean(stopButton()), hasStreaming = streamingActive();
      return {
        provider: config.name, build: BUILD_VERSION, editor: Boolean(ed), send: Boolean(sendBtn),
        delivery: lastDeliveryDiagnostic, responses: responses.length, users: users.length,
        generating: hasStop || hasStreaming, generatingBy: hasStop ? 'stop' : hasStreaming ? 'streaming' : 'none',
        draft: Boolean(ed && text(ed).trim()), selectorIssues,
        capabilities: { scan: true, insert: Boolean(ed), attach: Boolean(ed), autoSend: Boolean(ed && sendBtn), handoff: true },
      };
    },
    insert, attachFile, send,
  };
};
