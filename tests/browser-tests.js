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
      const text = 'fixture line one\n\n  fixture line two';
      assert((await adapter.insert(text, { requireEmpty: true })).ok, 'insert failed');
      assert(!(await adapter.insert('must not overwrite', { requireEmpty: true })).ok, 'must preserve existing draft');
    });
    await check(`${provider}: changed draft blocks send; accepted send clicks exactly once`, async () => {
      const before = w.fixture.sends;
      assert(!(await adapter.send('wrong draft')).ok, 'changed draft should block');
      assert(w.fixture.sends === before, 'wrong draft clicked');
      assert((await adapter.send('fixture line one\n\n  fixture line two')).ok, 'send acceptance not detected');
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
      await w.fixture.actions.insert(item); assert(item.state === 'IN_DRAFT', 'draft must remain tracked until sent');
      assert((adapter.editor().value || adapter.editor().textContent).includes('fixture output'), 'missing result draft');
      const before = w.fixture.executions;
      await adapter.send(item.draft); await new Promise(resolve => setTimeout(resolve, 700));
      assert(!w.fixture.view.queue.items.has('fixture_read'), 'manual send receipt did not complete queue');
      assert(w.fixture.view.logs[0].status === 'SENT', 'manual send not logged');
      assert(w.fixture.executions === before, 'delivery executed tool again');
    });
    await check(`${provider}: two results in one manual message both finish without replay`, async () => {
      const before = w.fixture.executions;
      w.fixture.addAssistant({ id: 'fixture_multi_a', tool: 'list_files', args: {} });
      w.fixture.addAssistant({ id: 'fixture_multi_b', tool: 'read_file', args: { filePath: 'demo.js' } });
      await new Promise(resolve => setTimeout(resolve, 2000));
      const a = w.fixture.view.queue.items.get('fixture_multi_a'), b = w.fixture.view.queue.items.get('fixture_multi_b');
      await w.fixture.actions.run(a); await w.fixture.actions.insert(a);
      await w.fixture.actions.run(b); await w.fixture.actions.insert(b);
      await adapter.send(b.draft); await new Promise(resolve => setTimeout(resolve, 700));
      assert(!w.fixture.view.queue.items.has(a.call.id) && !w.fixture.view.queue.items.has(b.call.id), 'combined receipt incomplete');
      assert(w.fixture.executions === before + 2, 'combined receipt repeated tool');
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
    await check(`${provider}: resume delivers ready result without executing again`, async () => {
      const item = w.fixture.view.queue.items.get('fixture_draft'), before = w.fixture.executions;
      const editor = adapter.editor(); if (editor.tagName === 'TEXTAREA') editor.value = ''; else editor.textContent = '';
      await w.fixture.actions.pause(); await new Promise(resolve => setTimeout(resolve, 1000));
      assert(!w.fixture.view.queue.items.has(item.call.id), 'ready result not delivered');
      assert(w.fixture.executions === before, 'resume repeated execution');
    });
    await check(`${provider}: failed patch preview returns error to provider without executing`, async () => {
      w.fixture.setPolicy({ autoEdit: true, autoInsert: true, autoSend: true, maxSteps: 3 });
      await new Promise(resolve => setTimeout(resolve, 50));
      w.fixture.setPreviewError('oldText ditemukan 0 kali; harus tepat satu.');
      const before = w.fixture.executions, sends = w.fixture.sends;
      w.fixture.addAssistant({ id: 'fixture_bad_patch', tool: 'patch_file', args: { filePath: 'demo.js', oldText: 'missing', newText: 'new', expectedHash: 'test-hash' } });
      await new Promise(resolve => setTimeout(resolve, 2800));
      assert(w.fixture.executions === before, 'failed preview executed');
      assert(w.fixture.sends === sends + 1, 'preview error not sent');
      assert(w.fixture.view.logs[0].formatted.includes('oldText ditemukan 0 kali'), 'error detail missing');
      assert(!w.fixture.view.queue.items.has('fixture_bad_patch'), 'error stuck pending');
      w.fixture.setPreviewError(null);
    });
    await check(`${provider}: repeated patch failures return feedback then pause without an arbitrary step limit`, async () => {
      w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoInsert: true, autoSend: true, maxSteps: 0 });
      await new Promise(resolve => setTimeout(resolve, 50));
      w.fixture.setPreviewError('oldText ditemukan 0 kali; harus tepat satu.');
      const sends = w.fixture.sends, executions = w.fixture.executions;
      for (let i = 0; i < 3; i++) {
        w.fixture.addAssistant({ id: `repeat_patch_${i}`, tool: 'patch_file', args: { filePath: 'retry.js', oldText: 'missing', newText: 'new', expectedHash: 'hash' } });
        await new Promise(resolve => setTimeout(resolve, 2700));
      }
      assert(w.fixture.sends === sends + 3 && w.fixture.executions === executions, 'errors were not delivered safely');
      assert(w.fixture.view.auto.paused && w.fixture.view.auto.pauseKind === 'repeated', 'repeated failure guard missing');
      assert(w.fixture.view.auto.reason.includes('gagal 3 kali'), 'pause reason missing');
      w.fixture.setPreviewError(null); await w.fixture.actions.pause();
    });
    await check(`${provider}: unconfirmed send is never dispatched again on resume`, async () => {
      const item = (await w.fixture.view.queue.add({ id: 'uncertain_send', tool: 'read_file', args: { filePath: 'demo.js' } }, w.fixture.state())).item;
      item.source = adapter.responseNodes().at(-1); w.fixture.setAcceptSend(false);
      const before = w.fixture.sends, executions = w.fixture.executions;
      await w.fixture.actions.run(item); await new Promise(resolve => setTimeout(resolve, 3700));
      assert(item.state === 'IN_DRAFT' && item.sendDispatched && w.fixture.view.auto.paused, 'uncertain send must remain tracked and paused');
      assert(w.fixture.sends === before + 1, 'first send missing or repeated');
      await w.fixture.actions.pause(); await new Promise(resolve => setTimeout(resolve, 500));
      assert(w.fixture.sends === before + 1 && w.fixture.executions === executions + 1, 'resume repeated uncertain send or execution');
      w.fixture.setAcceptSend(true); await adapter.send(item.draft); await new Promise(resolve => setTimeout(resolve, 700));
      assert(!w.fixture.view.queue.items.has('uncertain_send'), 'manual resolution did not complete');
    });
    await check(`${provider}: manual pause persists after a manual delivery`, async () => {
      await w.fixture.actions.pause();
      const item = (await w.fixture.view.queue.add({ id: 'manual_pause', tool: 'read_file', args: { filePath: 'demo.js' } }, w.fixture.state())).item;
      item.source = adapter.responseNodes().at(-1);
      await w.fixture.actions.run(item); await w.fixture.actions.insert(item); await adapter.send(item.draft);
      await new Promise(resolve => setTimeout(resolve, 700));
      assert(!w.fixture.view.queue.items.has('manual_pause'), 'receipt missing while paused');
      assert(w.fixture.view.auto.paused && w.fixture.view.auto.pauseKind === 'manual', 'manual pause was overridden');
      w.fixture.setPolicy({ autoRead: true, autoInsert: true, autoSend: true, maxSteps: 3 });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert(!w.fixture.view.auto.paused, 'explicit policy update should resume');
    });
    await check(`${provider}: already submitted legacy result is never re-executed`, async () => {
      const before = w.fixture.executions;
      w.fixture.addAssistant({ id: 'fixture_legacy', tool: 'write_file', args: { filePath: 'already.txt', content: 'done', expectedHash: 'missing' } });
      w.fixture.addUser('[TOOL_RESULT id="fixture_legacy" tool="write_file" status="OK"]\n```text\nAlready done\n```');
      await new Promise(resolve => setTimeout(resolve, 2300));
      assert(!w.fixture.view.queue.items.has('fixture_legacy'), 'submitted result queued again');
      assert(w.fixture.executions === before, 're-executed submitted tool');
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
