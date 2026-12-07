globalThis.ZT = globalThis.ZT || {};
(() => {
  const RULES = [
    [/\bEADDRINUSE\b|address already in use/i, 'Port sudah dipakai proses lain. Gunakan --port lain atau hentikan server sebelumnya lewat zt-bridge.sh.'],
    [/Preflight Docker gagal|Cannot connect to the Docker daemon|docker daemon|permission denied[^\n]*docker/i, 'Pastikan Docker daemon aktif dan user memiliki izin akses, atau jalankan server tanpa --docker.'],
    [/\bENOENT\b.*(?:npm|npx|node|pytest|python3|go|gradlew)|Perintah "[^"]+" tidak ditemukan/i, 'Binary toolchain tidak ditemukan di PATH host. Pasang tool terkait atau ubah toolchain di popup.'],
    [/\bZT-DRAFT\b|Draft berubah|belum mengonfirmasi teks lengkap/i, 'Draft editor belum cocok penuh. Kosongkan kotak input chat atau muat ulang tab, lalu klik Periksa draft lagi.'],
    [/Konteks chat tertinggal|Progres workspace berubah/i, 'Workspace diperbarui dari tab lain. Sinkronkan konteks atau baca progres terbaru sebelum melanjutkan.'],
    [/Extension tidak tersedia|Failed to fetch|\bECONNREFUSED\b|Koneksi ke server lokal/i, 'Server bridge lokal tidak terjangkau. Pastikan server berjalan dan hubungkan ulang lewat ikon ekstensi.'],
    [/Token tidak valid|Host\/Origin ditolak|Sesi server berubah/i, 'Token atau sesi server berubah. Salin kode koneksi terbaru dari terminal dan hubungkan ulang di popup.'],
  ];

  // Return one short, actionable recovery hint for local bridge/editor errors,
  // or '' when no specific recovery action applies. Never modifies the raw error.
  ZT.errorHint = (message) => {
    const text = String(message || '');
    if (!text) return '';
    for (const [pattern, hint] of RULES) if (pattern.test(text)) return hint;
    return '';
  };
})();
