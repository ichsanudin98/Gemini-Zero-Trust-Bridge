(async () => {
  const results = [], output = document.getElementById('results');
  let passed = 0, failed = 0;
  const recoveryOnly = new URL(location.href).searchParams.get('section') === 'recovery';
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function check(name, fn) {
    if (recoveryOnly && !/repeated patch failures|unconfirmed send|manual pause persists|already submitted legacy|navigation cancels/.test(name)) return;
    try { await fn(); results.push(`PASS ${name}`); passed++; }
    catch (err) { results.push(`FAIL ${name}: ${err.message}`); failed++; }
    output.textContent = `${passed} passed, ${failed} failed\n${results.join('\n')}`;
  }
  const selected = new URL(location.href).searchParams.get('provider');
  for (const provider of ['gemini', 'chatgpt', 'claude'].filter(provider => !selected || provider === selected)) {
    const frame = document.createElement('iframe'); frame.title = `${provider} fixture`;
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    frame.src = `fixtures/${provider}.html`; document.getElementById('frames').append(frame); await loaded;
    const w = frame.contentWindow, doc = frame.contentDocument, adapter = w.ZT.adapters[provider]();
    if (recoveryOnly) {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && !w.fixture.view?.queue.items.has('fixture_read')) await new Promise(resolve => setTimeout(resolve, 50));
      w.fixture.actions.clear('pending'); w.fixture.actions.clear('logs');
      w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoInsert: true, autoSend: true });
      await new Promise(resolve => setTimeout(resolve, 100));
    }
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
    await check(`${provider}: readiness ignores hidden streaming controls and disabled decoy editors`, () => {
      const stale = doc.createElement('div'); stale.setAttribute('aria-busy', 'true'); stale.setAttribute('data-is-streaming', 'true');
      stale.className = 'result-streaming'; stale.style.visibility = 'hidden'; adapter.responseNodes().at(-1).append(stale);
      const stop = doc.createElement('button'); stop.setAttribute('aria-label', 'Stop generating'); stop.style.visibility = 'hidden'; doc.body.append(stop);
      const live = adapter.editor(), decoy = live.cloneNode(false); decoy.setAttribute('aria-disabled', 'true'); live.before(decoy);
      assert(adapter.editor() === live, 'selected disabled decoy'); assert(!adapter.isGenerating(), 'hidden streaming marker blocked automation');
      decoy.remove(); stale.remove(); stop.remove();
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
    await check(`${provider}: manual mode mounts closed UI and queues the current request without executing`, async () => {
      w.fixture.actions.clear('pending'); w.fixture.actions.clear('logs');
      w.fixture.addAssistant({ id: 'fixture_controller', tool: 'read_file', args: { filePath: 'README.md' } });
      await new Promise(resolve => setTimeout(resolve, 1800));
      assert(w.fixture.executions === 0, 'history executed without approval');
      const host = [...doc.documentElement.children].find(el => el.style.position === 'fixed');
      assert(host && host.shadowRoot === null, 'closed Shadow DOM missing');
      assert(w.fixture.view.queue.items.size === 1, 'settled assistant call must be queued');
    });
    await check(`${provider}: panel preserves expanded details, scroll and keyboard focus on refresh`, () => {
      const shadow = w.fixture.shadow, item = w.fixture.view.queue.items.get('fixture_controller'), original = item.call.args;
      try {
        item.call.args = { ...original, displayFixture: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`line${i}`, 'visual regression fixture'])) };
        w.fixture.actions.refresh();
        const details = shadow.querySelector('article details'); details.open = true;
        const summary = details.querySelector('summary'); summary.focus();
        const pre = details.querySelector('pre'); pre.scrollTop = 40;
        const scroll = pre.scrollTop; assert(scroll > 0, 'fixture did not exercise code scrolling');
        const expand = shadow.getElementById('expand'); expand.scrollTop = 30; const panelScroll = expand.scrollTop;
        w.fixture.actions.refresh();
        const restored = shadow.querySelector('article details');
        assert(restored.open, 'expanded request collapsed');
        assert(shadow.activeElement === restored.querySelector('summary'), 'keyboard focus lost');
        assert(restored.querySelector('pre').scrollTop === scroll, 'code scroll reset');
        assert(expand.scrollTop === panelScroll, 'panel scroll reset');
      } finally { item.call.args = original; w.fixture.actions.refresh(); }
    });
    await check(`${provider}: synthetic approval click is refused`, async () => {
      const before = w.fixture.executions;
      [...w.fixture.shadow.querySelectorAll('button')].find(b => b.textContent === 'Jalankan').click();
      await new Promise(resolve => setTimeout(resolve, 20)); assert(w.fixture.executions === before, 'synthetic click executed');
    });
    await check(`${provider}: controller executes, inserts full result and retains log`, async () => {
      const item = w.fixture.view.queue.items.get('fixture_controller');
      await w.fixture.actions.run(item); assert(item.state === 'READY', 'result not ready');
      await w.fixture.actions.insert(item); assert(item.state === 'IN_DRAFT', 'draft must remain tracked until sent');
      assert((adapter.editor().value || adapter.editor().textContent).includes('fixture output'), 'missing result draft');
      const before = w.fixture.executions;
      await adapter.send(item.draft); await new Promise(resolve => setTimeout(resolve, 700));
      assert(!w.fixture.view.queue.items.has('fixture_controller'), 'manual send receipt did not complete queue');
      assert(w.fixture.view.logs[0].status === 'SENT', 'manual send not logged');
      assert(w.fixture.shadow.getElementById('notice').textContent.includes('Terkirim'), 'delivery confirmation missing');
      assert(w.fixture.executions === before, 'delivery executed tool again');
    });
    await check(`${provider}: running badge shows elapsed seconds during longer execution`, async () => {
      w.fixture.addAssistant({ id: 'fixture_elapsed', tool: 'read_file', args: { filePath: 'slow.js' } });
      const queueDeadline = Date.now() + 3000;
      while (Date.now() < queueDeadline && !w.fixture.view.queue.items.has('fixture_elapsed')) await new Promise(resolve => setTimeout(resolve, 50));
      const item = w.fixture.view.queue.items.get('fixture_elapsed');
      assert(item, 'elapsed item not queued');
      w.fixture.setExecuteDelay(2200);
      try {
        const running = w.fixture.actions.run(item);
        const deadline = Date.now() + 2600;
        while (Date.now() < deadline && !/Menjalankan… \(\d+ dtk\)/.test(w.fixture.shadow.textContent)) await new Promise(resolve => setTimeout(resolve, 100));
        assert(/Menjalankan… \(\d+ dtk\)/.test(w.fixture.shadow.textContent), 'elapsed running timer missing');
        await running;
      } finally { w.fixture.setExecuteDelay(0); w.fixture.actions.skip(item); }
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
    await check(`${provider}: routine tasks and permitted local Git add/commit run and send automatically; install stays manual`, async () => {
      w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoTasks: true, autoInsert: true, autoSend: true });
      await new Promise(resolve => setTimeout(resolve, 50));
      const commands = [['npm', ['run', 'build']], ['pytest', ['-q']], ['go', ['test', './...']], ['./gradlew', ['build']], ['git', ['add', 'demo.js']], ['git', ['commit', '-m', 'local fixture']]];
      for (const [index, [command, args]] of commands.entries()) {
        const before = w.fixture.executions, sent = w.fixture.sends;
        w.fixture.addUser('run next task');
        w.fixture.addAssistant({ id: `routine_${index}`, tool: 'run_command', args: { command, args } });
        await new Promise(resolve => setTimeout(resolve, 2600));
        assert(w.fixture.executions === before + 1 && w.fixture.sends === sent + 1, `${command} did not complete automatically`);
      }
      const before = w.fixture.executions;
      w.fixture.addAssistant({ id: 'manual_install', tool: 'run_command', args: { command: 'npm', args: ['install'] } });
      await new Promise(resolve => setTimeout(resolve, 2000));
      assert(w.fixture.executions === before, 'install ran automatically');
      assert(w.fixture.view.queue.items.get('manual_install')?.state === 'PENDING', 'manual command missing');
      w.fixture.actions.skip(w.fixture.view.queue.items.get('manual_install'));
    });
    await check(`${provider}: Prompt and Handoff include the local skill catalog without extra controls`, async () => {
      await w.fixture.actions.prompt();
      assert(w.fixture.copiedText.includes('fixture-review') && w.fixture.copiedText.includes('read_skill:'), 'Prompt lacks local skills');
      await w.fixture.actions.handoff();
      assert(w.fixture.copiedText.includes('fixture-review') && w.fixture.copiedText.includes('=== HANDOFF ==='), 'Handoff lacks local skills');
      assert(w.fixture.copiedText.length <= 6200, 'Handoff budget exceeded');
    });
    await check(`${provider}: local skill tools execute and deliver automatically with Auto-Read`, async () => {
      const before = w.fixture.executions, sent = w.fixture.sends;
      for (const [i, [tool, args]] of [['list_skills', { query: 'review' }], ['read_skill', { skillId: 'skill-' + '1'.repeat(24) }]].entries()) {
        w.fixture.addUser('use relevant local skill');
        w.fixture.addAssistant({ id: `auto_skill_${i}`, tool, args });
        const deadline = Date.now() + 4500;
        while (Date.now() < deadline && w.fixture.view.logs[0]?.call.id !== `auto_skill_${i}`) await new Promise(resolve => setTimeout(resolve, 50));
        assert(w.fixture.executions === before + i + 1 && w.fixture.sends === sent + i + 1, 'skill did not complete automatically');
        assert(w.fixture.view.logs[0].call.tool === tool, 'missing skill result');
      }
    });
    await check(`${provider}: malformed JSON is visible, never executes, and automatic feedback stops after two`, async () => {
      w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoTasks: true, autoInsert: true, autoSend: true });
      await new Promise(resolve => setTimeout(resolve, 50));
      const before = w.fixture.executions, sent = w.fixture.sends;
      for (let i = 0; i < 3; i++) {
        w.fixture.addUser('format recovery');
        const node = w.fixture.addAssistant({ id: `broken_${i}`, tool: 'write_file', args: { filePath: 'bad.txt', content: `private${i}\ntext` } });
        node.querySelector('code').textContent = node.querySelector('code').textContent.replace('\\n', '\n');
        await new Promise(resolve => setTimeout(resolve, 2600));
        assert(w.fixture.executions === before, 'malformed request executed');
        assert(w.fixture.sends === sent + Math.min(i + 1, 2), 'feedback limit not respected');
      }
      const item = [...w.fixture.view.queue.items.values()].find(x => x.formatError);
      assert(item && !item.formatFeedbackCounted, 'third diagnostic missing');
      assert(w.fixture.shadow.textContent.includes('Format request tidak valid'), 'no visible format error');
      assert(!item.formatted.includes('private'), 'feedback echoed payload');
      w.fixture.actions.skip(item);
      // A valid new call resumes normal execution and clears consecutive failures.
      w.fixture.addUser('corrected request');
      w.fixture.addAssistant({ id: 'after_format_fix', tool: 'read_file', args: { filePath: 'demo.js' } });
      await new Promise(resolve => setTimeout(resolve, 2600));
      assert(w.fixture.executions === before + 1 && w.fixture.sends === sent + 3, 'valid correction did not resume');
      w.fixture.setPolicy({ autoInsert: true, autoSend: false });
      await new Promise(resolve => setTimeout(resolve, 50));
      const node = w.fixture.addAssistant({ id: 'manual_format', tool: 'write_file', args: { content: 'private\ntext' } });
      node.querySelector('code').textContent = node.querySelector('code').textContent.replace('\\n', '\n');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const manual = [...w.fixture.view.queue.items.values()].find(x => x.formatError);
      assert(manual && !manual.formatFeedbackCounted && manual.state === 'ERROR', 'manual diagnostic auto-inserted');
      await w.fixture.actions.insert(manual);
      assert((await adapter.send(manual.draft)).ok, 'manual feedback send failed');
      await new Promise(resolve => setTimeout(resolve, 700));
      assert(!w.fixture.view.queue.items.has(manual.call.id), 'manual feedback stuck pending');
      w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoTasks: true, autoInsert: true, autoSend: true });
    });
    await check(`${provider}: superseded assistant history is not admitted as an active request`, async () => {
      const before = w.fixture.executions;
      w.fixture.addAssistant({ id: 'fixture_delayed', tool: 'list_files', args: {} });
      w.fixture.addUser('a newer user turn');
      await new Promise(resolve => setTimeout(resolve, 2200));
      assert(w.fixture.executions === before, 'old assistant history executed');
      assert(!w.fixture.view.queue.items.has('fixture_delayed'), 'superseded request appeared as an approval card');
    });
    await check(`${provider}: existing draft waits without pausing or modifying user text`, async () => {
      const editor = adapter.editor(); if (editor.tagName === 'TEXTAREA') editor.value = 'user draft'; else editor.textContent = 'user draft';
      const before = w.fixture.sends;
      w.fixture.addAssistant({ id: 'fixture_draft', tool: 'list_files', args: {} });
      await new Promise(resolve => setTimeout(resolve, 2500));
      assert(w.fixture.sends === before, 'submitted existing draft'); assert(!w.fixture.view.auto.paused && w.fixture.view.auto.waiting?.kind === 'draft', 'must wait on draft');
      assert((editor.value || editor.textContent) === 'user draft', 'draft changed');
    });
    await check(`${provider}: clearing user draft resumes delivery without executing again`, async () => {
      const item = w.fixture.view.queue.items.get('fixture_draft'), before = w.fixture.executions;
      const editor = adapter.editor(); if (editor.tagName === 'TEXTAREA') editor.value = ''; else editor.textContent = '';
      await new Promise(resolve => setTimeout(resolve, 1800));
      assert(!w.fixture.view.queue.items.has(item.call.id), 'ready result not delivered automatically');
      assert(w.fixture.executions === before, 'resume repeated execution');
    });
    await check(`${provider}: partial provider updates verify automatically with clear status and one send`, async () => {
      const editor = adapter.editor(), eventType = provider === 'gemini' ? 'input' : editor.tagName === 'TEXTAREA' ? 'input' : 'paste';
      const before = w.fixture.executions, sends = w.fixture.sends, exec = doc.execCommand;
      let inputs = 0, inserts = 0, handledNative = false;
      const set = value => { if (editor.tagName === 'TEXTAREA') editor.value = value; else editor.textContent = value; };
      if (provider === 'gemini') doc.execCommand = (...args) => { inserts++; return exec.apply(doc, args); };
      const staged = event => {
        if (provider === 'gemini') {
          if (handledNative) return;
          handledNative = true; inputs++;
          queueMicrotask(() => { const value = adapter.userText(editor); set(value.slice(0, 12)); setTimeout(() => set(value), 900); });
          return;
        }
        const value = event.clipboardData?.getData('text/plain') ?? event.data ?? editor.value ?? adapter.userText(editor);
        inputs++; event.preventDefault(); event.stopImmediatePropagation(); set(value.slice(0, 12));
        setTimeout(() => set(value), 900);
      };
      editor.addEventListener(eventType, staged, true);
      try {
        w.fixture.addUser('verify staged provider input');
        w.fixture.addAssistant({ id: 'staged_delivery', tool: 'list_files', args: {} });
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline && !w.fixture.view.queue.items.get('staged_delivery')?.deliveryPhase) await new Promise(resolve => setTimeout(resolve, 50));
        assert(w.fixture.shadow.textContent.includes('Memastikan hasil masuk…'), 'missing verifying status');
        await new Promise(resolve => setTimeout(resolve, 1800));
        assert(!w.fixture.view.auto.paused && !w.fixture.view.queue.items.has('staged_delivery'), 'intermediate draft paused automation');
        assert(inputs === 1 && (provider !== 'gemini' || inserts === 1) && w.fixture.executions === before + 1 && w.fixture.sends === sends + 1, `delivery counts: inputs=${inputs}, inserts=${inserts}, executions=${w.fixture.executions - before}, sends=${w.fixture.sends - sends}`);
      } finally { doc.execCommand = exec; editor.removeEventListener(eventType, staged, true); }
    });
    await check(`${provider}: disabled send button recovers without replaying the tool or double send`, async () => {
      const send = doc.querySelector('[aria-label="Send message"]'); send.disabled = true;
      w.fixture.addAssistant({ id: 'wait_send', tool: 'list_files', args: {} });
      const before = w.fixture.executions, sent = w.fixture.sends;
      await new Promise(resolve => setTimeout(resolve, 5200));
      assert(!w.fixture.view.auto.paused && w.fixture.sends === sent, 'unready send should wait');
      send.disabled = false;
      await new Promise(resolve => setTimeout(resolve, 2600));
      assert(w.fixture.executions === before + 1 && w.fixture.sends === sent + 1, 'recovery replayed or failed');
    });
    await check(`${provider}: remounted editor before send refills the stored result without replay`, async () => {
      const send = doc.querySelector('[aria-label="Send message"]'); send.disabled = true;
      const before = w.fixture.executions, sent = w.fixture.sends;
      w.fixture.addUser('check remount recovery');
      w.fixture.addAssistant({ id: 'remount_delivery', tool: 'list_files', args: {} });
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && w.fixture.view.queue.items.get('remount_delivery')?.state !== 'IN_DRAFT') await new Promise(resolve => setTimeout(resolve, 50));
      const item = w.fixture.view.queue.items.get('remount_delivery');
      if (!item?.result || item.state !== 'IN_DRAFT') {
        send.disabled = false;
        throw new Error(`missing stored result: ${item?.state}; ${w.fixture.view.auto.reason || w.fixture.view.auto.waiting?.reason || 'no wait'}; inserting=${item?.inserting}`);
      }
      w.fixture.replaceEditor(); send.disabled = false;
      await new Promise(resolve => setTimeout(resolve, 3300));
      assert(w.fixture.executions === before + 1 && w.fixture.sends === sent + 1, 'remount replayed tool or failed delivery');
      assert(!w.fixture.view.auto.paused && !w.fixture.view.queue.items.has('remount_delivery'), 'recovery stuck pending');
    });
    await check(`${provider}: disabled composer waits then resumes when writable without another grant`, async () => {
      const editor = adapter.editor(); editor.setAttribute('aria-disabled', 'true');
      const before = w.fixture.executions, sent = w.fixture.sends;
      w.fixture.addUser('disabled composer');
      w.fixture.addAssistant({ id: 'disabled_editor', tool: 'list_files', args: {} });
      await new Promise(resolve => setTimeout(resolve, 2300));
      assert(!w.fixture.view.auto.paused && w.fixture.sends === sent, 'disabled editor must wait');
      const originalNow = w.Date.now;
      try {
        w.Date.now = () => originalNow() + 65000;
        await new Promise(resolve => setTimeout(resolve, 1200));
        assert(!w.fixture.view.auto.paused, 'readiness wait forced a manual pause after 60 seconds');
      } finally { w.Date.now = originalNow; }
      editor.removeAttribute('aria-disabled'); w.dispatchEvent(new w.Event('focus'));
      await new Promise(resolve => setTimeout(resolve, 2400));
      assert(w.fixture.executions === before + 1 && w.fixture.sends === sent + 1, 'writable recovery failed');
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
        const deadline = Date.now() + 5500;
        while (Date.now() < deadline && !w.fixture.view.logs.some(log => log.call.id === `repeat_patch_${i}`)) await new Promise(resolve => setTimeout(resolve, 50));
        assert(w.fixture.view.logs.some(log => log.call.id === `repeat_patch_${i}`), 'error feedback did not finish');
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
      await w.fixture.actions.run(item);
      const receiptDeadline = Date.now() + 11000;
      while (Date.now() < receiptDeadline && w.fixture.view.auto.waiting?.kind !== 'receipt') await new Promise(resolve => setTimeout(resolve, 50));
      assert(item.state === 'IN_DRAFT' && item.sendDispatched && !w.fixture.view.auto.paused && w.fixture.view.auto.waiting?.kind === 'receipt', 'uncertain send must wait for evidence without another approval');
      assert(w.fixture.sends === before + 1, 'first send missing or repeated');
      await w.fixture.actions.pause(); await w.fixture.actions.pause(); await new Promise(resolve => setTimeout(resolve, 500));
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
    await check(`${provider}: redaction masks secrets linearly and strips them from handoff`, () => {
      const sample = [
        'sk-1234567890abcdefghij',
        'Authorization: Bearer secretBearerToken99',
        'https://alice:topsecret@example.com/api',
        '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----',
        'ghp_1234567890abcdefghij',
      ].join('\n');
      const once = w.ZT.redactText(sample);
      assert(!/1234567890|secretBearerToken99|topsecret|MIIEvQIBADAN/.test(once), `secret leaked: ${once}`);
      assert(w.ZT.redactText(once) === once, 'redaction not idempotent');
      const large = 'tokentoken'.repeat(12000);
      const t0 = performance.now();
      const fast = w.ZT.redactText(large);
      assert(fast === large && performance.now() - t0 < 500, 'non-linear redaction timing');
      const handoff = w.ZT.handoff({ provider, workspace: 'ws', notes: 'API_KEY=ghp_1234567890abcdefghij\nhttps://hooks.slack.com/services/T000/B000/XXXX9999', turns: [] });
      assert(!/ghp_1234567890|XXXX9999/.test(handoff) && handoff.includes('[redacted]'), 'handoff leaked secret');
    });
    await check(`${provider}: actionable error hints render cleanly for local bridge and draft failures`, async () => {
      assert(w.ZT.errorHint('EADDRINUSE: Port 43110').includes('--port'), 'missing port hint');
      assert(w.ZT.errorHint('Preflight Docker gagal').includes('--docker'), 'missing docker hint');
      const item = (await w.fixture.view.queue.add({ id: 'hint_err', tool: 'run_command', args: { command: 'ls' } }, w.fixture.state())).item;
      item.result = { ok: false, error: 'Perintah "pytest" tidak ditemukan (ENOENT).' };
      item.state = 'READY'; w.fixture.actions.refresh();
      assert(w.fixture.shadow.textContent.includes('Petunjuk:') && w.fixture.shadow.textContent.includes('PATH host'), 'widget missing actionable error hint');
      w.fixture.actions.skip(item);
    });
    await check(`${provider}: Urungkan edit action rolls back edit and hides button once undone`, async () => {
      const item = (await w.fixture.view.queue.add({ id: 'undo_edit_1', tool: 'write_file', args: { filePath: 'demo.js', content: 'x', expectedHash: 'missing' } }, w.fixture.state())).item;
      item.result = { ok: true, output: 'Berhasil write_file: demo.js', undoId: 'undo-undo_edit_1' };
      item.formatted = '[TOOL_RESULT id="undo_edit_1" status="OK"]\nOK';
      item.state = 'READY'; w.fixture.actions.refresh();
      assert(w.fixture.shadow.textContent.includes('Urungkan edit'), 'missing Urungkan edit button');
      await w.fixture.actions.undo(item);
      assert(item.undone === true && !w.fixture.shadow.textContent.includes('Urungkan edit'), 'undo button did not clear after rollback');
      w.fixture.actions.skip(item);
    });
    await check(`${provider}: handoff supports intent modes and excludes session-touched files from hands-off guard`, async () => {
      w.fixtureDirtyFiles = ['other-tab.js', 'demo.js'];
      await w.fixture.actions.handoff('second_opinion');
      assert(w.fixture.copiedText.includes('Mode: Second Opinion') && w.fixture.copiedText.includes('Second Opinion'), 'missing second_opinion preset');
      assert(w.fixture.copiedText.includes('other-tab.js') && w.fixture.copiedText.includes('Hands-off'), 'missing dirty hands-off file');
      const withTouched = w.ZT.handoff({ provider, workspace: 'ws', mode: 'fix_review', handsOffFiles: ['other-tab.js'], turns: [] });
      assert(withTouched.includes('Mode: Review & Fix') && withTouched.length <= 6200, 'fix_review mode exceeded budget or missing header');
      w.fixtureDirtyFiles = [];
    });
    await check(`${provider}: activeOnly blocks skips old responses even with many receipts`, () => {
      const oldResp = doc.createElement('div');
      if (provider === 'gemini') oldResp.innerHTML = '<model-response><message-content><pre><code>OLD_CODE</code></pre></message-content></model-response>';
      else if (provider === 'claude') { oldResp.setAttribute('data-is-streaming', 'false'); oldResp.innerHTML = '<div class="font-claude-response"><pre><code>OLD_CODE</code></pre></div>'; }
      else { oldResp.setAttribute('data-message-author-role', 'assistant'); oldResp.innerHTML = '<pre><code>OLD_CODE</code></pre>'; }
      const ed = adapter.editor(); ed.parentElement.insertBefore(oldResp, ed);
      const tmpUser = w.fixture.addUser('Current human prompt');
      const tmpReceipts = Array.from({ length: 8 }, (_, i) => w.fixture.addUser(`[TOOL_RESULT id="hist_${i}" status="OK"]\nok`));
      const tmpResp = w.fixture.addAssistant({ id: 'active_after_receipts', tool: 'list_files', args: {} });
      const activeTexts = adapter.blocks({ activeOnly: true }).map(b => b.text);
      assert(!activeTexts.includes('OLD_CODE'), 'activeOnly included historical response');
      assert(activeTexts.some(t => t.includes('active_after_receipts')), 'activeOnly missed active response after >6 receipts');
      oldResp.remove(); tmpResp.remove(); tmpUser.remove(); tmpReceipts.forEach(n => n.remove());
    });
    await check(`${provider}: write_file preview failure guides expectedHash missing instead of oldText`, async () => {
      w.fixture.setPreviewError('File belum ada di disk; untuk membuat file baru lewat write_file, isi "expectedHash": "missing".');
      try {
        const item = (await w.fixture.view.queue.add({ id: 'wf_missing_hash', tool: 'write_file', args: { filePath: 'new.ts', content: 'x' } }, w.fixture.state())).item;
        const ok = await w.fixture.actions.prepare(item);
        assert(!ok && item.formatted.includes('"expectedHash": "missing"') && !item.formatted.includes('oldText unik'), `misleading write_file error: ${item.formatted}`);
        assert(w.fixture.shadow.textContent.includes('Petunjuk:') && w.fixture.shadow.textContent.includes('"missing"'), 'missing UI error hint for write_file');
        w.fixture.actions.skip(item);
      } finally { w.fixture.setPreviewError(null); }
    });
    await check(`${provider}: diagnostics callback includes non-negative scanMs timing`, () => {
      const diag = typeof w.fixture.view.diagnostics === 'function' ? w.fixture.view.diagnostics() : w.fixture.view.diagnostics;
      assert(Number.isFinite(diag?.scanMs) && diag.scanMs >= 0, 'missing scanMs in diagnostics');
    });
    await check(`${provider}: outputs above 2500 chars paginate inline cleanly without fake attachment text; explicit attach works`, async () => {
      w.fixture.setPolicy(w.ZT.modePolicy('manual')); await new Promise(resolve => setTimeout(resolve, 60));
      const largeOutput = ['[big.ts:1-120/240 SHA256:' + 'a'.repeat(64) + ']', ...Array.from({ length: 120 }, (_, i) => `export const item${i + 1} = "line-${'x'.repeat(30)}";`)].join('\n');
      const item = (await w.fixture.view.queue.add({ id: 'large_inline_1', tool: 'read_file', args: { filePath: 'big.ts' } }, w.fixture.state())).item;
      item.result = { ok: true, output: largeOutput, progressCursor: { epoch: 'e1', revision: 9 } };
      item.formatted = w.ZT.formatResult(item.call, item.result);
      item.state = 'READY'; w.fixture.actions.refresh();
      assert(w.fixture.shadow.textContent.includes('Lampirkan file'), 'missing Lampirkan file option in Lainnya');

      const ed = adapter.editor();
      const okInline = await w.fixture.actions.insert(item);
      const inlineDraft = ed.value || w.ZT.adapters[provider]().userText(ed);
      assert(okInline && inlineDraft.length <= 2500 && inlineDraft.includes('OUTPUT DIPOTONG inline') && inlineDraft.includes('startLine='), 'inline insert did not apply line-aware pagination');
      assert(!inlineDraft.includes('Baca isi file lampiran'), 'inline insert emitted unuploaded attachment claim');
      assert(inlineDraft.includes('[Workspace cursor:'), 'inline insert dropped cursor');
      await adapter.send(item.draft); await new Promise(resolve => setTimeout(resolve, 650));
      assert(!w.fixture.view.queue.items.has('large_inline_1') && w.fixture.view.logs[0]?.formatted.length > 3000, 'sent inline log lost full output');

      // Explicit attach action uses compatible <input type="file"> or downloads .txt fallback cleanly.
      const item2 = (await w.fixture.view.queue.add({ id: 'large_attach_explicit', tool: 'read_file', args: { filePath: 'huge.ts' } }, w.fixture.state())).item;
      item2.result = { ok: true, output: largeOutput };
      item2.formatted = w.ZT.formatResult(item2.call, item2.result);
      item2.state = 'READY';
      const imgOnly = doc.createElement('input'); imgOnly.type = 'file'; imgOnly.accept = 'image/*';
      const txtInput = doc.createElement('input'); txtInput.type = 'file'; txtInput.accept = '.txt,text/plain';
      let txtChanges = 0, imgChanges = 0;
      imgOnly.addEventListener('change', () => imgChanges++);
      txtInput.addEventListener('change', () => txtChanges++);
      ed.parentElement.append(imgOnly, txtInput);
      try {
        await w.fixture.actions.attach(item2);
        assert(imgChanges === 0 && txtChanges === 1 && txtInput.files[0]?.name === 'read_file_large_attach_explicit.txt', 'explicit attach skipped compatible file input');
        const attachDraft = ed.value || w.ZT.adapters[provider]().userText(ed);
        assert(attachDraft.length <= 2500 && attachDraft.includes('read_file_large_attach_explicit.txt'), 'attachment draft not compact');
        const sendAtt = await adapter.send(item2.draft);
        const attachDeadline = Date.now() + 2500;
        while (Date.now() < attachDeadline && w.fixture.view.queue.items.has('large_attach_explicit')) await new Promise(resolve => setTimeout(resolve, 50));
        assert(!w.fixture.view.queue.items.has('large_attach_explicit'), `explicit attached item stuck pending: send=${JSON.stringify(sendAtt)} state=${item2.state} hasDeliv=${Boolean(item2.deliveryText)} snap=${JSON.stringify(item2.deliverySnapshot)} lastU=${JSON.stringify((adapter.userText(adapter.userNodes().at(-1)) || '').slice(0, 60))}`);
      } finally {
        imgOnly.remove(); txtInput.remove();
        if (ed.tagName === 'TEXTAREA') ed.value = ''; else ed.textContent = '';
      }

      let droppedFile = '';
      const onOver = event => event.preventDefault();
      const onDrop = event => { event.preventDefault(); droppedFile = event.dataTransfer?.files?.[0]?.name || ''; };
      ed.addEventListener('dragover', onOver, { once: true });
      ed.addEventListener('drop', onDrop, { once: true });
      const dropRes = await adapter.attachFile('drop_check.txt', largeOutput);
      assert(dropRes.ok && dropRes.method === 'drop' && droppedFile === 'drop_check.txt', 'drop attachment fallback failed');

      const noUploadRes = await adapter.attachFile('no_upload.txt', largeOutput);
      assert(!noUploadRes.ok && noUploadRes.unsupportedAttachment === true && noUploadRes.retryable === false, 'missing unsupportedAttachment signal');
    });
    await check(`${provider}: same-response read batch runs together and sends one combined TOOL_RESULT; superseded turn flushes`, async () => {
      w.fixture.actions.clear('pending');
      w.fixture.setPolicy({ autoRead: true, autoInsert: true, autoSend: true, maxSteps: 0 });
      await new Promise(resolve => setTimeout(resolve, 60));
      const beforeExec = w.fixture.executions, beforeSend = w.fixture.sends;
      w.fixture.addUser('inspect three files in one response');
      const multiNode = w.fixture.addAssistant({ id: 'batch_same_1', tool: 'read_file', args: { filePath: 'a.ts' } });
      for (const id of ['batch_same_2', 'batch_same_3']) {
        const pre = doc.createElement('pre'), code = doc.createElement('code');
        code.textContent = JSON.stringify({ __agent_bridge__: 'v1', id, tool: 'read_file', args: { filePath: `${id}.ts` } });
        pre.append(code); multiNode.append(pre);
      }
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && !['batch_same_1', 'batch_same_2', 'batch_same_3'].every(id => w.fixture.view.logs.some(l => l.call.id === id && l.status === 'SENT'))) {
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      await new Promise(resolve => setTimeout(resolve, 200));
      assert(w.fixture.executions === beforeExec + 3, `expected 3 batch executions, got ${w.fixture.executions - beforeExec}`);
      assert(w.fixture.sends === beforeSend + 1, `expected 1 combined send, got ${w.fixture.sends - beforeSend}`);
      assert(['batch_same_1', 'batch_same_2', 'batch_same_3'].every(id => w.fixture.view.logs.some(l => l.call.id === id && l.status === 'SENT')), 'missing SENT log entries for batch');

      // Leftover PENDING items from an older response are flushed STALE once a newer turn settles.
      w.fixture.setPolicy(w.ZT.modePolicy('manual')); await new Promise(resolve => setTimeout(resolve, 60));
      const oldNode = w.fixture.addAssistant({ id: 'stale_old_turn', tool: 'read_file', args: { filePath: 'old.ts' } });
      const admitDeadline = Date.now() + 3000;
      while (Date.now() < admitDeadline && w.fixture.view.queue.items.get('stale_old_turn')?.state !== 'PENDING') await new Promise(resolve => setTimeout(resolve, 50));
      assert(w.fixture.view.queue.items.get('stale_old_turn')?.state === 'PENDING', 'old turn item not admitted');
      w.fixture.addUser('[TOOL_RESULT id="other_res" status="OK"]\ndone');
      const newerNode = w.fixture.addAssistant({ id: 'fresh_next_turn', tool: 'list_files', args: {} });
      const flushDeadline = Date.now() + 3500;
      while (Date.now() < flushDeadline && (w.fixture.view.queue.items.has('stale_old_turn') || !w.fixture.view.queue.items.has('fresh_next_turn'))) await new Promise(resolve => setTimeout(resolve, 50));
      assert(!w.fixture.view.queue.items.has('stale_old_turn') && w.fixture.view.logs.some(l => l.call.id === 'stale_old_turn' && l.status === 'STALE'), 'superseded turn item not flushed STALE');
      assert(w.fixture.view.queue.items.has('fresh_next_turn') && oldNode !== newerNode, 'fresh next turn request missing');
      w.fixture.actions.skip(w.fixture.view.queue.items.get('fresh_next_turn'));
    });
    await check(`${provider}: uploadTriggers mounts hidden file input dynamically and selector warning banner reacts to missing editor`, async () => {
      const ed = adapter.editor();
      const triggerSel = provider === 'gemini' ? 'Add files' : provider === 'chatgpt' ? 'Upload file' : 'Attach file';
      const trigBtn = doc.createElement('button');
      trigBtn.setAttribute('aria-label', triggerSel);
      trigBtn.textContent = '+';
      let dynInput = null, dynChanges = 0;
      trigBtn.addEventListener('click', () => {
        dynInput = doc.createElement('input'); dynInput.type = 'file'; dynInput.accept = '.txt,text/plain';
        dynInput.addEventListener('change', () => dynChanges++);
        ed.parentElement.append(dynInput);
      });
      ed.parentElement.append(trigBtn);
      try {
        const dynRes = await adapter.attachFile('dynamic.txt', 'hello trigger');
        assert(dynRes.ok && dynRes.method === 'file-input' && dynChanges === 1, `uploadTriggers attach failed: ${JSON.stringify(dynRes)}`);
      } finally {
        trigBtn.remove(); dynInput?.remove();
      }

      const placeholder = doc.createComment('ed-slot');
      ed.replaceWith(placeholder);
      try {
        w.fixture.actions.refresh();
        const warnText = w.fixture.shadow.querySelector('.selector-warn')?.textContent || '';
        assert(warnText.includes('Selector') && warnText.includes('editor'), `proactive selector warning missing: ${warnText}`);
      } finally {
        placeholder.replaceWith(ed);
        w.fixture.actions.refresh();
      }
      assert(!w.fixture.shadow.querySelector('.selector-warn'), 'selector warning did not clear after restoring editor');
    });
    await check(`${provider}: manual batch read button runs all pending read requests in one click`, async () => {
      w.fixture.actions.clear('pending');
      w.fixture.setPolicy(w.ZT.modePolicy('manual'));
      await new Promise(resolve => setTimeout(resolve, 60));
      const before = w.fixture.executions;
      w.fixture.addUser('two manual reads');
      const node = w.fixture.addAssistant({ id: 'man_read_1', tool: 'read_file', args: { filePath: 'one.js' } });
      const pre = doc.createElement('pre'), code = doc.createElement('code');
      code.textContent = JSON.stringify({ __agent_bridge__: 'v1', id: 'man_read_2', tool: 'list_files', args: {} });
      pre.append(code); node.append(pre);
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && !w.fixture.shadow.querySelector('.batch-bar button')) await new Promise(resolve => setTimeout(resolve, 50));
      const batchBtn = w.fixture.shadow.querySelector('.batch-bar button');
      assert(batchBtn && batchBtn.textContent.includes('Jalankan 2 baca'), 'manual batch read button missing');
      await w.fixture.actions.runReads([...w.fixture.view.queue.items.values()]);
      assert(w.fixture.executions === before + 2, `expected 2 manual batch reads, got ${w.fixture.executions - before}`);
      w.fixture.actions.clear('pending');
    });
  }
  document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} browser checks`;
  output.className = failed ? 'fail' : 'pass';
  document.body.dataset.result = failed ? 'fail' : 'pass';
})();
