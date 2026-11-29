import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

// --- Parsing argumen CLI ---
function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const PROFILES = {
  strict: ["git", "ls"],
  web: ["git", "ls", "npm", "npx", "node"],
  mobile: ["git", "ls", "./gradlew"],
  go: ["git", "ls", "go"],
  python: ["git", "ls", "pytest", "python3"],
};

const RAW_WORKSPACE = getArg("--workspace");
const RAW_EXT_IDS = getArg("--ext-id");
const PORT = Number(getArg("--port", "43110"));
const DOCKER_IMAGE = getArg("--docker", null);

const EXT_IDS = RAW_EXT_IDS
  ? RAW_EXT_IDS.split(",").map((id) => id.trim()).filter(Boolean)
  : [];

if (!RAW_WORKSPACE || EXT_IDS.length === 0) {
  console.error(
    "Usage:\n  node server/server.mjs --workspace <PATH> --ext-id <EXT_ID_1>[,EXT_ID_2] [--port 43110] [--docker node:22-alpine]"
  );
  process.exit(1);
}

for (const id of EXT_IDS) {
  if (!/^[a-z]{32}$/.test(id)) {
    console.warn(`[WARN] Format Extension ID tidak standar: '${id}' (tetap didaftarkan).`);
  }
}

const EXPANDED_WORKSPACE = RAW_WORKSPACE.replace(/^~(?=$|[/\\])/, os.homedir());
const WORKSPACE_ROOT = fs.realpathSync(path.resolve(EXPANDED_WORKSPACE));
const ALLOWED_ORIGINS = new Set(EXT_IDS.map((id) => `chrome-extension://${id}`));
const EXPECTED_HOST = `127.0.0.1:${PORT}`;
const SESSION_TOKEN = crypto.randomBytes(32).toString("hex");
const TOKEN_BUF = Buffer.from(`Bearer ${SESSION_TOKEN}`, "utf8");

// --- State Pengaturan Live (Hanya bisa diubah dari Popup Extension) ---
let currentProfile = "strict";
let allowGitWrite = false; // false = Read-Only; true = boleh add/commit/rm (push tetap diblokir permanen)

// --- Kebijakan Keamanan & Batas Output Anti-Hang ---
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;
let reqTimestamps = [];

const DEFAULT_READ_LINES = 250;
const MAX_READ_LINES = 400;
const MAX_TOOL_OUTPUT_CHARS = 14_000;

const ALLOWED_GIT_BRANCH_FLAGS = new Set([
  "-a", "--all", "-r", "--remotes", "-v", "-vv", "--list", "--show-current",
]);
const BLOCKED_GIT_FLAGS = new Set([
  "-c", "-C", "--config-env", "--exec-path", "--upload-pack",
  "--git-dir", "--work-tree", "--force", "-f", "--no-verify",
]);
const BLOCKED_NODE_ARGS = new Set([
  "-e", "--eval", "-p", "--print", "-r", "--require", "--import", "--loader", "--experimental-loader",
]);

const SENSITIVE_PATTERNS = [
  /^\.git$/i,
  /^\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx)$/i,
  /^id_(rsa|ed25519|ecdsa)$/i,
  /^(credentials|secrets|service-account).*\.json$/i,
];
const IGNORED_SEARCH_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "target", ".gradle"]);

function getAllowedCommands() {
  return new Set(PROFILES[currentProfile]);
}

function getAllowedGitSubcommands() {
  return new Set(
    allowGitWrite
      ? ["status", "diff", "log", "branch", "show", "add", "commit", "rm"]
      : ["status", "diff", "log", "branch", "show"]
  );
}

