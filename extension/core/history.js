globalThis.ZT = globalThis.ZT || {};
ZT.message = async (message, timeout = 45000) => {
  let timer;
  try {
    return await Promise.race([chrome.runtime.sendMessage(message), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Respons bridge timeout. Status eksekusi belum pasti; gunakan Check Result dengan ID yang sama.')), timeout);
    })]);
  } catch (err) { return { ok: false, uncertain: true, error: err.message || 'Extension tidak tersedia; reload tab.' }; }
  finally { clearTimeout(timer); }
};
ZT.loadHistory = (context) => ZT.message({ type: 'GET_HISTORY', context });
ZT.saveHistory = (context, seen, logs) => ZT.message({ type: 'SAVE_HISTORY', context, seen: [...seen].slice(-500), logs: logs.slice(0, 40) });
ZT.handoff = ({ provider, workspace, notes, logs, turns }) => `${ZT.prompt}

=== HANDOFF LINTAS PROVIDER ===
Asal: ${provider}; workspace: ${workspace || 'belum terikat'}.
Tujuan dan progres yang dicatat user:
${notes || '(Belum dicatat; baca .ai-handoff.md dan konfirmasi tujuan dari konteks.)'}

Tool terakhir:
${logs.slice(0, 12).reverse().map(l => `- [${l.status}] ${l.call.tool}: ${JSON.stringify(l.call.args).slice(0, 250)}`).join('\n') || '(belum ada)'}

Percakapan terakhir:
${turns.slice(-8).map(t => `${t.role}: ${t.text.slice(0, 1200)}`).join('\n\n').slice(-6500)}

Lanjutkan dengan list_files, baca .ai-handoff.md/PROGRESS.md jika tersedia, lalu git status. Verifikasi keadaan file sebelum melanjutkan. Gunakan ID call baru.`;
