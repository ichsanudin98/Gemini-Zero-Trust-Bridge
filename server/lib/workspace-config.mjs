import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { TOOLCHAINS, PROFILE_CHAINS } from './commands.mjs';

export const DEFAULT_CONFIG_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function profileForChains(toolchains) {
  return Object.keys(PROFILE_CHAINS).find(key => JSON.stringify(PROFILE_CHAINS[key]) === JSON.stringify(toolchains)) || 'custom';
}

export function workspaceConfig(workspaceId, { directory = path.join(os.homedir(), '.local', 'state', 'zero-trust-bridge'), ttlMs = DEFAULT_CONFIG_TTL_MS } = {}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync(directory);
  const file = path.join(root, `${workspaceId}.config.json`);

  function ensureSafePath() {
    if (fs.realpathSync(directory) !== root) throw new Error('Direktori konfigurasi workspace berubah.');
    if (fs.existsSync(file) && (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).nlink !== 1)) {
      throw new Error('File konfigurasi workspace tidak aman.');
    }
  }

  function clear() {
    if (!fs.existsSync(file)) return;
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || st.nlink !== 1) throw new Error('File konfigurasi workspace tidak aman.');
    fs.unlinkSync(file);
  }

  function load() {
    if (!fs.existsSync(file)) return null;
    ensureSafePath();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let parsed;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024) return null;
      parsed = JSON.parse(fs.readFileSync(fd, 'utf8'));
    } catch {
      return null;
    } finally {
      fs.closeSync(fd);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.version !== 1 || parsed.workspaceId !== workspaceId) return null;
    if (!Number.isFinite(parsed.expiresAt) || parsed.expiresAt <= Date.now()) {
      try { clear(); } catch { /* ignore */ }
      return null;
    }
    if (typeof parsed.allowGitWrite !== 'boolean' || !Array.isArray(parsed.toolchains) || parsed.toolchains.length > Object.keys(TOOLCHAINS).length) return null;
    if (parsed.toolchains.some(name => typeof name !== 'string' || !Object.hasOwn(TOOLCHAINS, name))) return null;
    const validTimeout = parsed.commandTimeout === undefined || (Number.isInteger(parsed.commandTimeout) && parsed.commandTimeout >= 100 && parsed.commandTimeout <= 300000);
    if (!validTimeout) return null;
    const toolchains = [...new Set(parsed.toolchains)];
    return {
      profile: profileForChains(toolchains),
      toolchains,
      allowGitWrite: parsed.allowGitWrite,
      ...(parsed.commandTimeout !== undefined ? { commandTimeout: parsed.commandTimeout } : {}),
      expiresAt: parsed.expiresAt,
    };
  }

  function save({ toolchains, allowGitWrite, commandTimeout = null }) {
    const unique = [...new Set(toolchains)];
    const hasTimeout = Number.isInteger(commandTimeout) && commandTimeout >= 100 && commandTimeout <= 300000;
    if (!unique.length && !allowGitWrite && !hasTimeout) {
      clear();
      return null;
    }
    ensureSafePath();
    const now = Date.now();
    const next = {
      version: 1,
      workspaceId,
      profile: profileForChains(unique),
      toolchains: unique,
      allowGitWrite: Boolean(allowGitWrite),
      ...(hasTimeout ? { commandTimeout } : {}),
      updatedAt: now,
      expiresAt: now + ttlMs,
    };
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(next));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(temp, file);
    } catch (err) {
      fs.rmSync(temp, { force: true });
      throw err;
    }
    return next.expiresAt;
  }

  return { load, save, clear, file };
}
