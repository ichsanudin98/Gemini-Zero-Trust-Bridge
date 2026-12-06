(async () => {
  const output = document.getElementById('results'), rows = []; let passed = 0, failed = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function check(name, fn) { try { await fn(); rows.push(`PASS ${name}`); passed++; } catch (error) { rows.push(`FAIL ${name}: ${error.message}`); failed++; } output.textContent = `${passed} passed, ${failed} failed\n${rows.join('\n')}`; }
  async function frame(provider) {
    const el = document.createElement('iframe'); el.title = `${provider} progress fixture`; el.width = 1000; el.height = 700;
    const loaded = new Promise(resolve => el.addEventListener('load', resolve, { once: true })); el.src = `fixtures/${provider}.html?progress=1`; document.getElementById('frames').append(el); await loaded; await wait(1800); return el.contentWindow;
  }
  const a = await frame('gemini'), b = await frame('chatgpt'); let c;
  for (const w of [a, b]) { w.fixture.actions.clear('pending'); w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoInsert: true, autoSend: true }); }
  await wait(100);
  for (const w of [a, b]) { await w.fixture.actions.pause(); await w.fixture.actions.pause(); }
  await check('Gemini A works, then ChatGPT receives shared facts before executing a stale request', async () => {
    a.fixture.addUser('implement first file'); a.fixture.addAssistant({ id: 'gemini_first', tool: 'write_file', args: { filePath: 'a.js', content: 'one', expectedHash: 'missing' } }); await wait(2600);
    assert(a.fixture.executions === 1, 'Gemini mutation missing');
    b.fixture.addUser('continue work'); b.fixture.addAssistant({ id: 'stale_b', tool: 'write_file', args: { filePath: 'stale.js', content: 'old', expectedHash: 'missing' } }); await wait(2600);
    assert(b.fixture.executions === 0, 'stale ChatGPT mutation executed');
    assert(b.fixture.view.logs.some(log => log.call.tool === 'workspace_sync' && log.status === 'SENT'), 'ChatGPT did not receive sync');
    assert(b.fixture.view.logs.find(log => log.call.tool === 'workspace_sync').formatted.includes('a.js'), 'missing Gemini facts');
  });
  await check('ChatGPT works from fresh context; Gemini A gets ChatGPT changes on return', async () => {
    b.fixture.addUser('fresh next step'); b.fixture.addAssistant({ id: 'b_fresh', tool: 'write_file', args: { filePath: 'b.js', content: 'two', expectedHash: 'missing' } }); await wait(2600);
    assert(b.fixture.executions === 1, 'fresh ChatGPT work missing');
    const before = a.fixture.sends; a.dispatchEvent(new a.Event('focus'));
    a.fixture.addUser('return to previous chat'); a.fixture.addAssistant({ id: 'stale_a', tool: 'run_command', args: { command: 'ls', args: [] } }); await wait(2800);
    assert(a.fixture.executions === 1, 'old Gemini request executed');
    assert(a.fixture.sends === before + 1, 'return sync missing or repeated');
    const sync = a.fixture.view.logs.find(log => log.call.tool === 'workspace_sync'); assert(sync.formatted.includes('b.js'), 'missing ChatGPT facts');
  });
  await check('new Claude chat bootstraps from shared progress without replaying history', async () => {
    c = await frame('claude'); const before = c.fixture.sends;
    c.fixture.setPolicy({ autoRead: true, autoEdit: true, autoInsert: true, autoSend: true });
    c.fixture.addUser('continue task'); c.fixture.addAssistant({ id: 'old_claude', tool: 'list_files', args: {} }); await wait(2600);
    assert(c.fixture.executions === 0 && c.fixture.sends === before + 1, 'Claude did not synchronize first');
    const sync = c.fixture.view.logs.find(log => log.call.tool === 'workspace_sync');
    assert(sync.formatted.includes('b.js'), 'Claude missing current work');
    assert(sync.formatted.includes('read_progress:') && sync.formatted.includes('update_progress:'), 'new chat did not receive protocol bootstrap');
  });
  await check('manual mode shows a synchronization action and sending it resolves Activity', async () => {
    c.fixture.setPolicy({ autoInsert: false, autoSend: false }); await wait(100);
    const journal = window.fixtureSharedProgress; journal.cursor.revision++; journal.events.push({ revision: journal.cursor.revision, status: 'ok', tool: 'write_file', target: 'manual-new.js', author: { provider: 'chatgpt' } });
    c.dispatchEvent(new c.Event('focus')); c.fixture.addUser('manual continuation'); c.fixture.addAssistant({ id: 'manual_stale', tool: 'list_files', args: {} }); await wait(2300);
    const before = c.fixture.sends, sync = [...c.fixture.view.queue.items.values()].find(item => item.syncProgress); assert(sync, 'manual sync card missing');
    assert(c.fixture.shadow.textContent.includes('Dari ChatGPT'), 'sync source provider missing in widget');
    assert(c.fixture.sends === before && sync.state === 'READY', 'manual sync auto-sent');
    await c.fixture.actions.insert(sync); const adapter = c.ZT.adapters.claude(); assert((await adapter.send(sync.draft)).ok, 'manual send failed'); await wait(700);
    assert(!c.fixture.view.queue.items.has(sync.call.id), 'manual sync stuck pending');
  });
  await check('Handoff includes latest shared facts rather than only source chat history', async () => {
    await a.fixture.actions.handoff(); assert(a.fixture.copiedText.includes('manual-new.js'), 'Handoff missed newest workspace facts'); assert(a.fixture.copiedText.length <= 6200, 'Handoff exceeds budget');
  });
  await check('final assistant summary is checkpointed once without a self-sync loop', async () => {
    a.dispatchEvent(new a.Event('focus')); await wait(2000);
    const before = a.fixture.sends;
    a.fixture.addUser('finish current milestone'); a.fixture.addAssistantText('Implemented current milestone. Decision: keep existing API. Next: run validation.');
    await wait(2900);
    assert(window.fixtureSharedProgress.checkpoint?.summary.includes('current milestone'), 'final summary not checkpointed');
    const revision = window.fixtureSharedProgress.cursor.revision;
    a.dispatchEvent(new a.Event('focus')); await wait(1800);
    assert(a.fixture.sends === before && window.fixtureSharedProgress.cursor.revision === revision, 'own report caused sync/report loop');
  });
  await check('skipping a sync never marks stale context as acknowledged; work re-offers synchronization', async () => {
    c.dispatchEvent(new c.Event('focus')); await wait(1000);
    const sync = [...c.fixture.view.queue.items.values()].find(item => item.syncProgress); assert(sync, 'new summary sync missing');
    c.fixture.actions.skip(sync);
    c.fixture.addUser('resume after skipping notice'); c.fixture.addAssistant({ id: 'after_skip', tool: 'list_files', args: {} }); await wait(1800);
    const item = c.fixture.view.queue.items.get('after_skip'); assert(item, 'manual request missing');
    const before = c.fixture.executions; await c.fixture.actions.run(item); await wait(200);
    assert(c.fixture.executions === before, 'skipped context allowed stale execution');
    assert([...c.fixture.view.queue.items.values()].some(value => value.syncProgress), 'sync was permanently lost after skip');
  });
  document.body.dataset.result = failed ? 'fail' : 'pass'; document.title = `${failed ? 'FAIL' : 'PASS'} progress sync`;
})();
