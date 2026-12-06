(async () => {
  const output = document.getElementById('results'), rows = []; let passed = 0, failed = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function until(fn, message, timeout = 6500) { const deadline = Date.now() + timeout; while (!fn() && Date.now() < deadline) await wait(50); assert(fn(), message); }
  async function check(name, fn) { try { await fn(); rows.push(`PASS ${name}`); passed++; } catch (error) { rows.push(`FAIL ${name}: ${error.message}`); failed++; } output.textContent = `${passed} passed, ${failed} failed\n${rows.join('\n')}`; }
  await Promise.all(['gemini', 'chatgpt', 'claude'].map(async provider => {
    const frame = document.createElement('iframe'); frame.title = `${provider} permission fixture`; frame.width = 900; frame.height = 650;
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true })); frame.src = `fixtures/${provider}.html`; document.getElementById('frames').append(frame); await loaded;
    const w = frame.contentWindow;
    await until(() => w.fixture.view?.queue.items.has('fixture_read'), 'initial fixture not ready'); w.fixture.actions.clear('pending');
    const logged = id => w.fixture.view.logs.some(log => log.call.id === id && log.status === 'SENT');
    await check(`${provider}: permission granted before a request automatically reads AGENTS.md without arming or extra clicks`, async () => {
      w.fixture.setPolicy(w.ZT.modePolicy('edit')); await wait(100);
      const sends = w.fixture.sends, executions = w.fixture.executions;
      w.fixture.addUser('start work'); w.fixture.addAssistant({ id: 'permission_before', tool: 'read_file', args: { filePath: 'AGENTS.md' } });
      await until(() => logged('permission_before'), 'already permitted read still requires a click');
      assert(w.fixture.sends === sends + 1 && w.fixture.executions === executions + 1, 'read repeated or did not send');
      assert(!w.fixture.shadow.textContent.includes('Permintaan sebelumnya'), 'hidden turn permission still displayed');
    });
    await check(`${provider}: granting read permission processes an already pending read without a new prompt`, async () => {
      w.fixture.setPolicy(w.ZT.modePolicy('manual')); await wait(100);
      w.fixture.addUser('inspect the project'); w.fixture.addAssistant({ id: 'permission_after', tool: 'read_file', args: { filePath: 'README.md' } });
      await until(() => w.fixture.view.queue.items.has('permission_after'), 'pending read not visible');
      const sends = w.fixture.sends, executions = w.fixture.executions;
      w.fixture.setPolicy(w.ZT.modePolicy('read'));
      await until(() => logged('permission_after'), 'grant did not apply to the pending request');
      assert(w.fixture.sends === sends + 1 && w.fixture.executions === executions + 1, 'pending read duplicated');
    });
    await check(`${provider}: enabling automatic send also delivers pending format feedback without another interaction`, async () => {
      w.fixture.setPolicy(w.ZT.modePolicy('manual')); await wait(100);
      w.fixture.addUser('implement the next change');
      const node = w.fixture.addAssistant({ id: 'pending_format', tool: 'write_file', args: { content: 'raw\nline' } });
      node.querySelector('code').textContent = node.querySelector('code').textContent.replace('\\n', '\n');
      await until(() => [...w.fixture.view.queue.items.values()].some(item => item.formatError), 'format feedback not queued');
      const item = [...w.fixture.view.queue.items.values()].find(item => item.formatError), executions = w.fixture.executions, sends = w.fixture.sends;
      w.fixture.setPolicy(w.ZT.modePolicy('read'));
      await until(() => logged(item.call.id), 'auto-send permission did not apply to pending feedback');
      assert(w.fixture.executions === executions && w.fixture.sends === sends + 1, 'invalid JSON executed or feedback repeated');
    });
    await check(`${provider}: read permission cannot edit; granting edit permission resumes the same pending edit`, async () => {
      const executions = w.fixture.executions;
      w.fixture.addAssistant({ id: 'permission_edit', tool: 'write_file', args: { filePath: 'permission.ts', content: 'done', expectedHash: 'missing' } });
      await until(() => w.fixture.view.queue.items.has('permission_edit'), 'edit not queued'); await wait(700);
      assert(w.fixture.executions === executions && !logged('permission_edit'), 'read permission allowed an edit');
      w.fixture.setPolicy(w.ZT.modePolicy('edit'));
      await until(() => logged('permission_edit'), 'edit grant required another manual approval');
      assert(w.fixture.executions === executions + 1, 'edit duplicated');
    });
    await check(`${provider}: multiple active requests run under the same permissions without a turn flag`, async () => {
      const executions = w.fixture.executions, sends = w.fixture.sends;
      w.fixture.addUser('inspect two files');
      w.fixture.addAssistant({ id: 'permission_batch_a', tool: 'read_file', args: { filePath: 'a.ts' } });
      w.fixture.addAssistant({ id: 'permission_batch_b', tool: 'read_file', args: { filePath: 'b.ts' } });
      await until(() => logged('permission_batch_a') && logged('permission_batch_b'), 'only the last active request ran');
      assert(w.fixture.executions === executions + 2 && w.fixture.sends === sends + 2, 'batch repeated or lost a request');
    });
    await check(`${provider}: history superseded by a new user task is not resurrected as an approval request`, async () => {
      const executions = w.fixture.executions;
      w.fixture.addAssistant({ id: 'permission_superseded', tool: 'write_file', args: { filePath: 'old.ts', content: 'old', expectedHash: 'missing' } });
      w.fixture.addUser('start a different task instead'); await wait(2400);
      assert(w.fixture.executions === executions && !w.fixture.view.queue.items.has('permission_superseded'), 'old task replayed or became a manual blocker');
    });
    await check(`${provider}: existing automatic permissions apply after mount without a trusted-send prerequisite`, async () => {
      const restored = document.createElement('iframe'); restored.title = provider + ' restored automation'; restored.width = 900; restored.height = 650;
      const loaded = new Promise(resolve => restored.addEventListener('load', resolve, { once: true })); restored.src = `fixtures/${provider}.html?visual=1&auto=1`; document.getElementById('frames').append(restored); await loaded;
      try {
        const other = restored.contentWindow;
        await until(() => other.fixture?.view?.logs.some(log => log.call.id === 'fixture_read' && log.status === 'SENT'), 'restored permissions required another interaction');
        assert(other.fixture.executions === 1 && other.fixture.sends === 1, 'restored automation duplicated');
      } finally { restored.remove(); }
    });
    await check(`${provider}: a complete result retained across reload is adopted and sent automatically`, async () => {
      const restored = document.createElement('iframe'); restored.title = provider + ' retained draft'; restored.width = 900; restored.height = 650;
      const loaded = new Promise(resolve => restored.addEventListener('load', resolve, { once: true })); restored.src = `fixtures/${provider}.html?visual=1&auto=1&prefilled-result=1`; document.getElementById('frames').append(restored); await loaded;
      try {
        const other = restored.contentWindow;
        await until(() => other.fixture?.view?.logs.some(log => log.call.id === 'fixture_read' && log.status === 'SENT'), 'retained complete result waited for manual clearing');
        assert(other.fixture.executions === 1 && other.fixture.sends === 1, 'retained result duplicated');
      } finally { restored.remove(); }
    });
    await check(`${provider}: granted permissions survive an editor remount without replaying execution`, async () => {
      const adapter = w.ZT.adapters[provider](), send = frame.contentDocument.querySelector('[aria-label="Send message"]');
      const executions = w.fixture.executions, sends = w.fixture.sends; send.disabled = true;
      try {
        w.fixture.addUser('check editor recovery'); w.fixture.addAssistant({ id: 'permission_remount', tool: 'read_file', args: { filePath: 'AGENTS.md' } });
        await until(() => w.fixture.view.queue.items.get('permission_remount')?.state === 'IN_DRAFT', 'result did not reach draft');
        w.fixture.replaceEditor(); send.disabled = false;
        await until(() => logged('permission_remount'), 'remounted editor blocked permitted work');
        assert(w.fixture.executions === executions + 1 && w.fixture.sends === sends + 1 && !w.fixture.view.auto.paused, 'remount replayed or paused');
      } finally { send.disabled = false; }
    });
    frame.remove();
  }));
  document.body.dataset.result = failed ? 'fail' : 'pass'; document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} permission checks`;
})();
