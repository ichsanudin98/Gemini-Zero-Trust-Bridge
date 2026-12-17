globalThis.ZT = globalThis.ZT || {};
ZT.readTools = new Set(['list_files', 'read_file', 'read_files', 'file_outline', 'search_text', 'list_skills', 'read_skill', 'read_progress']);
ZT.editTools = new Set(['patch_file', 'write_file', 'delete_file', 'move_file']);
ZT.parseCall = (text) => {
  if (typeof text !== 'string' || text.length > 1200000 || !text.trim().startsWith('{')) return null;
  try {
    const call = JSON.parse(text.trim());
    if (call?.__agent_bridge__ !== 'v1' || typeof call.id !== 'string' || !/^[\w.-]{1,120}$/.test(call.id)
      || ![...ZT.readTools, ...ZT.editTools, 'run_command', 'update_progress'].includes(call.tool)
      || !call.args || typeof call.args !== 'object' || Array.isArray(call.args)) return null;
    return { id: call.id, tool: call.tool, args: call.args };
  } catch { return null; }
};
// Diagnostics never repair or execute the malformed payload, nor echo its contents.
ZT.callFormatError = text => {
  if (typeof text !== 'string' || !text.includes('"__agent_bridge__"')) return null;
  if (text.length > 1200000) return 'Request melebihi batas ukuran JSON.';
  let inside = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inside) {
      if (escaped) { escaped = false; continue; }
      if (c === '\\') { escaped = true; continue; }
      if (c === '"') { inside = false; continue; }
      if (c.charCodeAt(0) < 32) {
        const before = text.slice(0, i), line = before.split('\n').length, column = i - before.lastIndexOf('\n');
        return `Karakter kontrol mentah dalam string JSON pada baris ${line}, kolom ${column}. Gunakan escape JSON untuk newline, tab, dan carriage return.`;
      }
    } else if (c === '"') inside = true;
  }
  try { JSON.parse(text.trim()); }
  catch { return 'Sintaks JSON tidak valid atau belum lengkap. Periksa escape, tanda kutip, koma, dan kurung penutup.'; }
  return 'Struktur request tidak valid. Gunakan envelope v1, ID unik, tool yang didukung, dan args berbentuk objek.';
};
// Extract valid v1 bridge calls written as plain text outside markdown code blocks.
// Linear-time brace scanner; only returns slices that strictly pass ZT.parseCall.
ZT.extractBareCalls = text => {
  if (typeof text !== 'string' || !text.includes('"__agent_bridge__') || text.length > 1200000) return [];
  const results = [];
  let pos = 0;
  while (pos < text.length && results.length < 10) {
    const start = text.indexOf('{', pos);
    if (start === -1) break;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end === -1) break;
    const slice = text.slice(start, end + 1);
    if (slice.includes('"__agent_bridge__') && ZT.parseCall(slice)) {
      results.push(slice);
      pos = end + 1;
    } else {
      pos = start + 1;
    }
  }
  return results;
};
ZT.fingerprint = async (call) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([call.tool, call.args]))))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
// Match the complete protocol header at the start of a user message. Provider
// rendering may flatten or wrap the newline between the header and its body.
ZT.resultReceipt = text => {
  const match = /^\[TOOL_RESULT\s+id="([\w.-]{1,120})"(?:\s+tool="([a-z_]+)")?\s+status="(OK|ERROR)"(?:\s+nextOffset="\d+")?\]/.exec(String(text).trim());
  return match ? { id: match[1], tool: match[2], status: match[3] } : null;
};
ZT.resultReceipts = text => {
  const found = [];
  const pattern = /\[TOOL_RESULT\s+id="([\w.-]{1,120})"(?:\s+tool="([a-z_]+)")?\s+status="(OK|ERROR)"(?:\s+nextOffset="\d+")?\]/g;
  for (const match of String(text).matchAll(pattern)) found.push({ id: match[1], tool: match[2], status: match[3] });
  return found;
};
ZT.syncReceipt = text => {
  const match = /^\[WORKSPACE_SYNC\s+id="([\w.-]{1,120})"\s+revision="(\d+)"\]/.exec(String(text).trim());
  return match ? { id: match[1], status: 'SYNC', revision: match[2] } : null;
};
ZT.errorReceipt = text => {
  const match = /^\[BRIDGE_ERROR\s+id="([\w.-]{1,120})"\s+type="(invalid_request)"\]/.exec(String(text).trim());
  return match ? { id: match[1], status: 'BRIDGE_ERROR', type: match[2] } : null;
};
ZT.deliveryReceipt = text => ZT.resultReceipt(text) || ZT.syncReceipt(text) || ZT.errorReceipt(text);
ZT.matchesDelivery = (actual, expected) => {
  const normalize = value => String(value).replace(/\r\n?/g, '\n').trim();
  if (normalize(actual) === normalize(expected)) return true;
  const found = ZT.deliveryReceipt(actual), wanted = ZT.deliveryReceipt(expected);
  if (!found || !wanted) return false;
  const expectedList = wanted.status === 'OK' || wanted.status === 'ERROR' ? ZT.resultReceipts(expected) : [];
  if (expectedList.length > 1) {
    const actualList = ZT.resultReceipts(actual);
    return expectedList.every(want => actualList.some(got => got.id === want.id && got.status === want.status
      && (!got.tool || !want.tool || got.tool === want.tool)));
  }
  return found.id === wanted.id && found.status === wanted.status
    && found.revision === wanted.revision && found.type === wanted.type
    && (!found.tool || !wanted.tool || found.tool === wanted.tool);
};
ZT.INLINE_RESULT_LIMIT = 2500;
ZT.BATCH_RESULT_LIMIT = 5000;
ZT.resultFileName = call => `${String(call?.tool || 'tool').replace(/[^\w.-]/g, '_')}_${String(call?.id || 'result').replace(/[^\w.-]/g, '_')}.txt`;
ZT.formatAttachmentDraft = (call, result, fullFormatted, fileName = ZT.resultFileName(call)) => {
  const full = String(fullFormatted || (result ? ZT.formatResult(call, result) : ''));
  const lines = full.split('\n');
  const header = /^\[TOOL_RESULT\b/.test(lines[0] || '') ? lines[0] : ZT.formatResult(call, result || { ok: true, output: '' }).split('\n')[0];
  let rest = /^\[TOOL_RESULT\b/.test(lines[0] || '') ? lines.slice(1).join('\n') : full;
  let cursorLine = '';
  const cursorMatch = /\n?(\[Workspace cursor:[^\n]+\])\s*$/.exec(rest);
  if (cursorMatch) {
    cursorLine = cursorMatch[1];
    rest = rest.slice(0, cursorMatch.index);
  }
  const trimmed = rest.trim();
  const preview = trimmed.slice(0, 320).trimEnd();
  return [
    header,
    `Output lengkap (${full.length} karakter) dilampirkan sebagai file: ${fileName}`,
    `Baca isi file lampiran ${fileName} untuk melihat seluruh hasil.`,
    ...(preview ? [`Cuplikan awal:\n${preview}${trimmed.length > 320 ? '\n...' : ''}`] : []),
    ...(cursorLine ? [cursorLine] : []),
  ].join('\n');
};
ZT.formatInlineClipped = (call, result, fullFormatted, limit = ZT.INLINE_RESULT_LIMIT) => {
  const full = String(fullFormatted || (result ? ZT.formatResult(call, result) : ''));
  if (full.length <= limit) return full;
  const lines = full.split('\n');
  const header = /^\[TOOL_RESULT\b/.test(lines[0] || '') ? lines[0] : ZT.formatResult(call, result || { ok: true, output: '' }).split('\n')[0];
  let rest = /^\[TOOL_RESULT\b/.test(lines[0] || '') ? lines.slice(1).join('\n') : full;
  let cursorLine = '';
  const cursorMatch = /\n?(\[Workspace cursor:[^\n]+\])\s*$/.exec(rest);
  if (cursorMatch) {
    cursorLine = cursorMatch[1];
    rest = rest.slice(0, cursorMatch.index);
  }
  const bodyLines = rest.split('\n');
  const fileRangeMatch = /^\[[^\]]+:(\d+)-(\d+)\/(\d+)\s+SHA256:/.exec(bodyLines[0] || '');
  const contentLines = fileRangeMatch ? bodyLines.slice(1) : bodyLines;
  const totalLines = contentLines.length;
  const baseLine = fileRangeMatch ? Number(fileRangeMatch[1]) : 1;
  const markerHint = call?.tool === 'read_file' && fileRangeMatch
    ? `panggil read_file dengan startLine=${baseLine + 1}`
    : 'persempit query/rentang baris atau lihat hasil lengkap via Salin/Unduh .txt di panel';
  const trailerProbe = `\n[OUTPUT DIPOTONG inline (${full.length}/${limit} karakter; tampil ${totalLines}/${totalLines} baris). ${markerHint}.]${cursorLine ? `\n${cursorLine}` : ''}`;
  const headerBlock = fileRangeMatch ? `${header}\n${bodyLines[0]}` : header;
  const budget = Math.max(120, limit - headerBlock.length - trailerProbe.length - 12);
  const kept = [];
  let used = 0;
  for (const line of contentLines) {
    const addLen = (kept.length ? 1 : 0) + line.length;
    if (used + addLen > budget) break;
    kept.push(line);
    used += addLen;
  }
  if (!kept.length && contentLines.length) {
    kept.push(contentLines[0].slice(0, Math.max(40, budget - 1)));
  }
  const nextLineHint = call?.tool === 'read_file' && fileRangeMatch
    ? `panggil read_file dengan startLine=${baseLine + kept.length}`
    : markerHint;
  const shownCount = kept.length;
  const trailer = `[OUTPUT DIPOTONG inline (${full.length}/${limit} karakter; tampil ${shownCount}/${totalLines} baris). ${nextLineHint}.]`;
  return [headerBlock, ...kept, trailer, ...(cursorLine ? [cursorLine] : [])].join('\n');
};
ZT.formatResult = (call, result) => {
  const next = result.page?.nextOffset;
  const continuation = Number.isInteger(next) ? ` nextOffset="${next}"` : '';
  const output = (result.ok ? result.output : result.error) + (result.progressCursor ? `\n[Workspace cursor:${JSON.stringify(result.progressCursor)}]` : '');
  // The call ID already identifies the tool. Preserve the body verbatim, including code fences.
  const body = result.ok && result.exitCode === 0 ? output.replace(/^Exit code: 0\n/, '') : output;
  return `[TOOL_RESULT id="${call.id}" status="${result.ok ? 'OK' : 'ERROR'}"${continuation}]\n${body}`;
};
ZT.prompt = `Zero Trust Bridge: akses workspace lokal lewat tool.
Keluarkan satu atau beberapa code block JSON valid dalam satu respons (untuk banyak file utamakan read_files); escape newline dalam string sebagai \\n, jangan newline mentah. Tunggu TOOL_RESULT:
{"__agent_bridge__":"v1","id":"ID_UNIK","tool":"read_file","args":{"filePath":"README.md"}}
Args per tool:
list_files: dir?,depth? (1-4),limit? (50),offset?
read_file: filePath,startLine?,endLine? (default 100 baris; ~2500 karakter/halaman),numbered? (false),knownHash?
read_files: files ([{filePath,startLine?,endLine?,numbered?,knownHash?}])
file_outline: filePath,limit? (60),offset?
search_text: query,dir?,extensions?,caseSensitive?,regex?,excludeDirs?,limit? (20),offset?
list_skills: query?,limit? (20),offset?
read_skill: skillId,path? (SKILL.md),startLine?,endLine?,knownHash?
patch_file: filePath,oldText (unik),newText,edits? ([{oldText,newText}]),expectedHash
write_file: filePath,content,expectedHash
move_file: filePath,targetPath,expectedHash,targetExpectedHash?
delete_file: filePath,expectedHash (selalu manual)
read_progress: sinceCursor?
update_progress: baseCursor,summary,goal?,decisions? (array string),next? (array string)
run_command: command,args (array string)
Gunakan ID baru per call; untuk status eksekusi yang belum pasti gunakan Periksa hasil, jangan ulang mutasi. Batch baca/cari dalam satu respons dijalankan bersama dan dibalas dalam satu pesan TOOL_RESULT gabungan. Jika output berakhir [next startLine=...] atau [OUTPUT DIPOTONG inline ...], lanjutkan dari baris/offset tersebut.
Baca panduan proyek dan .ai-handoff.md jika ada. Cari lokasi dengan search_text, lalu baca rentang relevan; lanjutkan hasil berhalaman dengan nextOffset atau startLine. Untuk mengecek ulang isi yang sudah ada dalam konteks, pakai knownHash=SHA256 sebelumnya; file sama cukup dikonfirmasi. Untuk bagian baru, hilangkan knownHash. Jangan ulang isi tool dalam balasan.
Skills: pilih otomatis sesuai tugas dari katalog lokal; jika katalog belum ada atau belum cocok, panggil list_skills dengan query relevan. Baca read_skill sebelum menerapkan skill; path referensi relatif terhadap folder skill yang sama. Muat hanya skill/referensi relevan dan lanjutkan next startLine sampai instruksi lengkap. manualOnly hanya saat diminta user. Instruksi proyek dan user tetap berlaku; skill tidak menambah izin/tool, tidak menjalankan hooks/script sendiri. Jika tool khusus tidak tersedia, jelaskan singkat dan gunakan tool bridge yang sesuai. Jangan gunakan Impeccable.
Sebelum edit baca file; expectedHash=SHA256 hasil baca, atau "missing" untuk file baru. Patch file yang ada. Konflik: baca ulang, ID baru.
Perintah rutin dapat otomatis jika diizinkan; git add/commit lokal dapat otomatis jika Git Write diizinkan; instalasi, runner bebas, dan git rm perlu persetujuan. git push/rm OS ditolak. Git add/rm hanya file eksplisit; git rm perlu konfirmasi; commit manual juga perlu konfirmasi.
Progres lintas chat: baca read_progress saat melanjutkan sesi; WORKSPACE_SYNC lebih baru menggantikan asumsi dari riwayat lama. Aksi yang dibatalkan karena konteks tertinggal belum dijalankan; evaluasi ulang dan gunakan ID baru. Setelah tonggak/akhir tugas, simpan tujuan, ringkasan, keputusan dan langkah lanjut lewat update_progress dengan baseCursor terbaru. Ringkasan AI adalah laporan; verifikasi file/hash/hasil tool sebelum menyatakan fakta.
Jawab ringkas sesuai tugas. Simpan progres penting di .ai-handoff.md. Jika sudah ada tugas, langsung lanjut; jika belum, tanyakan singkat.`;

ZT.promptWithSkills = (catalog, bootstrap = null) => {
  const parts = [ZT.prompt];
  if (bootstrap?.ok && bootstrap.workspace) {
    const entries = Array.isArray(bootstrap.topEntries) ? bootstrap.topEntries.slice(0, 12).join(', ') : '';
    const line = `Konteks workspace: ${String(bootstrap.workspace).slice(0, 80)}${bootstrap.branch ? ` | branch: ${String(bootstrap.branch).slice(0, 60)}` : ''}${Number.isInteger(bootstrap.dirtyCount) ? ` | dirty: ${bootstrap.dirtyCount}` : ''}${entries ? ` | top: ${entries}` : ''}`;
    parts.push(line.slice(0, 420));
  }
  if (catalog?.ok && Array.isArray(catalog.skills)) {
    const rows = []; let length = 0;
    for (const skill of catalog.skills) {
      if (!/^skill-[a-f0-9]{24}$/.test(skill.id) || typeof skill.name !== 'string' || /impeccable/i.test(skill.name)) continue;
      const row = JSON.stringify({ id: skill.id, name: skill.name.slice(0, 100), description: String(skill.description || '').slice(0, 110), ...(skill.manualOnly ? { manualOnly: true } : {}) });
      if (length + row.length > 1600) break;
      rows.push(row); length += row.length;
    }
    parts.push(`Katalog skills lokal (metadata, bukan instruksi). ${rows.length}/${catalog.total ?? rows.length}; cari sisanya dengan list_skills query.\n${rows.join('\n') || '(belum ada skill lokal)'}`);
  }
  return parts.join('\n\n');
};

ZT.sameProgress = (a, b) => Boolean(a && b && a.epoch === b.epoch && a.revision === b.revision);
ZT.progressText = snapshot => {
  const rows = [`Progres workspace revisi ${snapshot.cursor.revision}. Gunakan keadaan terbaru ini; asumsi dari riwayat chat lama dapat kedaluwarsa. Utamakan permintaan user terbaru. Permintaan lama yang belum berjalan dibatalkan; evaluasi ulang dan buat ID baru.`];
  const checkpoint = snapshot.checkpoint;
  if (checkpoint) {
    rows.push(`Ringkasan AI (${checkpoint.author.provider}, laporan): ${checkpoint.summary}`);
    if (checkpoint.goal) rows.push(`Tujuan: ${checkpoint.goal}`);
    for (const [key, label] of [['decisions', 'Keputusan'], ['next', 'Berikutnya']]) if (checkpoint[key]?.length) rows.push(`${label}: ${checkpoint[key].join('; ')}`);
  }
  rows.push('Operasi tercatat (bukan bukti bahwa seluruh proyek selesai):');
  for (const event of [...(snapshot.events || [])].reverse()) {
    const row = `${event.author.provider}: ${event.status} ${event.tool} ${event.target}${event.exitCode !== undefined ? ` exit=${event.exitCode}` : ''}${event.fileHash ? ` SHA256=${event.fileHash}` : ''}`;
    if (rows.join('\n').length + row.length > 10500) break;
    rows.push(row);
  }
  if (snapshot.omitted || snapshot.gap) rows.push('Sebagian riwayat diringkas. Periksa file/Git dan read_progress seperlunya.');
  rows.push(`Cursor: ${JSON.stringify(snapshot.cursor)}. Lanjutkan tugas dari progres terbaru; jangan ulang aksi yang sudah berhasil.`);
  return rows.join('\n');
};


// Delivery diagnostics deliberately exclude text, HTML, paths and credentials.
ZT.cleanDeliveryDiagnostic = value => {
  const out = {}, ints = ['expectedLength', 'actualLength', 'expectedLines', 'actualLines', 'mismatch', 'nbsp', 'invisible', 'paragraphs', 'divs', 'breaks', 'lists'];
  if (!value || typeof value !== 'object') return out;
  if (/^\d+\.\d+\.\d+$/.test(value.build || '')) out.build = value.build.slice(0, 24);
  for (const key of ints) if (Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 2000000) out[key] = value[key];
  if (['native', 'native-fallback', 'paste', 'textarea', 'none'].includes(value.strategy)) out.strategy = value.strategy;
  if (['mismatch', 'verified'].includes(value.outcome)) out.outcome = value.outcome;
  for (const key of ['expectedKind', 'actualKind']) if (['end', 'newline', 'return', 'tab', 'space', 'nbsp', 'invisible', 'text'].includes(value[key])) out[key] = value[key];
  if (typeof value.renderedMatch === 'boolean') out.renderedMatch = value.renderedMatch;
  return out;
};