function audit(level, event, detail = {}) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [${level}] ${event} ${JSON.stringify(detail)}`);
}

function truncateOutput(text, { mode = "head", maxChars = MAX_TOOL_OUTPUT_CHARS } = {}) {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;

  if (mode === "head_tail") {
    const headLen = Math.floor(maxChars * 0.3);
    const tailLen = maxChars - headLen;
    return [
      text.slice(0, headLen),
      `\n... [OUTPUT DIPOTONG: ${omitted.toLocaleString("id-ID")} karakter tengah disembunyikan agar browser tidak hang] ...\n`,
      text.slice(-tailLen),
    ].join("");
  }

  return `${text.slice(0, maxChars)}\n\n... [OUTPUT DIPOTONG: ${omitted.toLocaleString("id-ID")} karakter tersisa. Persempit query atau gunakan startLine/endLine.]`;
}

// --- Path & Symlink Jail ---
function isInsideWorkspace(targetPath) {
  const rel = path.relative(WORKSPACE_ROOT, targetPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function hasSensitiveSegment(targetPath) {
  const rel = path.relative(WORKSPACE_ROOT, targetPath);
  return rel
    .split(path.sep)
    .filter(Boolean)
    .some((seg) => SENSITIVE_PATTERNS.some((re) => re.test(seg)));
}

function resolveSafePath(inputPath = ".", { forWrite = false } = {}) {
  if (typeof inputPath !== "string" || inputPath.includes("\0")) {
    throw new Error("Path tidak valid.");
  }
  const resolved = path.resolve(WORKSPACE_ROOT, inputPath);
  if (!isInsideWorkspace(resolved)) {
    throw new Error("Akses ditolak: path keluar dari workspace.");
  }
  if (hasSensitiveSegment(resolved)) {
    throw new Error("Akses ditolak: path mengandung file/folder sensitif.");
  }

  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved);
    if (!isInsideWorkspace(real) || hasSensitiveSegment(real)) {
      throw new Error("Akses ditolak: symlink mengarah ke luar workspace atau file sensitif.");
    }
    return real;
  }

  if (!forWrite) {
    throw new Error(`Tidak ditemukan: ${inputPath}`);
  }

  let parent = path.dirname(resolved);
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  const realParent = fs.realpathSync(parent);
  if (!isInsideWorkspace(realParent) || hasSensitiveSegment(realParent)) {
    throw new Error("Akses ditolak: direktori induk mengarah ke luar workspace.");
  }
  return resolved;
}

function validateGitPathArgs(cmdArgs) {
  let afterDoubleDash = false;
  for (let i = 1; i < cmdArgs.length; i++) {
    const arg = cmdArgs[i];
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) continue;

    if (arg.startsWith("/") || arg.startsWith("~") || arg.includes("\0")) {
      throw new Error(`Argumen path git tidak diizinkan: '${arg}'`);
    }
    const resolved = path.resolve(WORKSPACE_ROOT, arg);
    if (!isInsideWorkspace(resolved)) {
      throw new Error(`Path git keluar dari workspace: '${arg}'`);
    }
    if (hasSensitiveSegment(resolved)) {
      throw new Error(`Path git menyentuh file sensitif: '${arg}'`);
    }
  }
}

// --- Validasi Perintah CLI ---
function validateAndPrepareCommand(cmd, cmdArgs) {
  const allowedCommands = getAllowedCommands();
  if (!cmd || !allowedCommands.has(cmd)) {
    throw new Error(
      `Perintah '${cmd}' ditolak (profile aktif: ${currentProfile}). Allowlist: ${[...allowedCommands].join(", ")}. Ganti profile di Popup Extension jika diperlukan.`
    );
  }

  if (cmd !== "./gradlew" && (cmd.includes("/") || cmd.includes("\\"))) {
    throw new Error(`Path executable '${cmd}' tidak diizinkan.`);
  }

  if (cmd === "git") {
    const sub = cmdArgs[0];
    const allowedGit = getAllowedGitSubcommands();

    if (sub === "push") {
      throw new Error("Perintah 'git push' diblokir permanen demi keamanan. Lakukan push manual di terminal.");
    }
    if (!sub || !allowedGit.has(sub)) {
      const hint =
        !allowGitWrite && ["add", "commit", "rm"].includes(sub)
          ? " Aktifkan toggle 'Izinkan git add/commit/rm' di Popup Extension jika ingin mengizinkannya."
          : "";
      throw new Error(
        `Sub-perintah 'git ${sub || ""}' ditolak. Git diizinkan saat ini: ${[...allowedGit].join(", ")}.${hint}`
      );
    }

    const hasBlockedFlag = cmdArgs.some(
      (a) =>
        BLOCKED_GIT_FLAGS.has(a) ||
        a.startsWith("-c") ||
        a.startsWith("-C") ||
        a.startsWith("--config") ||
        a.startsWith("--exec-path=") ||
        a.startsWith("--git-dir=") ||
        a.startsWith("--work-tree=")
    );
    if (hasBlockedFlag) {
      throw new Error("Argumen git mengandung flag berbahaya yang diblokir (mis. -f, --force, -c, --no-verify).");
    }
    if (sub === "branch") {
      const extraArgs = cmdArgs.slice(1);
      if (extraArgs.some((a) => !ALLOWED_GIT_BRANCH_FLAGS.has(a))) {
        throw new Error("Perintah 'git branch' hanya diizinkan untuk mode baca (list/show-current).");
      }
    }
    if (sub === "add" || sub === "rm") {
      validateGitPathArgs(cmdArgs);
    }
  }

  if (cmd === "node") {
    const hasEval = cmdArgs.some(
      (a) =>
        BLOCKED_NODE_ARGS.has(a) ||
        a.startsWith("--eval=") ||
        a.startsWith("--print=") ||
        a.startsWith("--require=") ||
        a.startsWith("--import=")
    );
    if (hasEval) {
      throw new Error("Argumen inline eval/require pada 'node' diblokir demi keamanan.");
    }
  }

  if (cmd === "python3" && cmdArgs.some((a) => a === "-c" || a.startsWith("-c"))) {
    throw new Error("Argumen inline '-c' pada 'python3' diblokir demi keamanan.");
  }

  let execBin = cmd;
  if (cmd === "./gradlew") {
    const gradlewPath = resolveSafePath("gradlew");
    if (!fs.statSync(gradlewPath).isFile()) {
      throw new Error("File gradlew tidak valid di root workspace.");
    }
    execBin = DOCKER_IMAGE ? "./gradlew" : gradlewPath;
  }

  return { execBin, execArgs: cmdArgs };
}

// --- Implementasi Tools ---
function executeTool(tool, args = {}) {
  switch (tool) {
    case "list_files": {
      const target = resolveSafePath(args.dir || ".");
      const maxDepth = Math.min(Math.max(Number(args.depth) || 2, 1), 4);
      const results = [];

      function walk(dir, depth) {
        if (depth > maxDepth || results.length >= 250) return;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const e of entries) {
          if (SENSITIVE_PATTERNS.some((re) => re.test(e.name))) continue;
          if (e.isDirectory() && IGNORED_SEARCH_DIRS.has(e.name)) continue;
          const full = path.join(dir, e.name);
          const rel = path.relative(WORKSPACE_ROOT, full);
          results.push(e.isDirectory() ? `${rel}/` : rel);
          if (e.isDirectory()) walk(full, depth + 1);
        }
      }
      walk(target, 1);
      return truncateOutput(results.join("\n") || "(folder kosong)", { mode: "head" });
    }

    case "read_file": {
      const target = resolveSafePath(args.filePath);
      const stat = fs.statSync(target);
      if (!stat.isFile()) throw new Error("Target bukan file.");
      if (stat.size > 512 * 1024) throw new Error("File melebihi batas 512 KB.");

      const rel = path.relative(WORKSPACE_ROOT, target);
      const lines = fs.readFileSync(target, "utf8").split(/\r?\n/);
      const totalLines = lines.length;
      const start = Math.max(Number(args.startLine) || 1, 1);

      if (start > totalLines) {
        return `[File: ${rel} | Total ${totalLines} baris]\nstartLine (${start}) melebihi jumlah baris file.`;
      }

      const requestedEnd = args.endLine ? Number(args.endLine) : start + DEFAULT_READ_LINES - 1;
      const end = Math.min(Math.max(requestedEnd, start), start + MAX_READ_LINES - 1, totalLines);

      const header = `[File: ${rel} | Menampilkan baris ${start}-${end} dari ${totalLines}]`;
      const body = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join("\n");
      const footer =
        end < totalLines
          ? `\n\n[Masih ada ${totalLines - end} baris lagi. Panggil read_file dengan startLine: ${end + 1}, endLine: ${Math.min(end + DEFAULT_READ_LINES, totalLines)} untuk melanjutkan.]`
          : "";

      return truncateOutput(`${header}\n${body}${footer}`, { mode: "head" });
    }

    case "search_text": {
      const query = String(args.query || "");
      if (query.length < 2) throw new Error("Query minimal 2 karakter.");
      const target = resolveSafePath(args.dir || ".");
      const matches = [];

      function scan(dir) {
        if (matches.length >= 100) return;
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (SENSITIVE_PATTERNS.some((re) => re.test(e.name))) continue;
          if (e.isDirectory() && IGNORED_SEARCH_DIRS.has(e.name)) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            scan(full);
          } else if (e.isFile()) {
            const stat = fs.statSync(full);
            if (stat.size > 256 * 1024) continue;
            const text = fs.readFileSync(full, "utf8");
            if (text.includes("\0")) continue;
            const lines = text.split(/\r?\n/);
            lines.forEach((line, idx) => {
              if (matches.length < 100 && line.toLowerCase().includes(query.toLowerCase())) {
                const snippet = line.trim().slice(0, 220);
                matches.push(`${path.relative(WORKSPACE_ROOT, full)}:${idx + 1}: ${snippet}`);
              }
            });
          }
        }
      }
      scan(target);
      return truncateOutput(matches.join("\n") || "(tidak ada kecocokan)", { mode: "head" });
    }

    case "patch_file": {
      const target = resolveSafePath(args.filePath);
      const oldText = String(args.oldText ?? "");
      const newText = String(args.newText ?? "");
      if (!oldText) throw new Error("oldText wajib diisi.");
      const content = fs.readFileSync(target, "utf8");
      const count = content.split(oldText).length - 1;
      if (count === 0) throw new Error("oldText tidak ditemukan di file.");
      if (count > 1) throw new Error(`oldText ditemukan ${count} kali; buat lebih spesifik.`);
      const updated = content.replace(oldText, () => newText);
      fs.writeFileSync(target, updated, "utf8");
      return `Berhasil patch ${path.relative(WORKSPACE_ROOT, target)}`;
    }

    case "write_file": {
      const content = String(args.content ?? "");
      if (Buffer.byteLength(content, "utf8") > 1024 * 1024) {
        throw new Error("Konten melebihi batas 1 MB.");
      }
      const target = resolveSafePath(args.filePath, { forWrite: true });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (!isInsideWorkspace(fs.realpathSync(path.dirname(target)))) {
        throw new Error("Akses ditolak setelah pembuatan direktori.");
      }
      fs.writeFileSync(target, content, "utf8");
      return `Berhasil menulis ${path.relative(WORKSPACE_ROOT, target)}`;
    }

    case "run_command": {
      const cmd = String(args.command || "").trim();
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      let { execBin, execArgs } = validateAndPrepareCommand(cmd, cmdArgs);

      if (DOCKER_IMAGE) {
        execArgs = [
          "run", "--rm",
          "--network=none",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--memory=512m",
          "--cpus=1",
          "-v", `${WORKSPACE_ROOT}:/workspace:rw`,
          "-w", "/workspace",
          DOCKER_IMAGE,
          execBin, ...execArgs,
        ];
        execBin = "docker";
      }

      const res = spawnSync(execBin, execArgs, {
        cwd: WORKSPACE_ROOT,
        shell: false,
        timeout: 30_000,
        maxBuffer: 512 * 1024,
        encoding: "utf8",
      });

      if (res.error) throw res.error;
      const out = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      return truncateOutput(`Exit code: ${res.status}\n${out || "(tanpa output)"}`, { mode: "head_tail" });
    }

    default:
      throw new Error(`Tool tidak dikenal: ${tool}`);
  }
}

// --- Validasi HTTP Zero-Trust ---
function isAuthorized(req) {
  const auth = req.headers["authorization"] || "";
  const authBuf = Buffer.from(auth, "utf8");
  if (authBuf.length !== TOKEN_BUF.length) return false;
  return crypto.timingSafeEqual(authBuf, TOKEN_BUF);
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}

function buildStatusPayload() {
  return {
    ok: true,
    workspace: path.basename(WORKSPACE_ROOT),
    profile: currentProfile,
    allowGitWrite,
    allowedCommands: PROFILES[currentProfile],
    dockerMode: Boolean(DOCKER_IMAGE),
  };
}

const server = http.createServer((req, res) => {
  const now = Date.now();
  reqTimestamps = reqTimestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (reqTimestamps.length >= RATE_LIMIT_MAX) {
    audit("WARN", "RATE_LIMITED");
    return sendJson(res, 429, { ok: false, error: "Terlalu banyak request." });
  }
  reqTimestamps.push(now);

  if (req.headers.host !== EXPECTED_HOST) {
    audit("BLOCK", "INVALID_HOST", { host: req.headers.host });
    return sendJson(res, 403, { ok: false, error: "Invalid Host header." });
  }
  if (!ALLOWED_ORIGINS.has(req.headers.origin)) {
    audit("BLOCK", "INVALID_ORIGIN", { origin: req.headers.origin });
    return sendJson(res, 403, { ok: false, error: "Origin ditolak. Pastikan Extension ID profil ini sudah didaftarkan di --ext-id." });
  }
  if (req.method !== "POST") {
    return sendJson(res, 405, { ok: false, error: "Method tidak diizinkan." });
  }
  if (!isAuthorized(req)) {
    audit("BLOCK", "UNAUTHORIZED");
    return sendJson(res, 401, { ok: false, error: "Token tidak valid." });
  }

  let size = 0;
  const chunks = [];
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on("end", () => {
    if (size > MAX_BODY_BYTES) {
      return sendJson(res, 413, { ok: false, error: "Payload terlalu besar." });
    }

    let body = {};
    try {
      const raw = Buffer.concat(chunks).toString("utf8");
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { ok: false, error: "JSON tidak valid." });
    }

    if (req.url === "/health") {
      return sendJson(res, 200, buildStatusPayload());
    }

    if (req.url === "/config") {
      if (body.profile !== undefined) {
        if (typeof body.profile !== "string" || !Object.hasOwn(PROFILES, body.profile)) {
          return sendJson(res, 400, { ok: false, error: "Profile tidak valid." });
        }
        currentProfile = body.profile;
      }
      if (body.allowGitWrite !== undefined) {
        if (typeof body.allowGitWrite !== "boolean") {
          return sendJson(res, 400, { ok: false, error: "allowGitWrite harus boolean." });
        }
        allowGitWrite = body.allowGitWrite;
      }
      audit("CONFIG", "UPDATED_FROM_POPUP", {
        profile: currentProfile,
        allowGitWrite,
        allowedCommands: PROFILES[currentProfile],
      });
      return sendJson(res, 200, buildStatusPayload());
    }

    if (req.url === "/execute") {
      const { tool, args } = body;
      audit("EXEC", "TOOL_START", { tool, args });
      try {
        const output = executeTool(tool, args);
        audit("EXEC", "TOOL_OK", { tool, outputLen: output.length });
        return sendJson(res, 200, { ok: true, output });
      } catch (err) {
        audit("ERROR", "TOOL_FAIL", { tool, error: err.message });
        return sendJson(res, 200, { ok: false, error: err.message });
      }
    }

    return sendJson(res, 404, { ok: false, error: "Endpoint tidak ditemukan." });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("\n========================================================");
  console.log("  GEMINI ZERO-TRUST LOCAL BRIDGE AKTIF");
  console.log("========================================================");
  console.log(`  Bind       : http://127.0.0.1:${PORT}`);
  console.log(`  Workspace  : ${WORKSPACE_ROOT}`);
  console.log(`  Default    : profile=${currentProfile} | git=READ-ONLY (atur live via Popup)`);
  console.log(`  Ext ID(s)  : ${EXT_IDS.join(", ")}`);
  console.log(`  Docker     : ${DOCKER_IMAGE || "OFF (Host allowlist)"}`);
  console.log(`  Token      : ${SESSION_TOKEN}`);
  console.log("========================================================\n");
});