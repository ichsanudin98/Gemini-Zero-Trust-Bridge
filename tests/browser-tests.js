(async () => {
  const results = [], output = document.getElementById('results');
  let passed = 0, failed = 0;
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function check(name, fn) {
    try { await fn(); results.push(`PASS ${name}`); passed++; }
    catch (err) { results.push(`FAIL ${name}: ${err.message}`); failed++; }
    output.textContent = `${passed} passed, ${failed} failed\n${results.join('\n')}`;
  }
  for (const provider of ['gemini', 'chatgpt', 'claude']) {
    const frame = document.createElement('iframe'); frame.title = `${provider} fixture`;
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    frame.src = `fixtures/${provider}.html`; document.getElementById('frames').append(frame); await loaded;
    const w = frame.contentWindow, doc = frame.contentDocument, adapter = w.ZT.adapters[provider]();
    await check(`${provider}: assistant-only scan excludes user JSON and nested duplicates`, () => {
      assert(adapter.responseNodes().length === 1, 'response selection');
      assert(adapter.blocks().length === 1, 'must scan one assistant block');
      assert(w.ZT.parseCall(adapter.blocks()[0].text).id === 'fixture_read', 'wrong source role');
    });
    await check(`${provider}: generating state prevents settled response detection`, () => {
      const stop = doc.createElement('button'); stop.setAttribute('aria-label', 'Stop generating'); stop.textContent = 'Stop'; doc.body.append(stop);
      assert(adapter.isGenerating(), 'stop control should signal busy'); stop.remove(); assert(!adapter.isGenerating(), 'should return idle');
    });
    await check(`${provider}: editor insertion preserves full multi-line text`, async () => {
      const text = 'fixture line one\nfixture line two';
      assert((await adapter.insert(text, { requireEmpty: true })).ok, 'insert failed');
      assert(!(await adapter.insert('must not overwrite', { requireEmpty: true })).ok, 'must preserve existing draft');
    });
    await check(`${provider}: changed draft blocks send; accepted send clicks exactly once`, async () => {
      const before = w.fixture.sends;
      assert(!(await adapter.send('wrong draft')).ok, 'changed draft should block');
      assert(w.fixture.sends === before, 'wrong draft clicked');
      assert((await adapter.send('fixture line one\nfixture line two')).ok, 'send acceptance not detected');
      assert(w.fixture.sends === before + 1, 'must click once');
    });
    await check(`${provider}: cancelled auto-send dispatches no click`, async () => {
      await adapter.insert('cancel test', { requireEmpty: true }); const before = w.fixture.sends;
      assert(!(await adapter.send('cancel test', () => true)).ok, 'cancel ignored'); assert(w.fixture.sends === before, 'clicked on cancellation');
      const editor = adapter.editor(); if (editor.tagName === 'TEXTAREA') editor.value = ''; else editor.textContent = '';
    });
    await check(`${provider}: bridge mounts closed UI and never auto-runs history`, async () => {
      await new Promise(resolve => setTimeout(resolve, 1800));
      assert(w.fixture.executions === 0, 'history executed without approval');
      const host = [...doc.documentElement.children].find(el => el.style.position === 'fixed');
      assert(host && host.shadowRoot === null, 'closed Shadow DOM missing');
      assert(w.fixture.view.queue.items.size === 1, 'settled assistant call must be queued');
    });
    await check(`${provider}: synthetic approval click is refused`, async () => {
      const before = w.fixture.executions;
      [...w.fixture.shadow.querySelectorAll('button')].find(b => b.textContent === 'Approve & Run').click();
      await new Promise(resolve => setTimeout(resolve, 20)); assert(w.fixture.executions === before, 'synthetic click executed');
    });
    await check(`${provider}: controller executes, inserts full result and retains log`, async () => {
      const item = w.fixture.view.queue.items.get('fixture_read');
      await w.fixture.actions.run(item); assert(item.state === 'READY', 'result not ready');
      await w.fixture.actions.insert(item); assert(!w.fixture.view.queue.items.has('fixture_read'), 'queue not completed');
      assert(w.fixture.view.logs[0].status === 'INSERTED', 'missing insert log');
      assert((adapter.editor().value || adapter.editor().textContent).includes('fixture output'), 'missing result draft');
      const editor = adapter.editor(); if (editor.tagName === 'TEXTAREA') editor.value = ''; else editor.textContent = '';
    });
    await check(`${provider}: edit preview is required before apply`, async () => {
      w.fixture.addAssistant({ id: 'fixture_patch', tool: 'patch_file', args: { filePath: 'demo.js', oldText: 'old', newText: 'new', expectedHash: 'test-hash' } });
      await new Promise(resolve => setTimeout(resolve, 2000));
      const item = w.fixture.view.queue.items.get('fixture_patch'); assert(item, 'edit not scanned');
      const before = w.fixture.executions; await w.fixture.actions.run(item); assert(w.fixture.executions === before, 'applied without preview');
      await w.fixture.actions.prepare(item); assert(item.preview.diff.includes('+new'), 'missing diff');
      await w.fixture.actions.run(item); assert(item.state === 'READY', 'edit not applied'); w.fixture.actions.skip(item);
    });
    await check(`${provider}: automatic loop runs only new assistant call and sends once`, async () => {
      w.fixture.setPolicy({ autoRead: true, autoInsert: true, autoSend: true, maxSteps: 3 });
      await new Promise(resolve => setTimeout(resolve, 50));
      await w.fixture.actions.pause(); await w.fixture.actions.pause();
      const before = w.fixture.sends;
      w.fixture.addUser('start a new turn');
      w.fixture.addAssistant({ id: 'fixture_auto', tool: 'list_files', args: {} });
      await new Promise(resolve => setTimeout(resolve, 2800));
      assert(w.fixture.sends === before + 1, 'auto send must be accepted once');
      assert(w.fixture.view.logs[0].status === 'SENT', 'missing automatic send log');
    });
    await check(`${provider}: delayed assistant history before the newest user turn stays manual`, async () => {
      const before = w.fixture.executions;
      w.fixture.addAssistant({ id: 'fixture_delayed', tool: 'list_files', args: {} });
      w.fixture.addUser('a newer user turn');
      await new Promise(resolve => setTimeout(resolve, 2200));
      assert(w.fixture.executions === before, 'old assistant history executed');
      const item = w.fixture.view.queue.items.get('fixture_delayed'); assert(item && !item.allowAuto, 'old response should be manual'); w.fixture.actions.skip(item);
    });
    await check(`${provider}: existing draft pauses automatic insertion`, async () => {
      const editor = adapter.editor(); if (editor.tagName === 'TEXTAREA') editor.value = 'user draft'; else editor.textContent = 'user draft';
      const before = w.fixture.sends;
      w.fixture.addAssistant({ id: 'fixture_draft', tool: 'list_files', args: {} });
      await new Promise(resolve => setTimeout(resolve, 2500));
      assert(w.fixture.sends === before, 'submitted existing draft'); assert(w.fixture.view.auto.paused, 'must pause on draft');
      assert((editor.value || editor.textContent) === 'user draft', 'draft changed');
    });
    await check(`${provider}: navigation cancels pending cards without readmitting old DOM`, async () => {
      w.history.pushState({}, '', `/tests/fixtures/${provider}-next`);
      await new Promise(resolve => setTimeout(resolve, 2200));
      assert(!w.fixture.view.queue.items.has('fixture_draft'), 'old pending call readmitted');
    });
  }
  document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} browser checks`;
  output.className = failed ? 'fail' : 'pass';
  document.body.dataset.result = failed ? 'fail' : 'pass';
})();
