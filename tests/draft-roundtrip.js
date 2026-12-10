(async () => {
  const rows = [], output = document.getElementById('results'); let passed = 0, failed = 0;
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function check(name, fn) { try { await fn(); passed++; rows.push(`PASS ${name}`); } catch (error) { failed++; rows.push(`FAIL ${name}: ${error.message}`); } output.textContent = `${passed} passed, ${failed} failed\n${rows.join('\n')}`; }
  const samples = [
    '[TOOL_RESULT id="native-agents" status="OK"]\n# AGENTS.md\n\n## Project rules\n\n- **Commit manual:** Staging and commit belong to the owner.\n- **Secrets:** Do not store API keys.\n\n    const message = "spaces  stay";\n\nLast line.',
    '[TOOL_RESULT id="blank-lines" status="OK"]\n\n\nfirst\n\n\n\nlast',
    '[TOOL_RESULT id="native-code" status="OK"]\n```ts\n\tconst x = " a  b ";\n\n    return x;\n```',
  ];
  for (const provider of ['gemini', 'claude']) {
    const frame = document.createElement('iframe'); frame.title = provider + ' native draft'; frame.width = 900; frame.height = 650;
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true })); frame.src = `fixtures/${provider}.html`; document.getElementById('frames').append(frame); await loaded;
    const w = frame.contentWindow, doc = frame.contentDocument, adapter = w.ZT.adapters[provider]();
    for (const [index, sample] of samples.entries()) {
      await check(`${provider}: native browser multiline sample ${index + 1} reads back exactly`, () => {
        const editor = adapter.editor(); editor.textContent = ''; editor.focus();
        const selection = doc.getSelection(), range = doc.createRange(); range.selectNodeContents(editor); range.collapse(false); selection.removeAllRanges(); selection.addRange(range);
        assert(doc.execCommand('insertText', false, sample), 'browser insertText unavailable');
        const actual = adapter.userText(editor);
        assert(actual === sample, JSON.stringify({ expected: sample, actual, html: editor.innerHTML }));
      });
      await check(`${provider}: an already complete native draft is adopted without inserting again`, async () => {
        const editor = adapter.editor(); let inputs = 0; const count = () => inputs++;
        editor.addEventListener('input', count);
        try {
          const result = await adapter.insert(sample, { requireEmpty: true });
          assert(result.ok && result.draft === sample && inputs === 0 && adapter.userText(editor) === sample, 'existing complete result was duplicated or blocked');
        } finally { editor.removeEventListener('input', count); }
      });
      await check(`${provider}: native insertion verifies and sends sample ${index + 1} once`, async () => {
        const editor = adapter.editor(); editor.textContent = ''; const sends = w.fixture.sends;
        // Let the real adapter choose its native fallback: no mock paste handler,
        // no synthetic editor replacement and no override of execCommand.
        const ignorePaste = event => event.stopPropagation(); editor.addEventListener('paste', ignorePaste);
        try {
          const result = await adapter.insert(sample, { requireEmpty: true });
          assert(result.ok && result.draft === sample, `native draft verification failed: ${result.error}`);
          assert(adapter.userText(editor) === sample, 'native insertion changed the payload');
          assert((await adapter.send(result.draft)).ok && w.fixture.sends === sends + 1, 'native fallback did not send exactly once');
          assert(adapter.userText(adapter.userNodes().at(-1)) === sample, 'sent message lost text');
        } finally { editor.removeEventListener('paste', ignorePaste); }
      });
    }
    await check(`${provider}: mixed inline and block markup keeps actual boundaries and empty lines`, () => {
      const editor = adapter.editor(); editor.textContent = ''; editor.append(doc.createTextNode('header'));
      const first = doc.createElement('div'); first.textContent = 'body';
      const blank = doc.createElement('p'); blank.append(doc.createElement('br'));
      const last = doc.createElement('p'); last.textContent = 'tail'; editor.append(first, blank, last);
      assert(adapter.userText(editor) === 'header\nbody\n\ntail', 'mixed paragraph boundaries lost'); editor.textContent = '';
    });
    if (provider === 'gemini') await check('gemini: native text insertion bypasses a clipboard formatter that changes list content', async () => {
      const editor = adapter.editor(); editor.textContent = ''; let pastes = 0;
      const format = event => { pastes++; event.preventDefault(); event.stopImmediatePropagation(); editor.textContent = 'converted list content'; };
      editor.addEventListener('paste', format, true);
      try {
        const result = await adapter.insert(samples[0], { requireEmpty: true });
        assert(result.ok && pastes === 0 && adapter.userText(editor) === samples[0], 'clipboard formatter changed the plain result');
        assert(adapter.diagnostics().delivery.strategy === 'native', 'native path was not used');
      } finally { editor.removeEventListener('paste', format, true); editor.textContent = ''; }
    });
    if (provider === 'gemini') await check('gemini: native input can settle in stages and still inserts and sends once', async () => {
      const editor = adapter.editor(); editor.textContent = ''; let inserts = 0, pastes = 0, staged = false;
      const sample = '[TOOL_RESULT id="native-staged" status="OK"]\nfull result';
      const exec = doc.execCommand;
      doc.execCommand = (...args) => { inserts++; return exec.apply(doc, args); };
      const stage = () => {
        if (staged) return;
        staged = true;
        queueMicrotask(() => {
          const value = adapter.userText(editor);
          editor.textContent = value.slice(0, 12);
          setTimeout(() => { editor.textContent = value; }, 900);
        });
      };
      const pasted = () => pastes++;
      editor.addEventListener('input', stage, true); editor.addEventListener('paste', pasted, true);
      try {
        const result = await adapter.insert(sample, { requireEmpty: true });
        assert(result.ok && inserts === 1 && pastes === 0 && adapter.userText(editor) === sample, `staged native edit failed: inserts=${inserts}, pastes=${pastes}, ${result.error}`);
        const before = w.fixture.sends; assert((await adapter.send(result.draft)).ok && w.fixture.sends === before + 1, 'staged native result sent more than once');
      } finally { doc.execCommand = exec; editor.removeEventListener('input', stage, true); editor.removeEventListener('paste', pasted, true); editor.textContent = ''; }
    });
    await check(`${provider}: exact rendered text can verify a different but equivalent block representation`, async () => {
      const editor = adapter.editor(), header = '[TOOL_RESULT id="section-layout" status="OK"]'; editor.textContent = header;
      const body = doc.createElement('section'); body.textContent = 'full body'; editor.append(body);
      const expected = header + '\nfull body'; assert(editor.innerText === expected, 'fixture did not create the intended rendered boundary');
      const result = await adapter.insert(expected, { requireEmpty: true });
      assert(result.ok && adapter.diagnostics().delivery.renderedMatch, 'exact rendered representation was rejected'); editor.textContent = '';
    });
    await check(`${provider}: a real mismatch records only structural diagnostics and never sends`, async () => {
      const editor = adapter.editor(); editor.textContent = ''; const exec = doc.execCommand;
      const partial = event => { event.preventDefault(); event.stopImmediatePropagation(); editor.textContent = 'short'; };
      editor.addEventListener('paste', partial, true); doc.execCommand = () => false;
      try {
        const sends = w.fixture.sends, result = await adapter.insert('PRIVATE_BODY_NEVER_LOG', { requireEmpty: true });
        assert(!result.ok && result.diagnostic?.outcome === 'mismatch' && result.diagnostic.strategy === 'paste', 'missing real mismatch diagnostic');
        assert(w.fixture.sends === sends && !JSON.stringify(result.diagnostic).includes('PRIVATE_BODY_NEVER_LOG'), 'mismatch was sent or payload logged');
      } finally { editor.removeEventListener('paste', partial, true); doc.execCommand = exec; editor.textContent = ''; }
    });
    if (adapter.editor().isContentEditable) {
      await check(`${provider}: inserting into an empty <p><br></p> editor preserves exact match`, async () => {
        const editor = adapter.editor(), payload = '[TOOL_RESULT id="pbr_empty" status="OK"]\nLine 1\nLine 2';
        editor.innerHTML = '<p><br></p>';
        const result = await adapter.insert(payload, { requireEmpty: true });
        assert(result.ok && result.draft, `insert into <p><br></p> failed: ${result.error || ''}`);
        assert(await adapter.send(result.draft), 'send after <p><br></p> insert did not trigger');
        editor.textContent = '';
      });
      await check(`${provider}: appending after a trailing <p><br></p> matches native execCommand output`, async () => {
        const editor = adapter.editor(), appendPayload = '[BRIDGE_ERROR id="b1" type="invalid_request"]\nFix JSON.';
        editor.innerHTML = '<p>});</p><p><br></p>';
        const result = await adapter.insert(appendPayload, { requireEmpty: false });
        assert(result.ok && result.draft, `append after trailing <p><br></p> failed: ${result.error || ''}`);
        assert(result.draft.includes('});') && result.draft.includes(appendPayload), 'appended draft missing original or new content');
        assert(await adapter.send(result.draft), 'send after trailing <p><br></p> append did not trigger');
        editor.textContent = '';
      });
    }
    frame.remove();
  }
  document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} native draft checks`; document.body.dataset.result = failed ? 'fail' : 'pass';
})();
