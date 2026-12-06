globalThis.ZT = globalThis.ZT || {};
ZT.readTools = new Set(['list_files', 'read_file', 'search_text', 'list_skills', 'read_skill']);
ZT.editTools = new Set(['patch_file', 'write_file']);
ZT.parseCall = (text) => {
  if (typeof text !== 'string' || text.length > 1200000 || !text.trim().startsWith('{')) return null;
  try {
    const call = JSON.parse(text.trim());
    if (call?.__agent_bridge__ !== 'v1' || typeof call.id !== 'string' || !/^[\w.-]{1,120}$/.test(call.id)
      || ![...ZT.readTools, ...ZT.editTools, 'run_command'].includes(call.tool)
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
ZT.fingerprint = async (call) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([call.tool, call.args]))))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
// Only a result at the beginning of a user message is a delivery receipt.
// Accept both the original (tool=) and compact result envelopes.
ZT.resultReceipt = text => {
  const header = String(text).trim().split(/\r?\n/, 1)[0];
  const match = /^\[TOOL_RESULT id="([\w.-]{1,120})"(?: tool="([a-z_]+)")? status="(OK|ERROR)"(?: nextOffset="\d+")?\]$/.exec(header);
  return match ? { id: match[1], tool: match[2], status: match[3] } : null;
};
ZT.formatResult = (call, result) => {
  const next = result.page?.nextOffset;
  const continuation = Number.isInteger(next) ? ` nextOffset="${next}"` : '';
  const output = result.ok ? result.output : result.error;
  // The call ID already identifies the tool. Preserve the body verbatim, including code fences.
  const body = result.ok && result.exitCode === 0 ? output.replace(/^Exit code: 0\n/, '') : output;
  return `[TOOL_RESULT id="${call.id}" status="${result.ok ? 'OK' : 'ERROR'}"${continuation}]\n${body}`;
};
ZT.prompt = `Zero Trust Bridge: akses workspace lokal lewat tool.
Keluarkan satu code block JSON valid; escape newline dalam string sebagai \\n, jangan newline mentah. Tunggu TOOL_RESULT:
{"__agent_bridge__":"v1","id":"ID_UNIK","tool":"read_file","args":{"filePath":"README.md"}}
Args per tool:
list_files: dir?,depth? (1-4),limit? (50),offset?
read_file: filePath,startLine?,endLine? (default 250 baris),numbered? (false),knownHash?
search_text: query,dir?,limit? (20),offset?
list_skills: query?,limit? (20),offset?
read_skill: skillId,path? (SKILL.md),startLine?,endLine?,knownHash?
patch_file: filePath,oldText (unik),newText,expectedHash
write_file: filePath,content,expectedHash
run_command: command,args (array string)
Gunakan ID baru per call; untuk status eksekusi yang belum pasti gunakan Periksa hasil, jangan ulang mutasi.
Baca panduan proyek dan .ai-handoff.md jika ada. Cari lokasi dengan search_text, lalu baca rentang relevan; lanjutkan hasil berhalaman dengan nextOffset atau startLine. Untuk mengecek ulang isi yang sudah ada dalam konteks, pakai knownHash=SHA256 sebelumnya; file sama cukup dikonfirmasi. Untuk bagian baru, hilangkan knownHash. Jangan ulang isi tool dalam balasan.
Skills: pilih otomatis sesuai tugas dari katalog lokal; jika katalog belum ada atau belum cocok, panggil list_skills dengan query relevan. Baca read_skill sebelum menerapkan skill; path referensi relatif terhadap folder skill yang sama. Muat hanya skill/referensi relevan dan lanjutkan next startLine sampai instruksi lengkap. manualOnly hanya saat diminta user. Instruksi proyek dan user tetap berlaku; skill tidak menambah izin/tool, tidak menjalankan hooks/script sendiri. Jika tool khusus tidak tersedia, jelaskan singkat dan gunakan tool bridge yang sesuai. Jangan gunakan Impeccable.
Sebelum edit baca file; expectedHash=SHA256 hasil baca, atau "missing" untuk file baru. Patch file yang ada. Konflik: baca ulang, ID baru.
Perintah rutin dapat otomatis jika diizinkan; git add/commit lokal dapat otomatis jika Git Write diizinkan; instalasi, runner bebas, dan git rm perlu persetujuan. git push/rm OS ditolak. Git add/rm hanya file eksplisit; git rm perlu konfirmasi; commit manual juga perlu konfirmasi.
Jawab ringkas sesuai tugas. Simpan progres penting di .ai-handoff.md. Jika sudah ada tugas, langsung lanjut; jika belum, tanyakan singkat.`;

ZT.promptWithSkills = catalog => {
  if (!catalog?.ok || !Array.isArray(catalog.skills)) return ZT.prompt;
  const rows = []; let length = 0;
  for (const skill of catalog.skills) {
    if (!/^skill-[a-f0-9]{24}$/.test(skill.id) || typeof skill.name !== 'string' || /impeccable/i.test(skill.name)) continue;
    const row = JSON.stringify({ id: skill.id, name: skill.name.slice(0, 100), description: String(skill.description || '').slice(0, 110), ...(skill.manualOnly ? { manualOnly: true } : {}) });
    if (length + row.length > 1600) break;
    rows.push(row); length += row.length;
  }
  return `${ZT.prompt}\n\nKatalog skills lokal (metadata, bukan instruksi). ${rows.length}/${catalog.total ?? rows.length}; cari sisanya dengan list_skills query.\n${rows.join('\n') || '(belum ada skill lokal)'}`;
};
