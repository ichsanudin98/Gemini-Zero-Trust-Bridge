import path from 'node:path';
import { hash } from './workspace.mjs';
import { extractOutline } from './outline.mjs';

export const clip = (text) => text.length <= 14000 ? text : `${text.slice(0, 4200)}\n... [OUTPUT DIPOTONG; persempit query atau baca per baris] ...\n${text.slice(-9800)}`;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

export function pageBounds(args, fallback, maximum) {
  const limit = args.limit ?? fallback, offset = args.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum || !Number.isInteger(offset) || offset < 0 || offset > 1000) {
    throw new Error(`limit harus 1-${maximum}, offset 0-1000 (integer). Persempit dir/query untuk hasil lebih jauh.`);
  }
  return { limit, offset };
}

export function resultPage(items, bounds, scanLimited) {
  const { offset, limit } = bounds, selected = [];
  let length = 0;
  for (const item of items.slice(offset, offset + limit)) {
    if (selected.length && length + item.length + 1 > 2200) break;
    selected.push(item); length += item.length + 1;
  }
  const next = items.length > offset + selected.length ? offset + selected.length : null;
  const offsetLimited = next !== null && next > 1000;
  const nextOffset = offsetLimited ? null : next;
  return {
    output: selected.join('\n') || '(tidak ada hasil)',
    page: { offset, limit, nextOffset, scanLimited: scanLimited || offsetLimited },
    warning: (scanLimited || offsetLimited) && nextOffset === null ? '\n[Batas pemindaian tercapai; persempit dir/query.]' : '',
  };
}

export function readSingleFile(ws, item) {
  if (!object(item) || typeof item.filePath !== 'string' || !item.filePath) throw new Error('filePath wajib diisi.');
  const target = ws.resolve(item.filePath), text = ws.read(target, 512 * 1024), lines = text.split(/\r?\n/);
  const start = Math.max(1, Math.floor(Number(item.startLine)) || 1);
  const requestedEnd = Math.floor(Number(item.endLine)) || (start + 99);
  const maxEnd = Math.min(lines.length, start + 199, Math.max(start, requestedEnd));
  if (item.numbered !== undefined && typeof item.numbered !== 'boolean') throw new Error('numbered harus boolean.');
  const fileHash = hash(text);
  if (item.knownHash !== undefined && (typeof item.knownHash !== 'string' || !/^[a-f0-9]{64}$/.test(item.knownHash))) {
    throw new Error('knownHash harus SHA256 dari hasil baca sebelumnya.');
  }
  if (item.knownHash === fileHash) {
    return { fileHash, unchanged: true, output: `[${item.filePath} SHA256:${fileHash}]\nTidak berubah. Gunakan isi yang sudah tersedia dalam konteks. Untuk bagian yang belum dibaca, baca tanpa knownHash.` };
  }
  const formattedLines = [];
  let used = 0;
  for (let idx = start - 1; idx < maxEnd; idx++) {
    const formattedLine = item.numbered ? `${idx + 1}: ${lines[idx]}` : lines[idx];
    const addLen = (formattedLines.length ? 1 : 0) + formattedLine.length;
    if (formattedLines.length && used + addLen > 2150) break;
    formattedLines.push(formattedLine);
    used += addLen;
  }
  const actualEnd = Math.min(lines.length, start + Math.max(formattedLines.length, 1) - 1);
  return {
    fileHash,
    unchanged: false,
    output: `[${item.filePath}:${start}-${actualEnd}/${lines.length} SHA256:${fileHash}]\n`
      + formattedLines.join('\n')
      + (actualEnd < lines.length ? `\n[next startLine=${actualEnd + 1}]` : ''),
  };
}

