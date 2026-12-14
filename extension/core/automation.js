globalThis.ZT = globalThis.ZT || {};
ZT.defaultPolicy = () => ({ autoRead: false, autoEdit: false, autoTasks: false, autoInsert: true, autoSend: false, maxSteps: 0 });
ZT.normalizePolicy = (incoming = {}) => ({ autoRead: Boolean(incoming.autoRead), autoEdit: Boolean(incoming.autoEdit), autoTasks: Boolean(incoming.autoTasks),
  autoInsert: Boolean(incoming.autoInsert || incoming.autoSend), autoSend: Boolean(incoming.autoSend),
  maxSteps: Number(incoming.maxSteps) > 0 ? Math.min(30, Math.max(1, Math.floor(Number(incoming.maxSteps)))) : 0 });
ZT.workModes = {
  manual: { label: 'Manual', description: 'Setujui tiap tool. Hasil masuk draft; kamu yang mengirim.', autoRead: false, autoEdit: false, autoTasks: false, autoInsert: true, autoSend: false },
  read: { label: 'Baca otomatis', description: 'Baca, cari, Git baca, dan kirim otomatis. Edit dan build tetap manual.', autoRead: true, autoEdit: false, autoTasks: false, autoInsert: true, autoSend: true },
  edit: { label: 'Baca & edit otomatis', description: 'Baca, edit, dan perintah rutin otomatis. Aksi lain perlu persetujuan.', autoRead: true, autoEdit: true, autoTasks: true, autoInsert: true, autoSend: true },
};
ZT.modePolicy = (mode, maxSteps = 0) => ZT.normalizePolicy({ ...ZT.workModes[mode], maxSteps });
ZT.policyMode = policy => Object.keys(ZT.workModes).find(mode => ['autoRead', 'autoEdit', 'autoTasks', 'autoInsert', 'autoSend'].every(key => Boolean(policy[key]) === ZT.workModes[mode][key])) || 'custom';
ZT.policyLabel = policy => ZT.workModes[ZT.policyMode(policy)]?.label || (['autoRead', 'autoEdit', 'autoTasks', 'autoInsert', 'autoSend'].some(key => policy[key]) ? 'Disesuaikan' : 'Otomatisasi mati');
ZT.offPolicy = () => ZT.normalizePolicy({});
ZT.autoEligible = (incoming, policy, state = {}) => {
  const call = typeof incoming === 'string' ? { tool: incoming } : incoming;
  if (ZT.readTools.has(call?.tool)) return Boolean(policy.autoRead);
  if (call?.tool === 'update_progress') return Boolean(policy.autoEdit);
  if (call?.tool === 'delete_file') return false;
  if (ZT.editTools.has(call?.tool)) return Boolean(policy.autoEdit);
  if (call?.tool !== 'run_command') return false;
  const kind = ZT.commandKind(call);
  if (kind === 'read') return Boolean(policy.autoRead);
  if (kind === 'git-local') return Boolean(policy.autoTasks && state.allowGitWrite);
  const chain = ZT.commandChain(call.args?.command);
  return kind === 'task' && Boolean(policy.autoTasks) && Array.isArray(state.toolchains) && state.toolchains.includes(chain);
};
ZT.Automation = class {
  constructor() { this.steps = 0; this.paused = false; this.busy = false; this.reason = ''; this.pauseKind = ''; this.failures = new Map(); this.waiting = null; }
  pause(reason, kind = 'error') { this.waiting = null; this.paused = true; this.reason = reason; this.pauseKind = kind; }
  resume() { this.waiting = null; this.paused = false; this.reason = ''; this.pauseKind = ''; }
  reset() { this.steps = 0; this.failures.clear(); this.resume(); }
  record(call, result) {
    const target = call.tool === 'run_command' ? [call.args.command, ...(call.args.args || [])].join(' ') : call.args.filePath || call.args.dir || '.', key = `${call.tool}:${target}`;
    if (result.ok) {
      if (ZT.editTools.has(call.tool)) this.failures.clear();
      else this.failures.delete(key);
      return '';
    }
    const count = (this.failures.get(key) || 0) + 1;
    this.failures.set(key, count);
    if (this.failures.size > 100) this.failures.delete(this.failures.keys().next().value);
    return count >= 3 ? `${call.tool} gagal 3 kali pada ${target} tanpa kemajuan. Periksa permintaan lalu tekan Lanjutkan.` : '';
  }
  permitted(policy) { if (policy.maxSteps > 0 && this.steps >= policy.maxSteps) this.pause('Batas langkah tercapai. Tekan Lanjutkan.', 'limit'); return !this.paused && !this.busy; }
};
