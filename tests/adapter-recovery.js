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