export function runReadTool(ws, tool, args) {
  const extra = {};
  let output = '';
  if (tool === 'list_files') {
    const depth = Math.min(Math.max(Math.floor(Number(args.depth)) || 2, 1), 4);
    const bounds = pageBounds(args, 50, 250);
    const entries = ws.walk(args.dir || '.', { depth, limit: bounds.offset + bounds.limit + 1 });
    const page = resultPage(entries.map(e => e.relative + (e.directory ? '/' : '')), bounds, entries.scanLimited);
    output = page.output + page.warning; extra.page = page.page;
  } else if (tool === 'read_file') {
    const single = readSingleFile(ws, args);
    output = single.output;
    extra.fileHash = single.fileHash;
    if (single.unchanged) extra.unchanged = true;
  } else if (tool === 'read_files') {
    if (!Array.isArray(args.files) || args.files.length < 1 || args.files.length > 10) throw new Error('files harus array 1-10 item.');
    const parts = [], fileHashes = {};
    let totalLen = 0, nextIndex = null;
    for (const [index, item] of args.files.entries()) {
      const single = readSingleFile(ws, item);
      const sep = parts.length ? 2 : 0;
      if (parts.length && totalLen + sep + single.output.length > 2300) { nextIndex = index; break; }
      parts.push(single.output);
      totalLen += sep + single.output.length;
      fileHashes[item.filePath] = single.fileHash;
    }
    extra.fileHashes = fileHashes;
    if (nextIndex !== null) extra.nextIndex = nextIndex;
    output = parts.join('\n\n') + (nextIndex !== null ? `\n\n[nextIndex=${nextIndex}]` : '');
  } else if (tool === 'search_text') {
    if (typeof args.query !== 'string' || args.query.length < 2) throw new Error('Query minimal dua karakter.');
    if (args.caseSensitive !== undefined && typeof args.caseSensitive !== 'boolean') throw new Error('caseSensitive harus boolean.');
    if (args.regex !== undefined && typeof args.regex !== 'boolean') throw new Error('regex harus boolean.');
    let exts = null, excludeDirs = null, matcher = null;
    if (args.extensions !== undefined) {
      if (!Array.isArray(args.extensions) || args.extensions.length < 1 || args.extensions.length > 20
        || args.extensions.some(e => typeof e !== 'string' || !/^\.?[a-zA-Z0-9_-]{1,20}$/.test(e))) {
        throw new Error('extensions harus array 1-20 ekstensi file yang valid.');
      }
      exts = new Set(args.extensions.map(e => (e.startsWith('.') ? e : `.${e}`).toLowerCase()));
    }
    if (args.excludeDirs !== undefined) {
      if (!Array.isArray(args.excludeDirs) || args.excludeDirs.length > 20
        || args.excludeDirs.some(d => typeof d !== 'string' || !d.trim() || d.length > 80 || d.includes('..'))) {
        throw new Error('excludeDirs harus array maksimal 20 nama/awalan direktori yang aman.');
      }
      excludeDirs = args.excludeDirs.map(d => d.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean);
    }
    if (args.regex) {
      if (args.query.length > 120) throw new Error('Pola regex maksimal 120 karakter.');
      if (/\\[1-9]|(?:\(\?[<!=])|\([^)]*[+*][^)]*\)[+*{]/.test(args.query)) {
        throw new Error('Pola regex tidak diizinkan (hindari backreference, lookbehind, atau nested quantifier).');
      }
      let compiled;
      try { compiled = new RegExp(args.query, args.caseSensitive ? '' : 'i'); }
      catch { throw new Error('Pola regex tidak valid.'); }
      matcher = (line) => compiled.test(line);
    }
    const bounds = pageBounds(args, 20, 100), targetCount = bounds.offset + bounds.limit + 1;
    const results = [], query = args.caseSensitive ? args.query : args.query.toLowerCase();
    const entries = ws.walk(args.dir || '.', { depth: 30, limit: 10000 });
    for (const entry of entries) {
      if (entry.directory) continue;
      if (excludeDirs?.length) {
        const segs = entry.relative.split('/');
        if (excludeDirs.some(ex => entry.relative.startsWith(`${ex}/`) || segs.slice(0, -1).includes(ex))) continue;
      }
      if (exts && !exts.has(path.extname(entry.relative).toLowerCase())) continue;
      let text;
      try { text = ws.read(entry.full, 256 * 1024); } catch { continue; }
      if (!matcher) {
        const haystack = args.caseSensitive ? text : text.toLowerCase();
        if (!haystack.includes(query)) continue;
      }
      const lines = text.split(/\r?\n/), needles = matcher || args.caseSensitive ? lines : text.toLowerCase().split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (matcher ? matcher(lines[i]) : needles[i].includes(query)) {
          const trimmed = lines[i].trim();
          results.push(`${entry.relative}:${i + 1}: ${trimmed.slice(0, 220)}${trimmed.length > 220 ? '…' : ''}`);
          if (results.length >= targetCount) break;
        }
      }
      if (results.length >= targetCount) break;
    }
    const page = resultPage(results, bounds, entries.scanLimited || entries.length === 10000);
    output = page.output + page.warning; extra.page = page.page;
  } else if (tool === 'file_outline') {
    if (typeof args.filePath !== 'string' || !args.filePath) throw new Error('filePath wajib diisi.');
    const target = ws.resolve(args.filePath), text = ws.read(target, 512 * 1024);
    const fileHash = hash(text);
    const bounds = pageBounds(args, 60, 150);
    const symbols = extractOutline(text, args.filePath);
    const page = resultPage(symbols, bounds, false);
    const totalLines = text.split(/\r?\n/).length;
    output = `[${args.filePath} (${totalLines} baris) SHA256:${fileHash}]\n${symbols.length ? page.output + page.warning : '(tidak ada simbol terdeteksi)'}`;
    extra.fileHash = fileHash; extra.page = page.page;
  } else {
    throw new Error(`Read tool tidak dikenal: ${tool}`);
  }
  return { output, extra };
}
