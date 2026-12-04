globalThis.ZT = globalThis.ZT || {};
ZT.defaultPolicy = () => ({ autoRead: false, autoEdit: false, autoInsert: true, autoSend: false, maxSteps: 0 });
ZT.normalizePolicy = (incoming = {}) => ({ autoRead: Boolean(incoming.autoRead), autoEdit: Boolean(incoming.autoEdit),
  autoInsert: Boolean(incoming.autoInsert || incoming.autoSend), autoSend: Boolean(incoming.autoSend),
  maxSteps: Number(incoming.maxSteps) > 0 ? Math.min(30, Math.max(1, Math.floor(Number(incoming.maxSteps)))) : 0 });
ZT.workModes = {
  manual: { label: 'Manual', description: 'Setujui tiap tool. Hasil masuk draft; kamu yang mengirim.', autoRead: false, autoEdit: false, autoInsert: true, autoSend: false },
  read: { label: 'Baca otomatis', description: 'Baca, cari, dan kirim hasil otomatis. Edit dan terminal meminta persetujuan.', autoRead: true, autoEdit: false, autoInsert: true, autoSend: true },
  edit: { label: 'Baca & edit otomatis', description: 'Baca, edit, dan kirim hasil otomatis. Terminal meminta persetujuan.', autoRead: true, autoEdit: true, autoInsert: true, autoSend: true },
};
ZT.modePolicy = (mode, maxSteps = 0) => ZT.normalizePolicy({ ...ZT.workModes[mode], maxSteps });
ZT.policyMode = policy => Object.keys(ZT.workModes).find(mode => ['autoRead', 'autoEdit', 'autoInsert', 'autoSend'].every(key => Boolean(policy[key]) === ZT.workModes[mode][key])) || 'custom';
ZT.policyLabel = policy => ZT.workModes[ZT.policyMode(policy)]?.label || (['autoRead', 'autoEdit', 'autoInsert', 'autoSend'].some(key => policy[key]) ? 'Disesuaikan' : 'Otomatisasi mati');
ZT.offPolicy = () => ZT.normalizePolicy({});
ZT.autoEligible = (tool, policy) => ZT.readTools.has(tool) ? Boolean(policy.autoRead) : ZT.editTools.has(tool) ? Boolean(policy.autoEdit) : false;
ZT.Automation = class {
  constructor() { this.steps = 0; this.paused = false; this.busy = false; this.reason = ''; this.pauseKind = ''; this.failures = new Map(); }
  pause(reason, kind = 'error') { this.paused = true; this.reason = reason; this.pauseKind = kind; }
  resume() { this.paused = false; this.reason = ''; this.pauseKind = ''; }
  reset() { this.steps = 0; this.failures.clear(); this.resume(); }
  record(call, result) {
    const target = call.args.filePath || call.args.dir || '.', key = `${call.tool}:${target}`;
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
