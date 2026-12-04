globalThis.ZT = globalThis.ZT || {};
ZT.Queue = class {
  constructor() { this.items = new Map(); this.seen = new Map(); this.generation = 0; }
  reset(seen = []) { this.generation++; this.items.clear(); this.seen = new Map(seen); }
  async add(call, context, allowAuto = false) {
    const generation = this.generation;
    const key = call.id, signature = await ZT.fingerprint(call);
    if (generation !== this.generation) return { cancelled: true };
    const previous = this.items.get(key)?.signature || this.seen.get(key);
    if (previous) return { duplicate: true, conflict: previous !== signature };
    const item = { key, call, signature, context: { ...context }, allowAuto, state: 'PENDING', generation: this.generation };
    this.items.set(key, item);
    return { item };
  }
  current(item) { return item.generation === this.generation && this.items.get(item.key) === item; }
  finish(item) { this.items.delete(item.key); this.seen.set(item.key, item.signature); }
};
