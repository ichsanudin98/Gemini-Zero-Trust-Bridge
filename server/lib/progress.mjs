import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const ownerOf = context => ({ provider: context.provider, conversationId: context.conversationId });
const sameOwner = (a, b) => a?.provider === b?.provider && a?.conversationId === b?.conversationId;
export const sameCursor = (a, b) => a?.epoch === b?.epoch && a?.revision === b?.revision;
const bounded = (value, max) => { if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error('Ringkasan progres tidak valid atau terlalu panjang.'); return value.trim(); };

// One live server owns a workspace journal. State is outside the repository.
export function workspaceProgress(workspaceId, { directory = path.join(os.homedir(), '.local', 'state', 'zero-trust-bridge'), owner = crypto.randomUUID() } = {}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync(directory), file = path.join(root, `${workspaceId}.json`), lock = `${file}.lock`;
  function readFile(target) {
    const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try { const stat = fs.fstatSync(fd); if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) throw new Error('Jurnal progres tidak aman atau terlalu besar.'); return JSON.parse(fs.readFileSync(fd, 'utf8')); }
    finally { fs.closeSync(fd); }
  }
  let held = false;
  try {
    if (fs.existsSync(lock)) {
      const prior = readFile(lock);
      if (!Number.isInteger(prior.pid) || prior.pid < 1) throw new Error('Lock progres tidak valid.');
      let alive = true; try { process.kill(prior.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; else throw error; }
      if (alive) throw new Error('Workspace ini sudah memiliki server bridge aktif. Gunakan koneksi server tersebut.');
      fs.unlinkSync(lock);
    }
    const fd = fs.openSync(lock, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, owner })); } finally { fs.closeSync(fd); }
    held = true;
  } catch (error) { throw new Error(`Penyimpanan progres belum siap: ${error.code ? 'periksa direktori state lokal.' : error.message}`); }
  const empty = () => ({ version: 1, workspaceId, epoch: crypto.randomUUID(), revision: 0, floor: 0, checkpoint: null, events: [] });
  let state;
  function save(next) {
    if (!held || fs.realpathSync(directory) !== root) throw new Error('Sumber jurnal progres berubah.');
    if (fs.existsSync(file) && (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).nlink !== 1)) throw new Error('Jurnal progres tidak aman.');
    const temp = `${file}.${crypto.randomUUID()}.tmp`, fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(temp, file); } catch (error) { fs.rmSync(temp, { force: true }); throw error; }
    state = next;
  }
  const close = () => {
    if (!held) return;
    try { const current = readFile(lock); if (current.owner === owner) fs.unlinkSync(lock); } finally { held = false; }
  };
  try {
    state = fs.existsSync(file) ? readFile(file) : empty();
    if (state.version !== 1 || state.workspaceId !== workspaceId || typeof state.epoch !== 'string' || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.events)) throw new Error('Jurnal progres tidak valid.');
    // A server crash must not imply that its last in-flight command completed.
    if (state.events.some(event => event.status === 'running')) save({ ...state, revision: state.revision + 1,
      events: state.events.map(event => event.status === 'running' ? { ...event, status: 'uncertain', revision: state.revision + 1 } : event) });
  } catch (error) { close(); throw error; }
  const cursor = () => ({ epoch: state.epoch, revision: state.revision });
  function snapshot(since, context) {
    const comparable = since?.epoch === state.epoch && Number.isSafeInteger(since.revision) && since.revision >= 0 && since.revision <= state.revision;
    const after = comparable ? since.revision : 0;
    const events = state.events.filter(event => event.revision > after);
    const gap = !comparable || after < (state.floor || 0);
    const checkpointNew = state.checkpoint && state.checkpoint.revision > after;
    const foreign = gap || events.some(event => !sameOwner(event.author, context)) || (checkpointNew && !sameOwner(state.checkpoint.author, context));
    return { cursor: cursor(), changed: !sameCursor(since, cursor()), foreign: Boolean(foreign), gap: Boolean(gap),
      checkpoint: state.checkpoint, events: events.slice(-15), omitted: Math.max(0, events.length - 15) };
  }
  function record(context, fields) {
    const revision = state.revision + 1;
    const event = { ...fields, author: ownerOf(context), revision, time: new Date().toISOString() };
    const events = [...state.events, event];
    const discarded = events.slice(0, Math.max(0, events.length - 60));
    save({ ...state, revision, floor: Math.max(state.floor || 0, ...discarded.map(value => value.revision)), events: events.slice(-60) });
    return cursor();
  }
  function finish(context, requestId, fields) {
    const revision = state.revision + 1;
    save({ ...state, revision, events: state.events.map(event => event.requestId === requestId && sameOwner(event.author, context)
      ? { ...event, ...fields, revision, time: new Date().toISOString() } : event).slice(-60) });
    return cursor();
  }
  function update(context, args) {
    if (!sameCursor(args.baseCursor, cursor())) return { ok: false, needsSync: true, error: 'Progres workspace berubah. Baca progres terbaru sebelum memperbarui ringkasan.', progress: snapshot(args.baseCursor, context) };
    const summary = bounded(args.summary, 1800), goal = bounded(args.goal ?? state.checkpoint?.goal ?? '', 500);
    const list = key => { const values = args[key] ?? state.checkpoint?.[key] ?? []; if (!Array.isArray(values) || values.length > 8) throw new Error('Daftar progres maksimum 8 butir.'); return values.map(value => bounded(value, 240)); };
    const revision = state.revision + 1;
    const checkpoint = { summary, goal, decisions: list('decisions'), next: list('next'), author: ownerOf(context), revision, time: new Date().toISOString(), reported: true };
    save({ ...state, revision, checkpoint });
    return { ok: true, output: `Progres bersama disimpan pada revisi ${revision}.`, progressCursor: cursor() };
  }
  return { cursor, snapshot, record, finish, update, close, sameOwner };
}
