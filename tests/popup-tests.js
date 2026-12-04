(async () => {
  const output = document.getElementById('results'), results = [];
  let passed = 0, failed = 0;
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const wait = () => new Promise(resolve => setTimeout(resolve, 100));
  async function frame(scenario = '') {
    const node = document.createElement('iframe'); node.title = `Popup ${scenario || 'connected'}`;
    const loaded = new Promise(resolve => node.addEventListener('load', resolve, { once: true }));
    node.src = `/tests/fixtures/popup.html?scenario=${scenario}`; document.getElementById('frames').replaceChildren(node); await loaded; await wait();
    const w = node.contentWindow, $ = id => node.contentDocument.getElementById(id);
    const change = async (id, value) => { const el = $(id); if (el.type === 'checkbox') el.checked = value; else el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
    return { w, $, change, doc: node.contentDocument };
  }
  async function check(name, fn) {
    try { await fn(); results.push(`PASS ${name}`); passed++; }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); failed++; }
    output.textContent = `${passed} passed, ${failed} failed\n${results.join('\n')}`;
  }
  const f = await frame();
  await check('connected popup prioritizes workspace, mode and real loop status', () => {
    assert(f.$('workspaceName').textContent === 'vokabrik', 'workspace missing');
    assert(!f.$('connectPanel').open && !f.$('advanced').open && !f.$('accessSection').open, 'technical sections open by default');
    assert(f.$('workMode').value === 'manual' && f.$('maxSteps').value === '0', 'default mode/limit wrong');
    assert(f.$('loopStatus').textContent.includes('Siap'), 'loop status missing');
  });
  await check('mode presets grant exact behavior without a step cap', async () => {
    f.$('workMode').focus(); await f.change('workMode', 'read'); assert(f.doc.activeElement === f.$('workMode'), 'save lost keyboard focus'); let p = f.w.popupFixture.state.autoPolicy;
    assert(p.autoRead && !p.autoEdit && p.autoInsert && p.autoSend && p.maxSteps === 0, 'read preset wrong');
    await f.change('workMode', 'edit'); p = f.w.popupFixture.state.autoPolicy; assert(p.autoRead && p.autoEdit && p.autoSend, 'edit preset wrong');
    await f.change('workMode', 'manual'); p = f.w.popupFixture.state.autoPolicy; assert(!p.autoRead && !p.autoEdit && p.autoInsert && !p.autoSend, 'manual preset wrong');
  });
  await check('custom controls preserve dependencies and optional finite limits', async () => {
    await f.change('workMode', 'custom'); assert(f.$('customPolicy').open, 'custom section closed');
    await f.change('autoRead', true); await f.change('autoSend', true); assert(f.$('autoInsert').checked, 'send must imply insert');
    await f.change('autoInsert', false); assert(!f.$('autoSend').checked, 'removing insert must disable send');
    await f.change('maxSteps', '10'); await f.change('workMode', 'edit'); assert(f.w.popupFixture.state.autoPolicy.maxSteps === 10, 'preset discarded chosen limit');
    await f.change('maxSteps', '0'); assert(f.w.popupFixture.state.autoPolicy.maxSteps === 0, 'unlimited could not be restored');
  });
  await check('multiple terminal toolchains combine and can be fully revoked', async () => {
    f.$('accessSection').open = true; await f.change('terminalEnabled', true);
    assert(!f.$('toolchainOptions').hidden, 'choices hidden');
    const input = name => f.doc.querySelector(`[data-toolchain="${name}"]`);
    for (const name of ['node', 'python']) { input(name).checked = true; input(name).dispatchEvent(new Event('change')); await wait(); }
    assert(f.w.popupFixture.state.sessions[43110].toolchains.join(',') === 'node,python', 'capabilities did not combine');
    await f.change('allowGitWrite', true); assert(f.w.popupFixture.state.sessions[43110].toolchains.length === 2, 'git setting dropped toolchains');
    await f.change('terminalEnabled', false); assert(f.w.popupFixture.state.sessions[43110].toolchains.length === 0, 'terminal not revoked');
  });
  await check('failed saves restore actual permissions and show a useful error', async () => {
    f.w.popupFixture.fail('Server offline. Coba hubungkan ulang.');
    const previous = f.$('workMode').value; await f.change('workMode', 'read');
    assert(f.$('workMode').value === previous, 'failed save left false selected state');
    assert(!f.$('feedback').hidden && f.$('feedback').textContent.includes('offline'), 'error missing');
    assert(!f.$('workMode').disabled, 'controls remained locked'); f.w.popupFixture.fail(null);
  });
  await check('disconnect and bind reset the mode to manual', async () => {
    await f.change('workMode', 'edit'); f.$('unbind').click(); await wait(); assert(f.$('workSection').hidden, 'unbind kept mode visible');
    await f.change('tabWorkspaceSelect', '43110'); assert(f.$('workMode').value === 'manual', 'bind did not reset mode');
  });
  await check('empty state opens connection form; connect hides it and clears token', async () => {
    const e = await frame('empty'); assert(e.$('connectPanel').open, 'empty connection form closed');
    e.$('token').value = 'b'.repeat(64); e.$('connectForm').dispatchEvent(new Event('submit', { cancelable: true })); await new Promise(resolve => setTimeout(resolve, 160));
    assert(!e.$('connectPanel').open && !e.$('token').value, 'connected form/token not cleared');
    assert(!e.$('workSection').hidden && e.$('workMode').value === 'manual', 'connected mode missing');
  });
  await check('connection failure preserves token and port for correction', async () => {
    const e = await frame('empty'); e.w.popupFixture.fail('Token tidak valid.'); e.$('token').value = 'dummy-token'; e.$('port').value = '43222';
    e.$('connectForm').dispatchEvent(new Event('submit', { cancelable: true })); await wait();
    assert(e.$('connectPanel').open && e.$('token').value === 'dummy-token' && e.$('port').value === '43222', 'connection draft lost');
  });
  await check('paused status is visible and explicit mode change resumes', async () => {
    const e = await frame('paused'); assert(e.$('loopStatus').textContent.includes('Draft belum kosong'), 'pause reason missing');
    await e.change('workMode', 'read'); assert(e.$('loopStatus').textContent.includes('Siap'), 'stale pause after save');
  });
  await check('offline and old servers avoid misleading controls', async () => {
    let e = await frame('offline'); assert(e.$('workMode').disabled && e.$('accessControls').disabled, 'offline controls active');
    e = await frame('legacy'); assert(e.$('terminalEnabled').disabled && e.$('accessHint').textContent.includes('Restart server'), 'legacy server hint missing');
  });
  await check('narrow layouts and enlarged text retain controls without horizontal scroll', async () => {
    const e = await frame(), frameNode = document.querySelector('iframe'); frameNode.style.width = '320px';
    e.$('accessSection').open = true; await e.change('terminalEnabled', true); e.$('advanced').open = true;
    e.doc.documentElement.style.fontSize = '20px';
    assert(e.doc.documentElement.scrollWidth <= e.doc.documentElement.clientWidth, 'horizontal overflow at narrow enlarged layout');
    e.$('workMode').focus(); assert(e.doc.activeElement === e.$('workMode'), 'mode not keyboard focusable');
  });
  await check('forget all reveals onboarding without touching project files', async () => {
    const e = await frame(); e.$('wipeAll').click(); await wait();
    assert(e.$('connectPanel').open && e.$('workSection').hidden, 'forget did not restore onboarding');
    assert(e.w.popupFixture.calls.at(-2).type === 'WIPE_SESSION', 'unexpected operation');
  });
  document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} popup checks`; output.className = failed ? 'fail' : 'pass'; document.body.dataset.result = failed ? 'fail' : 'pass';
})();
