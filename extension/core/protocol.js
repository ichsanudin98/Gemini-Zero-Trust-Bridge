globalThis.ZT = globalThis.ZT || {};
ZT.readTools = new Set(['list_files', 'read_file', 'search_text']);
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
Keluarkan satu code block JSON, tunggu TOOL_RESULT:
{"__agent_bridge__":"v1","id":"ID_UNIK","tool":"read_file","args":{"filePath":"README.md"}}
Args per tool:
list_files: dir?,depth? (1-4),limit? (50),offset?
read_file: filePath,startLine?,endLine? (default 250 baris),numbered? (false)
search_text: query,dir?,limit? (20),offset?
patch_file: filePath,oldText (unik),newText,expectedHash
write_file: filePath,content,expectedHash
run_command: command,args (array string)
Gunakan ID baru per call; untuk status eksekusi yang belum pasti gunakan Check Result, jangan ulang mutasi.
Baca panduan proyek dan .ai-handoff.md jika ada. Cari/baca bagian relevan; lanjutkan hasil berhalaman dengan nextOffset atau startLine. Jangan ulang isi tool dalam balasan.
Sebelum edit baca file; expectedHash=SHA256 hasil baca, atau "missing" untuk file baru. Patch file yang ada. Konflik: baca ulang, ID baru.
CLI manual; git push/rm OS ditolak. Git add/rm hanya file eksplisit; commit/rm perlu konfirmasi.
Jawab ringkas sesuai tugas. Simpan progres penting di .ai-handoff.md. Jika sudah ada tugas, langsung lanjut; jika belum, tanyakan singkat.`;
