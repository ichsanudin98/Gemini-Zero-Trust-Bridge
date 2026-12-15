globalThis.ZT = globalThis.ZT || {};
ZT.message = async (message, timeout = message.type === 'EXECUTE_TOOL' ? 360000 : message.type === 'PREVIEW_TOOL' ? 60000 : 45000) => {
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
  if (['workspace_sync', 'read_progress', 'update_progress'].includes(call.tool)) return 'Progres workspace';
  if (call.tool === 'list_skills') return args.query || 'Skills lokal';
  if (call.tool === 'read_skill') return args.path || 'SKILL.md';
  if (call.tool === 'run_command') return [args.command, ...(Array.isArray(args.args) ? args.args : [])].join(' ');
  if (call.tool === 'read_files') {
    const names = Array.isArray(args.files) ? args.files.map(f => f?.filePath).filter(Boolean) : [];
    return names.length ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` (+${names.length - 3})` : ''}` : 'Beberapa file';
  }
  if (call.tool === 'move_file') return args.filePath && args.targetPath ? `${args.filePath} → ${args.targetPath}` : args.filePath || '.';
  return args.filePath || (call.tool === 'search_text' ? `${args.query} (${args.dir || '.'})` : args.dir || '.');
};
ZT.HANDOFF_MODES = {
  handoff: {
    label: 'Lanjutkan',
    instruction: 'Lanjutkan tugas dari catatan/konteks. Verifikasi .ai-handoff.md dan keadaan file/Git seperlunya; jangan mengulang pekerjaan yang selesai.',
  },
  second_opinion: {
    label: 'Second Opinion',
    instruction: 'Berikan Second Opinion & audit kritis: cari bug, race condition, edge-case, atau celah keamanan pada progres/file terkait dan beri rekomendasi berurut prioritas. Jangan ubah file sebelum saya menyetujui.',
  },
  fix_review: {
    label: 'Review & Fix',
    instruction: 'Tinjau hasil/perubahan terkait, identifikasi kekurangan atau bug paling kritis, lalu langsung ajukan perbaikan dan jalankan verifikasi/test yang relevan.',
  },
};
ZT.handoff = ({ provider, workspace, mode = 'handoff', handsOffFiles = [], diffStat = '', notes = '', logs = [], turns = [], prompt = ZT.prompt, progress }) => {
  const redact = ZT.redactText || (value => String(value || ''));
  const shorten = (value, limit) => value.length <= limit ? value : limit < 11 ? value.slice(0, limit) : `${value.slice(0, limit - 11)}…[dipotong]`;
  const recent = logs.slice(0, 6).reverse().map(l => `- ${l.status} ${l.call.tool}: ${shorten(redact(ZT.target(l.call)), 100)}`).join('\n');
  const conversation = turns.map(turn => {
    let text = turn.text.replace(ZT.prompt, '').trim();
    if (/^\[(TOOL_RESULT|BRIDGE_ERROR)\b/.test(text) || text.includes('=== HANDOFF')) return null;
    text = text.replace(/```[^\n]*\n[\s\S]*?```/g, block => block.includes('"__agent_bridge__"') ? '' : block).trim();
    if (!text || /^\s*\{[\s\S]*"__agent_bridge__"/.test(text)) return null;
    return `${turn.role}: ${shorten(redact(text), 600)}`;
  }).filter(Boolean).slice(-3).join('\n\n');
  const preset = ZT.HANDOFF_MODES[mode] || ZT.HANDOFF_MODES.handoff;
  const prefix = `${prompt}\n\n=== HANDOFF ===\n${provider} → workspace ${workspace || 'belum terikat'} · Mode: ${preset.label}\n`;
  const footer = `${preset.instruction}\n`;
  const list = Array.isArray(handsOffFiles) ? handsOffFiles.filter(Boolean).map(f => redact(String(f))) : [];
  const handsOff = list.length
    ? `Hands-off (perubahan di luar sesi ini—jangan ubah/stage): ${list.slice(0, 12).join(', ')}${list.length > 12 ? ` (+${list.length - 12} lainnya)` : ''}\n`
    : '';
  const cleanStat = typeof diffStat === 'string' && diffStat.trim() ? `Diff stat lokal:\n${shorten(redact(diffStat.trim()), 480)}\n` : '';
  const shared = progress?.cursor ? `Progres bersama terbaru (utamakan dibanding catatan chat lama; baca read_progress untuk rincian):\n${shorten(redact(ZT.progressText(progress)), Math.max(0, 6200 - prefix.length - handsOff.length - cleanStat.length - footer.length - 500))}\n` : '';
  const noteBudget = Math.min(4000, Math.max(0, 6200 - prefix.length - handsOff.length - cleanStat.length - shared.length - footer.length - 700));
  const cleanNotes = redact(notes);
  const head = prefix + shared + handsOff + cleanStat + (cleanNotes && noteBudget ? `Catatan user:\n${shorten(cleanNotes, noteBudget)}\n` : '') + footer;
  const context = [recent && `Aksi terakhir:\n${recent}`, conversation && `Konteks:\n${conversation}`].filter(Boolean).join('\n\n');
  return `${head}${shorten(context, Math.max(0, 6200 - head.length - 12))}`;
};
