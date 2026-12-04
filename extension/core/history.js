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
ZT.target = (call) => {
  const args = call.args || {};
  if (call.tool === 'run_command') return [args.command, ...(Array.isArray(args.args) ? args.args : [])].join(' ');
  return args.filePath || (call.tool === 'search_text' ? `${args.query} (${args.dir || '.'})` : args.dir || '.');
};
ZT.handoff = ({ provider, workspace, notes = '', logs = [], turns = [] }) => {
  const shorten = (value, limit) => value.length <= limit ? value : `${value.slice(0, limit)}…[dipotong]`;
  const recent = logs.slice(0, 6).reverse().map(l => `- ${l.status} ${l.call.tool}: ${shorten(ZT.target(l.call), 100)}`).join('\n');
  const conversation = turns.map(turn => {
    let text = turn.text.replace(ZT.prompt, '').trim();
    if (/^\[TOOL_RESULT\b/.test(text) || text.includes('=== HANDOFF')) return null;
    text = text.replace(/```[^\n]*\n[\s\S]*?```/g, block => block.includes('"__agent_bridge__"') ? '' : block).trim();
    if (!text || /^\s*\{[\s\S]*"__agent_bridge__"/.test(text)) return null;
    return `${turn.role}: ${shorten(text, 600)}`;
  }).filter(Boolean).slice(-3).join('\n\n');
  const head = `${ZT.prompt}\n\n=== HANDOFF ===\n${provider} → workspace ${workspace || 'belum terikat'}\n`
    + (notes ? `Catatan user:\n${shorten(notes, 4000)}\n` : '')
    + 'Lanjutkan tugas dari catatan/konteks. Verifikasi .ai-handoff.md dan keadaan file/Git seperlunya; jangan mengulang pekerjaan yang selesai.\n';
  const context = [recent && `Aksi terakhir:\n${recent}`, conversation && `Konteks:\n${conversation}`].filter(Boolean).join('\n\n');
  return `${head}${shorten(context, Math.max(0, 6200 - head.length - 12))}`;
};
