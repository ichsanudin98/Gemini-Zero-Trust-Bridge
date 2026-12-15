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
    const change = async (id, value) => { if (id === 'workMode') { if (value === 'custom') $('customPolicy').open = true; else node.contentDocument.querySelector(`[data-mode=${value}]`).click(); await wait(); return; } const el = $(id); if (el.type === 'checkbox') el.checked = value; else el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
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
    assert(f.w.getComputedStyle(f.doc.body).fontFamily.includes('ZT Plex Sans'), 'local stylesheet not applied');
    assert(f.doc.body.getBoundingClientRect().height <= 600, 'default popup exceeds browser height');
    assert(!f.$('connectPanel').open && !f.$('advanced').open && !f.$('accessSection').open, 'technical sections open by default');
    assert(f.w.ZT.policyMode(f.w.popupFixture.state.autoPolicy) === 'manual' && f.$('maxSteps').value === '0', 'default mode/limit wrong');
    assert(f.$('loopStatus').textContent.includes('Siap'), 'loop status missing');
  });
  await check('mode presets grant exact behavior without a step cap', async () => {
    const button = f.doc.querySelector('[data-mode=read]'); button.focus(); button.click(); await wait(); assert(f.doc.activeElement === button, 'save lost keyboard focus'); assert(button.getAttribute('aria-pressed') === 'true', 'visible preset not selected'); let p = f.w.popupFixture.state.autoPolicy;
    assert(p.autoRead && !p.autoEdit && p.autoInsert && p.autoSend && p.maxSteps === 0, 'read preset wrong');
    await f.change('workMode', 'edit'); p = f.w.popupFixture.state.autoPolicy; assert(p.autoRead && p.autoEdit && p.autoTasks && p.autoSend, 'edit preset wrong');
    f.doc.querySelector('[data-mode=manual]').click(); await wait(); p = f.w.popupFixture.state.autoPolicy; assert(!p.autoRead && !p.autoEdit && p.autoInsert && !p.autoSend, 'manual preset wrong');
  });
  await check('custom controls preserve dependencies and optional finite limits', async () => {
    await f.change('workMode', 'custom'); assert(f.$('customPolicy').open, 'custom section closed');
    await f.change('autoTasks', true); assert(f.w.popupFixture.state.autoPolicy.autoTasks, 'routine permission missing');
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
    assert(!f.$('resetAccess').hidden, 'resetAccess should be visible when toolchains enabled');
    await f.change('allowGitWrite', true); assert(f.w.popupFixture.state.sessions[43110].toolchains.length === 2, 'git setting dropped toolchains');
    f.$('resetAccess').click(); await wait();
    assert(f.w.popupFixture.state.sessions[43110].toolchains.length === 0 && !f.w.popupFixture.state.sessions[43110].allowGitWrite, 'resetAccess did not clear permissions');
    assert(f.$('resetAccess').hidden, 'resetAccess should hide when back to strict');
    await f.change('terminalEnabled', true); input('node').checked = true; input('node').dispatchEvent(new Event('change')); await wait();
    await f.change('terminalEnabled', false); assert(f.w.popupFixture.state.sessions[43110].toolchains.length === 0, 'terminal not revoked');
  });
  await check('failed saves restore actual permissions and show a useful error', async () => {
    f.w.popupFixture.fail('Server offline. Coba hubungkan ulang.');
    const previous = f.w.ZT.policyMode(f.w.popupFixture.state.autoPolicy); await f.change('workMode', 'read');
    assert(f.w.ZT.policyMode(f.w.popupFixture.state.autoPolicy) === previous, 'failed save left false selected state');
    assert(!f.$('feedback').hidden && f.$('feedback').textContent.includes('offline'), 'error missing');
    assert(!f.doc.querySelector('[data-mode=manual]').disabled, 'controls remained locked'); f.w.popupFixture.fail(null);
  });
  await check('disconnect and bind reset the mode to manual', async () => {
    await f.change('workMode', 'edit'); f.$('unbind').click(); await wait(); assert(f.$('workSection').hidden, 'unbind kept mode visible');
    await f.change('tabWorkspaceSelect', '43110'); assert(f.w.ZT.policyMode(f.w.popupFixture.state.autoPolicy) === 'manual', 'bind did not reset mode');
  });
  await check('empty state opens connection form; connect hides it and clears token', async () => {
    const e = await frame('empty'); assert(e.$('connectPanel').open, 'empty connection form closed');
    assert(e.$('connectPanel').compareDocumentPosition(e.$('advanced')) & 4, 'connectPanel must appear above advanced');
    assert(!e.$('onboardingSteps').hidden && e.$('stepLimitGroup').hidden && e.$('savedSessionsGroup').hidden, 'irrelevant controls visible in empty state');
    e.$('token').value = 'b'.repeat(64); e.$('connectForm').dispatchEvent(new Event('submit', { cancelable: true })); await new Promise(resolve => setTimeout(resolve, 160));
    assert(!e.$('connectPanel').open && !e.$('token').value, 'connected form/token not cleared');
    assert(!e.$('workSection').hidden && e.w.ZT.policyMode(e.w.popupFixture.state.autoPolicy) === 'manual', 'connected mode missing');
    assert(e.$('onboardingSteps').hidden && !e.$('stepLimitGroup').hidden && !e.$('savedSessionsGroup').hidden, 'connected advanced controls missing');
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
    let e = await frame('offline'); assert(e.doc.querySelector('[data-mode=manual]').disabled && e.$('accessControls').disabled, 'offline controls active');
    e = await frame('legacy'); assert(e.$('terminalEnabled').disabled && e.$('accessHint').textContent.includes('Restart server'), 'legacy server hint missing');
  });
  await check('narrow layouts and enlarged text retain controls without horizontal scroll', async () => {
    const e = await frame(), frameNode = document.querySelector('iframe'); frameNode.style.width = '320px';
    e.$('accessSection').open = true; await e.change('terminalEnabled', true); e.$('advanced').open = true;
    e.doc.documentElement.style.fontSize = '20px';
    assert(e.doc.documentElement.scrollWidth <= e.doc.documentElement.clientWidth, 'horizontal overflow at narrow enlarged layout');
    const button = e.doc.querySelector('[data-mode=manual]'); button.focus(); assert(e.doc.activeElement === button, 'mode not keyboard focusable');
  });
  await check('forget all reveals onboarding without touching project files', async () => {
    const e = await frame(); e.$('wipeAll').click(); await wait();
    assert(e.$('connectPanel').open && e.$('workSection').hidden, 'forget did not restore onboarding');
    assert(e.w.popupFixture.calls.at(-2).type === 'WIPE_SESSION', 'unexpected operation');
  });
  await check('one-paste pairing extracts the port, clears secrets and rejects malformed codes', async () => {
    const e = await frame('empty'), code = `ztbridge:v1:43222:${'b'.repeat(64)}`;
    e.$('connectionCode').value = code; e.$('connectionCode').dispatchEvent(new Event('input'));
    assert(e.$('connectionHint').textContent.includes('43222'), 'port preview missing');
    e.$('connectForm').dispatchEvent(new Event('submit', { cancelable: true })); await wait(); await wait();
    const call = e.w.popupFixture.calls.find(c => c.type === 'CONNECT_SESSION');
    assert(call.port === 43222 && call.token === 'b'.repeat(64), 'pairing data not parsed');
    assert(!e.$('connectionCode').value && !e.$('token').value, 'credentials retained after connect');
    const bad = await frame('empty'); bad.$('connectionCode').value = 'https://untrusted.test/';
    bad.$('connectForm').dispatchEvent(new Event('submit', { cancelable: true })); await wait();
    assert(!bad.w.popupFixture.calls.some(c => c.type === 'CONNECT_SESSION'), 'invalid code dispatched');
    assert(!bad.$('feedback').hidden, 'pairing error missing');
  });
  await check('appearance survives reopening without restoring permissions or credentials', async () => {
    let e = await frame(); e.$('advanced').open = true; e.$('accessSection').open = true; await e.change('attentionChime', true); await wait();
    await e.change('workMode', 'edit');
    e = await frame();
    assert(e.$('advanced').open && e.$('accessSection').open && e.$('attentionChime').checked, 'appearance not restored');
    assert(e.w.ZT.policyMode(e.w.popupFixture.state.autoPolicy) === 'manual', 'appearance granted permissions');
    const saved = JSON.stringify(window.popupAppearanceFixture);
    assert(!saved.includes('token') && !saved.includes('autoRead') && !saved.includes('autoSend'), 'appearance contains security state');
  });
  await check('commandTimeout change updates server config without clearing toolchains and stopServer dispatches STOP_NATIVE', async () => {
    const e = await frame();
    e.$('accessSection').open = true; await e.change('terminalEnabled', true);
    const nodeChain = e.doc.querySelector('[data-toolchain="node"]'); nodeChain.checked = true; nodeChain.dispatchEvent(new Event('change')); await wait();
    const rustChain = e.doc.querySelector('[data-toolchain="rust"]'); rustChain.checked = true; rustChain.dispatchEvent(new Event('change')); await wait();
    assert(e.w.popupFixture.state.sessions[43110].toolchains.join(',') === 'node,rust', 'rust toolchain did not combine');
    e.$('advanced').open = true;
    await e.change('commandTimeout', '60000');
    const cfgCall = e.w.popupFixture.calls.filter(c => c.type === 'UPDATE_CONFIG').at(-1);
    assert(cfgCall?.commandTimeout === 60000, 'commandTimeout UPDATE_CONFIG missing');
    assert(e.w.popupFixture.state.sessions[43110].toolchains.join(',') === 'node,rust', 'commandTimeout update dropped toolchains');
    assert(e.$('policyInfo').textContent.includes('Timeout: 60 dtk'), 'policyInfo timeout display missing');
    e.$('stopServer').click(); await wait();
    assert(e.w.popupFixture.calls.some(c => c.type === 'STOP_NATIVE' && c.port === 43110), 'STOP_NATIVE not dispatched');
    assert(e.$('connectPanel').open && e.$('workSection').hidden, 'stopServer did not reset UI to disconnected');
  });
  await check('native check button pings launcher and nativeLaunch saves recent workspaces and forwards dockerImage', async () => {
    const e = await frame('empty');
    e.$('checkNative').click(); await wait();
    assert(!e.$('nativeStatus').hidden && e.$('nativeStatus').textContent.includes('2.8.0'), 'native ping status missing');
    e.$('nativeWorkspace').value = '/tmp/proj-rust';
    e.$('nativeDocker').value = 'rust:1.80-slim';
    e.$('nativeLaunch').click(); await wait();
    const launch = e.w.popupFixture.calls.find(c => c.type === 'LAUNCH_NATIVE');
    assert(launch && launch.workspacePath === '/tmp/proj-rust' && launch.dockerImage === 'rust:1.80-slim', 'nativeLaunch missing dockerImage or path');
    assert([...e.$('recentWorkspaces').options].some(o => o.value === '/tmp/proj-rust'), 'recentWorkspaces datalist not populated');
  });
  document.title = `${failed ? 'FAIL' : 'PASS'}: ${passed} popup checks`; output.className = failed ? 'fail' : 'pass'; document.body.dataset.result = failed ? 'fail' : 'pass';
})();
