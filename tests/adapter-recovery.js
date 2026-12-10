(async () => {
  const output = document.getElementById('results'); let passed = 0, failed = 0; const results = [];
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  async function check(name, fn) { try { await fn(); passed++; results.push(`PASS ${name}`); } catch (error) { failed++; results.push(`FAIL ${name}: ${error.message}`); } output.textContent = `${passed} passed, ${failed} failed\n${results.join('\n')}`; }
  for (const provider of ['gemini', 'chatgpt', 'claude']) {
    const frame = document.createElement('iframe'); frame.title = provider; frame.width = 900; frame.height = 650;
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true })); frame.src = `fixtures/${provider}.html`; document.getElementById('frames').append(frame); await loaded;
    const w = frame.contentWindow, doc = frame.contentDocument, adapter = w.ZT.adapters[provider]();
    const setText = value => { const el = adapter.editor(); if (el.tagName === 'TEXTAREA') el.value = value; else el.textContent = value; };
    await check(`${provider}: unchanged editor input is retryable and delayed complete insertion is adopted once`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste';
      const suppress = event => { event.preventDefault(); event.stopImmediatePropagation(); setText(''); };
      editor.addEventListener(eventType, suppress, true); doc.execCommand = () => false;
      const value = '[TOOL_RESULT id="recover" status="OK"]\nexact result';
      let result;
      try { result = await adapter.insert(value, { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, suppress, true); doc.execCommand = exec; }
      assert(!result.ok && result.retryable && result.expectedDraft === value, 'unaccepted input must wait');
      setText(value); const adopted = await adapter.insert(value, { requireEmpty: true, resumeDraft: result.expectedDraft });
      assert(adopted.ok && adopted.draft === value, 'delayed full draft not adopted');
      assert(adapter.userText(adapter.editor()) === value, 'duplicate inserted'); setText('');
    });
    await check(`${provider}: partial insertion is never repaired or retried automatically`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste';
      const partial = event => { event.preventDefault(); event.stopImmediatePropagation(); setText('partial'); };
      editor.addEventListener(eventType, partial, true); doc.execCommand = () => false;
      let result;
      try { result = await adapter.insert('complete result', { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, partial, true); doc.execCommand = exec; }
      assert(!result.ok && !result.retryable, 'partial insertion must require attention'); assert(adapter.userText(editor) === 'partial', 'partial draft changed'); setText('');
    });
    await check(`${provider}: delayed provider input commit succeeds without a second insertion`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste';
      const delay = event => { const value = event.clipboardData?.getData('text/plain') ?? editor.value; event.preventDefault(); event.stopImmediatePropagation(); setText(''); setTimeout(() => setText(value), 500); };
      editor.addEventListener(eventType, delay, true); doc.execCommand = () => false;
      let result;
      try { result = await adapter.insert('late result', { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, delay, true); doc.execCommand = exec; }
      assert(result.ok && result.draft === 'late result', 'async input commit failed'); setText('');
    });
    await check(`${provider}: intermediate partial text settles before verification and sends exactly once`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste';
      const value = '[TOOL_RESULT id="settling" status="OK"]\nline one\n\n  line two'; let inputs = 0;
      const delay = event => { inputs++; event.preventDefault(); event.stopImmediatePropagation(); setText(value.slice(0, 18)); setTimeout(() => setText(value), 900); };
      editor.addEventListener(eventType, delay, true); doc.execCommand = () => { throw new Error('must not insert twice'); };
      let result;
      try { result = await adapter.insert(value, { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, delay, true); doc.execCommand = exec; }
      assert(result.ok && inputs === 1, 'partial intermediate draft paused or duplicated');
      const before = w.fixture.sends; assert((await adapter.send(result.draft)).ok, 'settled draft did not send');
      assert(w.fixture.sends === before + 1, 'sent more than once');
    });
    await check(`${provider}: replacement composer can finish the pending insertion`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste', value = 'replacement complete';
      const replace = event => { event.preventDefault(); event.stopImmediatePropagation(); setText('replacement'); setTimeout(() => { w.fixture.replaceEditor(); setText(value); }, 700); };
      editor.addEventListener(eventType, replace, true); doc.execCommand = () => false;
      let result;
      try { result = await adapter.insert(value, { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, replace, true); doc.execCommand = exec; }
      assert(result.ok && !editor.isConnected && adapter.userText(adapter.editor()) === value, 'replacement did not settle'); setText('');
    });
    await check(`${provider}: timed-out partial draft is rechecked without appending and can recover`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste', value = 'eventually complete'; let inputs = 0;
      const partial = event => { inputs++; event.preventDefault(); event.stopImmediatePropagation(); setText('eventually'); };
      editor.addEventListener(eventType, partial, true); doc.execCommand = () => false;
      let result;
      try { result = await adapter.insert(value, { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, partial, true); doc.execCommand = exec; }
      assert(!result.ok && !result.retryable && result.expectedDraft === value, 'partial result lost ownership');
      const unchanged = await adapter.insert(value, { resumeDraft: result.expectedDraft });
      assert(!unchanged.ok && adapter.userText(editor) === 'eventually' && inputs === 1, 'manual recheck appended text');
      setText(value); const recovered = await adapter.insert(value, { requireEmpty: true, resumeDraft: result.expectedDraft });
      assert(recovered.ok && adapter.userText(editor) === value, 'late complete draft not adopted'); setText('');
    });
    await check(`${provider}: a transient exact match is not sent after the draft changes`, async () => {
      setText(''); const editor = adapter.editor(), exec = doc.execCommand;
      const eventType = editor.tagName === 'TEXTAREA' ? 'input' : 'paste';
      const change = event => { event.preventDefault(); event.stopImmediatePropagation(); setText('exact'); setTimeout(() => setText('user changed draft'), editor.tagName === 'TEXTAREA' ? 300 : 500); };
      editor.addEventListener(eventType, change, true); doc.execCommand = () => false;
      let result;
      try { result = await adapter.insert('exact', { requireEmpty: true }); }
      finally { editor.removeEventListener(eventType, change, true); doc.execCommand = exec; }
      assert(!result.ok && !result.retryable && adapter.userText(editor) === 'user changed draft', 'transient exact match accepted'); setText('');
    });
    await check(`${provider}: CRLF and paragraph serialization preserve blank lines and indentation`, async () => {
      setText(''); const value = 'first\r\n\r\n  indented\r\nlast';
      const result = await adapter.insert(value, { requireEmpty: true });
      assert(result.ok && result.draft === 'first\n\n  indented\nlast', 'newline representation mismatch');
      assert(adapter.userText(adapter.editor()).replace(/\r\n?/g, '\n') === result.draft, 'payload lost whitespace'); setText('');
    });
    await check(`${provider}: replacing editor after dispatch is not mistaken for successful send`, async () => {
      setText(''); const value = '[TOOL_RESULT id="uncertain" status="OK"]\nresult'; await adapter.insert(value, { requireEmpty: true });
      const button = doc.querySelector('[aria-label="Send message"]'), before = w.fixture.sends;
      w.fixture.setAcceptSend(false);
      const clear = () => { w.fixture.replaceEditor(); }; button.addEventListener('click', clear, { once: true });
      const result = await adapter.send(value);
      assert(!result.ok && result.dispatched && w.fixture.sends === before + 1, 'empty replacement caused false acceptance');
      w.fixture.setAcceptSend(true);
    });
    await check(`${provider}: a disabled editor and a changed user draft are preserved`, async () => {
      const editor = adapter.editor(); editor.setAttribute('aria-disabled', 'true');
      const blocked = await adapter.insert('result', { requireEmpty: true }); assert(blocked.retryable, 'disabled editor used'); editor.removeAttribute('aria-disabled');
      setText('user draft'); const mismatch = await adapter.send('result');
      assert(!mismatch.ok && !mismatch.retryable && adapter.userText(editor) === 'user draft', 'user draft was not protected'); setText('');
    });
    await check(`${provider}: rendered copy labels do not hide a matching protocol receipt`, async () => {
      const value = '[TOOL_RESULT id="decorated-receipt" status="OK"]\nresult'; setText(''); await adapter.insert(value, { requireEmpty: true });
      const button = doc.querySelector('[aria-label="Send message"]');
      const decorate = () => { const label = doc.createElement('button'); label.textContent = 'Copy'; adapter.userNodes().at(-1).append(label); };
      button.addEventListener('click', decorate, { once: true });
      const before = w.fixture.sends, result = await adapter.send(value);
      assert(result.ok && w.fixture.sends === before + 1, 'rendered action label blocked receipt');
    });
    await check(`${provider}: visually-hidden screen-reader label inside user query does not break receipt`, async () => {
      const value = '[TOOL_RESULT id="sr-receipt" status="OK"]\n(tanpa output)'; setText('');
      await adapter.insert(value, { requireEmpty: true });
      const button = doc.querySelector('[aria-label="Send message"]');
      button.addEventListener('click', () => {
        const node = adapter.userNodes().at(-1); node.replaceChildren();
        const qt = doc.createElement('div'); qt.className = 'query-text';
        const sr = doc.createElement('h5'); sr.className = 'cdk-visually-hidden screen-reader-user-query-label';
        sr.textContent = 'You said [TOOL_RESULT id="sr-receipt" status="OK"]\n(tanpa output)';
        const p0 = doc.createElement('p'); p0.className = 'query-text-line'; p0.setAttribute('aria-hidden', 'true'); p0.append(doc.createElement('br'));
        const p1 = doc.createElement('p'); p1.className = 'query-text-line'; p1.setAttribute('aria-hidden', 'true'); p1.textContent = '[TOOL_RESULT id="sr-receipt" status="OK"]';
        const p2 = doc.createElement('p'); p2.className = 'query-text-line'; p2.setAttribute('aria-hidden', 'true'); p2.textContent = '(tanpa output)';
        qt.append(sr, p0, p1, p2); node.append(qt);
      }, { once: true });
      const before = w.fixture.sends, result = await adapter.send(value);
      assert(result.ok && w.fixture.sends === before + 1, 'screen-reader label or aria-hidden query-text-line blocked receipt');
    });
    await check(`${provider}: flattened result and repair-feedback headers confirm a single send`, async () => {
      for (const header of ['[TOOL_RESULT id="flat-result" status="OK"]', '[BRIDGE_ERROR id="flat-error" type="invalid_request"]']) {
        setText(''); const value = header + '\nbody'; await adapter.insert(value, { requireEmpty: true });
        const button = doc.querySelector('[aria-label="Send message"]');
        button.addEventListener('click', () => { const node = adapter.userNodes().at(-1); node.replaceChildren(); const content = doc.createElement('div'); content.className = 'query-text'; const h = doc.createElement('span'); h.textContent = header; const body = doc.createElement('span'); body.textContent = 'body'; content.append(h, body); node.append(content); }, { once: true });
        const before = w.fixture.sends, result = await adapter.send(value);
        assert(result.ok && w.fixture.sends === before + 1, 'flattened header did not confirm');
      }
    });
    await check(`${provider}: reused user-message node can confirm new receipt text`, async () => {
      setText(''); const value = '[TOOL_RESULT id="reused-user" status="OK"]\nbody'; await adapter.insert(value, { requireEmpty: true });
      w.fixture.setAcceptSend(false); const node = adapter.userNodes().at(-1), before = w.fixture.sends;
      doc.querySelector('[aria-label="Send message"]').addEventListener('click', () => { node.textContent = value; setText(''); }, { once: true });
      try { assert((await adapter.send(value)).ok && w.fixture.sends === before + 1, 'reused message node was ignored'); }
      finally { w.fixture.setAcceptSend(true); }
    });
    await check(`${provider}: rerendering an already present matching receipt does not confirm a new send`, async () => {
      setText(''); const value = '[TOOL_RESULT id="old-receipt" status="OK"]\nbody';
      const node = w.fixture.addUser(value); await adapter.insert(value, { requireEmpty: true }); w.fixture.setAcceptSend(false);
      doc.querySelector('[aria-label="Send message"]').addEventListener('click', () => node.replaceWith(node.cloneNode(true)), { once: true });
      try { const result = await adapter.send(value); assert(!result.ok && result.dispatched, 'old message rerender confirmed a fresh send'); }
      finally { w.fixture.setAcceptSend(true); setText(''); }
    });
    await check(`${provider}: a composer replaced on focus waits instead of writing into a detached editor`, async () => {
      setText(''); const old = adapter.editor(); doc.querySelector('[aria-label="Send message"]').focus();
      old.addEventListener('focus', () => w.fixture.replaceEditor(), { once: true });
      const result = await adapter.insert('focus recovery', { requireEmpty: true });
      assert(!result.ok && result.retryable && !old.isConnected, 'focus remount was not retryable');
      const recovered = await adapter.insert('focus recovery', { requireEmpty: true }); assert(recovered.ok, 'new composer did not accept result'); setText('');
    });
    frame.remove(); await wait(10);
  }
  document.body.dataset.result = failed ? 'fail' : 'pass'; document.title = `${failed ? 'FAIL' : 'PASS'}: adapter recovery`;
})();
