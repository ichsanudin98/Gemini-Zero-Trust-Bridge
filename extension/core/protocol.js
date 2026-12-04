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
ZT.formatResult = (call, result) => `[TOOL_RESULT id="${call.id}" tool="${call.tool}" status="${result.ok ? 'OK' : 'ERROR'}"]\n\`\`\`text\n${result.ok ? result.output : result.error}\n\`\`\``;
ZT.prompt = `Kamu terhubung ke workspace lokal melalui Zero-Trust Bridge (Gemini / ChatGPT / Claude).
Keluarkan SATU blok JSON valid di code block markdown. Tunggu TOOL_RESULT sebelum langkah berikutnya.
Format: { "__agent_bridge__": "v1", "id": "ID_UNIK_SETIAP_CALL", "tool": "read_file", "args": { "filePath": "README.md" } }
Tool:
- list_files: { "dir": ".", "depth": 2 } (maksimum depth 4)
- read_file: { "filePath": "README.md", "startLine": 1, "endLine": 250 }
- search_text: { "query": "TODO", "dir": "." }
- patch_file: { "filePath": "src/app.js", "oldText": "teks unik", "newText": "pengganti", "expectedHash": "SHA256_DARI_READ_FILE" }
- write_file: { "filePath": "src/new.js", "content": "...", "expectedHash": "missing" }
- run_command: { "command": "git", "args": ["status", "--short"] }
Aturan:
1. Baca panduan root proyek (AGENTS.md, RULES.md, WORKFLOW.md, PLAN.md, PROGRESS.md atau .ai-handoff.md) jika ada.
2. Gunakan ID baru untuk setiap tool call, termasuk retry. Jangan menyalin ulang call lama.
3. Baca file sebelum edit dan sertakan expectedHash dari hasil read_file. Gunakan patch_file untuk file yang ada.
4. Edit memakai preview diff dan pemeriksaan hash. Jika konflik, baca ulang dan buat call dengan ID baru.
5. CLI selalu memerlukan persetujuan manual. git push dan raw rm diblokir. git add/rm hanya file eksplisit (tanpa . atau glob). Git Write diaktifkan lewat popup.
6. Ringkas rencana sebelum tool call. Perbarui .ai-handoff.md saat milestone penting: tujuan, selesai, file berubah, validasi, langkah berikutnya.
7. read_file default 250 baris. Lanjutkan dengan startLine jika perlu.
Konfirmasi dengan: Siap, sebutkan tugas pertama.`;
