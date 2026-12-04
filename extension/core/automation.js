globalThis.ZT = globalThis.ZT || {};
ZT.defaultPolicy = () => ({ autoRead: false, autoEdit: false, autoInsert: false, autoSend: false, maxSteps: 5 });
ZT.normalizePolicy = (incoming = {}) => ({ autoRead: Boolean(incoming.autoRead), autoEdit: Boolean(incoming.autoEdit),
  autoInsert: Boolean(incoming.autoInsert || incoming.autoSend), autoSend: Boolean(incoming.autoSend),
  maxSteps: Math.min(30, Math.max(1, Math.floor(Number(incoming.maxSteps)) || 5)) });
ZT.autoEligible = (tool, policy) => ZT.readTools.has(tool) ? Boolean(policy.autoRead) : ZT.editTools.has(tool) ? Boolean(policy.autoEdit) : false;
ZT.Automation = class {
  constructor() { this.steps = 0; this.paused = false; this.busy = false; this.reason = ''; this.pauseKind = ''; }
  pause(reason, kind = 'error') { this.paused = true; this.reason = reason; this.pauseKind = kind; }
  resume() { this.paused = false; this.reason = ''; this.pauseKind = ''; }
  reset() { this.steps = 0; this.resume(); }
  permitted(policy) { if (this.steps >= policy.maxSteps) this.pause('Batas langkah tercapai. Tekan Lanjutkan.', 'limit'); return !this.paused && !this.busy; }
};
