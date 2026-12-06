(async () => {
  const output = document.getElementById('results'), rows = []; let passed = 0, failed = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function until(fn, message, timeout = 6000) { const deadline = Date.now() + timeout; while (!fn() && Date.now() < deadline) await wait(50); assert(fn(), message); }
  async function check(name, fn) { try { await fn(); rows.push(`PASS ${name}`); passed++; } catch (error) { rows.push(`FAIL ${name}: ${error.message}`); failed++; } output.textContent = `${passed} passed, ${failed} failed\n${rows.join('\n')}`; }
  await Promise.all(['gemini', 'chatgpt', 'claude'].map(async provider => {
    const frame = document.createElement('iframe'); frame.title = `${provider} receipt fixture`; frame.width = 900; frame.height = 650;
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true })); frame.src = `fixtures/${provider}.html`; document.getElementById('frames').append(frame); await loaded;
    const w = frame.contentWindow, doc = frame.contentDocument, adapter = w.ZT.adapters[provider]();
    await until(() => w.fixture.view?.queue.items.has('fixture_read'), 'initial fixture not ready'); w.fixture.actions.clear('pending');
    w.fixture.setPolicy({ autoRead: true, autoEdit: true, autoTasks: true, autoInsert: true, autoSend: true }); await wait(100);
    await w.fixture.actions.pause(); await w.fixture.actions.pause();
    const logged = id => w.fixture.view.logs.some(log => log.call.id === id && log.status === 'SENT');
    await check(`${provider}: applied edit with flattened receipt and detached source enters history automatically`, async () => {
      const sends = w.fixture.sends, executions = w.fixture.executions;
      w.fixture.addUser('apply an edit');
      const source = w.fixture.addAssistant({ id: 'receipt_edit', tool: 'write_file', args: { filePath: 'test.ts', content: 'done', expectedHash: 'missing' } });
      doc.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
        const user = adapter.userNodes().at(-1), full = adapter.userText(user); user.textContent = full.replace(/\n/g, ''); source.remove();
      }, { once: true });
      await until(() => logged('receipt_edit'), 'sent edit stuck outside history');
      assert(w.fixture.sends === sends + 1 && w.fixture.executions === executions + 1 && !w.fixture.view.auto.paused, 'edit replayed or automatic mode stopped');
    });
    await check(`${provider}: typecheck error is sent and the following read runs without approval`, async () => {
      const sends = w.fixture.sends, executions = w.fixture.executions; w.fixture.setCommandError('Exit code: 2\nTS2305: missing export');
      w.fixture.addAssistant({ id: 'receipt_typecheck', tool: 'run_command', args: { command: 'npm', args: ['run', 'typecheck'] } });
      await until(() => logged('receipt_typecheck'), 'typecheck error not delivered'); w.fixture.setCommandError(null);
      w.fixture.addAssistant({ id: 'receipt_read', tool: 'read_file', args: { filePath: 'src/ai/unitGenerator.ts' } });
      await until(() => logged('receipt_read'), 'read requested approval or stalled after command error');
      assert(w.fixture.sends === sends + 2 && w.fixture.executions === executions + 2 && !w.fixture.view.auto.paused, 'command/read sequence replayed or paused');
    });
    await check(`${provider}: late receipt clears Activity and resumes queued read without any interaction or resend`, async () => {
      const sends = w.fixture.sends, executions = w.fixture.executions; w.fixture.setAcceptSend(false);
      w.fixture.addUser('continue with the next edit');
      const source = w.fixture.addAssistant({ id: 'late_edit', tool: 'write_file', args: { filePath: 'late.ts', content: 'done', expectedHash: 'missing' } });
      doc.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
        const editor = adapter.editor(), expected = adapter.userText(editor), user = w.fixture.addUser('Sending…');
        if (editor.tagName === 'TEXTAREA') editor.value = ''; else editor.textContent = ''; source.remove();
        w.fixture.addAssistant({ id: 'late_read', tool: 'read_file', args: { filePath: 'src/schemas/courseBlueprint.ts' } });
        setTimeout(() => { user.textContent = expected.replace(/\n/g, ''); w.fixture.setAcceptSend(true); }, 7500);
      }, { once: true });
      await until(() => w.fixture.view.auto.waiting?.kind === 'receipt', 'did not wait automatically for receipt', 11000);
      assert(!w.fixture.view.auto.paused && w.fixture.executions === executions + 1, 'waiting receipt paused automation or ran next operation early');
      assert(w.fixture.view.queue.items.get('late_read')?.state === 'PENDING', 'new read was incorrectly classified as old/manual');
      assert(w.fixture.shadow.textContent.includes('Menunggu konfirmasi') && !w.fixture.shadow.textContent.includes('Perlu persetujuan'), 'queued read falsely requests approval');
      await until(() => logged('late_edit') && logged('late_read'), 'late receipt did not recover and resume read', 6500);
      assert(w.fixture.sends === sends + 2 && w.fixture.executions === executions + 2 && !w.fixture.view.auto.paused && !w.fixture.view.auto.waiting, 'late recovery duplicated or left stale waiting state');
    });
    await check(`${provider}: reused assistant and user DOM nodes still qualify as a new automatic turn`, async () => {
      const sends = w.fixture.sends, executions = w.fixture.executions;
      const user = adapter.userNodes().at(-1), source = adapter.responseNodes().at(-1);
      // Capture the existing nodes before the provider reuses them for the next turn.
      await w.fixture.actions.pause(); await w.fixture.actions.pause();
      user.textContent = 'A new request in a reused user element';
      source.querySelector('code').textContent = JSON.stringify({ __agent_bridge__: 'v1', id: 'reused_read', tool: 'read_file', args: { filePath: 'reused.ts' } });
      user.after(source);
      await until(() => logged('reused_read'), 'reused DOM turn was misclassified as historical');
      assert(w.fixture.sends === sends + 1 && w.fixture.executions === executions + 1, 'reused turn duplicated');
    });
    frame.remove();
  }));
  document.body.dataset.result = failed ? 'fail' : 'pass'; document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} delivery checks`;
})();
