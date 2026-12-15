import path from 'node:path';

const JS_LIKE = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.svelte', '.vue']);
const C_LIKE = new Set(['.java', '.kt', '.kts', '.dart', '.cs', '.php', '.swift', '.scala', '.c', '.cc', '.cpp', '.h', '.hpp']);
const SH_LIKE = new Set(['.sh', '.bash', '.zsh']);
const JS_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'else', 'do', 'try', 'throw', 'typeof', 'await', 'new']);

export function extractOutline(text, filePath = '') {
  const ext = path.extname(String(filePath)).toLowerCase();
  const lines = String(text || '').split(/\r?\n/);
  const items = [];
  let jsonKeyIndent = null;
  const push = (line, kind, name) => {
    const clean = String(name || '').trim().slice(0, 80);
    if (clean) items.push({ line, kind, name: clean });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;

    if (ext === '.md' || ext === '.mdx' || ext === '.markdown') {
      const m = /^(#{1,4})\s+(.+?)\s*$/.exec(trimmed);
      if (m) push(i + 1, `h${m[1].length}`, m[2]);
      continue;
    }

    if (SH_LIKE.has(ext)) {
      if (trimmed.startsWith('#')) continue;
      const fn = /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{?$/.exec(trimmed)
        || /^function\s+([A-Za-z_][\w-]*)\b/.exec(trimmed);
      if (fn) push(i + 1, 'fn', fn[1]);
      continue;
    }

    if (ext === '.sql') {
      if (trimmed.startsWith('--') || trimmed.startsWith('#')) continue;
      const ddl = /^create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+|unique\s+)?(table|view|materialized\s+view|function|procedure|index|trigger|type)\s+(?:if\s+not\s+exists\s+)?(["`\w.]+)/i.exec(trimmed);
      if (ddl) push(i + 1, ddl[1].toLowerCase().replace(/\s+/g, '_'), ddl[2].replace(/["`]/g, ''));
      continue;
    }

    if (ext === '.toml') {
      if (trimmed.startsWith('#')) continue;
      const sec = /^\[{1,2}([^[\]]+)\]{1,2}/.exec(trimmed);
      if (sec) push(i + 1, 'section', sec[1]);
      continue;
    }

    if (ext === '.yaml' || ext === '.yml') {
      if (trimmed.startsWith('#') || /^\s/.test(raw)) continue;
      const key = /^([A-Za-z_][\w.-]*):(?:\s|$)/.exec(raw);
      if (key) push(i + 1, 'key', key[1]);
      continue;
    }

    if (ext === '.json') {
      const indent = raw.length - raw.trimStart().length;
      const key = /^"([^"\\]{1,80})"\s*:/.exec(trimmed);
      if (key && indent > 0) {
        if (jsonKeyIndent === null) jsonKeyIndent = indent;
        if (indent === jsonKeyIndent) push(i + 1, 'key', key[1]);
      }
      continue;
    }

    if (ext === '.py' || ext === '.pyi') {
      if (trimmed.startsWith('#')) continue;
      const fn = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed);
      if (fn) { push(i + 1, 'def', fn[1]); continue; }
      const cls = /^class\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (cls) push(i + 1, 'class', cls[1]);
      continue;
    }

    if (ext === '.go') {
      const fn = /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_]\w*)\s*\(/.exec(trimmed);
      if (fn) { push(i + 1, 'func', fn[1]); continue; }
      const tp = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(trimmed);
      if (tp) push(i + 1, tp[2], tp[1]);
      continue;
    }

    if (ext === '.rs') {
      const fn = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (fn) { push(i + 1, 'fn', fn[1]); continue; }
      const ty = /^(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|impl)\s+([A-Za-z_][\w<>: ]*)/.exec(trimmed);
      if (ty) push(i + 1, ty[1], ty[2].replace(/\s*\{.*$/, ''));
      continue;
    }

    if (JS_LIKE.has(ext) || !ext) {
      const fn = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)\s*[<(]/.exec(trimmed);
      if (fn) { push(i + 1, 'fn', fn[1]); continue; }
      const cls = /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
      if (cls) { push(i + 1, 'class', cls[1]); continue; }
      const tsType = /^(?:export\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
      if (tsType) { push(i + 1, tsType[1], tsType[2]); continue; }
      const arrow = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(trimmed)
        || /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/.exec(trimmed)
        || /^([A-Za-z_$][\w$.]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(trimmed);
      if (arrow) { push(i + 1, 'fn', arrow[1]); continue; }
      const method = /^(?:(?:public|private|protected|static|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[\w$<>\[\]| &]+)?\s*\{/.exec(trimmed);
      if (method && !JS_KEYWORDS.has(method[1])) push(i + 1, 'method', method[1]);
      continue;
    }

    if (C_LIKE.has(ext)) {
      const cls = /^(?:(?:public|private|protected|internal|abstract|final|sealed|open|data|static)\s+)*(class|interface|enum|struct|mixin|extension)\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (cls) { push(i + 1, cls[1], cls[2]); continue; }
      const kt = /^(?:(?:public|private|protected|internal|override|suspend|inline)\s+)*fun\s+(?:<[^>]+>\s*)?([A-Za-z_]\w*)\s*\(/.exec(trimmed);
      if (kt) { push(i + 1, 'fun', kt[1]); continue; }
      const fn = /^(?:(?:public|private|protected|static|final|override|async|virtual|inline|extern)\s+)*(?:[\w<>[\]?*]+\s+)+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:throws\s+[\w,\s]+)?\{?$/.exec(trimmed);
      if (fn && !JS_KEYWORDS.has(fn[1])) push(i + 1, 'fn', fn[1]);
    }
  }
  return items.map(item => `L${item.line}: ${item.kind} ${item.name}`);
}
