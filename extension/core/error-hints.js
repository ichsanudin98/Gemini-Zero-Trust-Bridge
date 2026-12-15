globalThis.ZT = globalThis.ZT || {};
(() => {
  const RULES = [
    [/\bEADDRINUSE\b|address already in use/i, 'Port sudah dipakai proses lain. Gunakan --port lain atau hentikan server sebelumnya lewat zt-bridge.sh.'],
    [/Preflight Docker gagal|Cannot connect to the Docker daemon|docker daemon|permission denied[^\n]*docker/i, 'Pastikan Docker daemon aktif dan user memiliki izin akses, atau jalankan server tanpa --docker.'],
    [/\bENOENT\b.*(?:npm|npx|node|pnpm|yarn|bun|pytest|python3|uv|ruff|go|cargo|gradlew)|Perintah "[^"]+" tidak ditemukan/i, 'Binary toolchain tidak ditemukan di PATH host. Pasang tool terkait atau ubah toolchain di popup.'],
    [/\bZT-DRAFT\b|Draft berubah|belum mengonfirmasi teks lengkap/i, 'Draft editor belum cocok penuh. Kosongkan kotak input chat atau muat ulang tab, lalu klik Periksa draft lagi.'],
    [/Konteks chat tertinggal|Progres workspace berubah/i, 'Workspace diperbarui dari tab lain. Sinkronkan konteks atau baca progres terbaru sebelum melanjutkan.'],
    [/Extension tidak tersedia|Failed to fetch|\bECONNREFUSED\b|Koneksi ke server lokal/i, 'Server bridge lokal tidak terjangkau. Pastikan server berjalan dan hubungkan ulang lewat ikon ekstensi.'],
    [/Token tidak valid|Host\/Origin ditolak|Sesi server berubah/i, 'Token atau sesi server berubah. Salin kode koneksi terbaru dari terminal dan hubungkan ulang di popup.'],
    [/expectedHash|"missing".*write_file|File belum ada di disk/i, 'Untuk membuat file baru lewat write_file, AI harus mengisi "expectedHash": "missing". Untuk mengubah file yang ada, AI perlu membaca ulang file terlebih dulu.'],
    [/oldText ditemukan 0 kali|oldText ditemukan lebih dari satu/i, 'Teks target pada patch_file tidak cocok persis (cek spasi, indentasi, atau CRLF). AI perlu membaca ulang bagian file tersebut.'],
    [/Toolchain "[^"]+" belum diaktifkan/i, 'Aktifkan toolchain terkait (Node/Python/Go/Gradle) di popup → Akses perintah jika ingin menjalankan perintah ini.'],
    [/tidak tersedia di bridge|tidak ada di allowlist bridge/i, 'Perintah shell tersebut memang diblokir oleh allowlist bridge; AI harus memakai tool file bridge (write_file/read_file/search_text/list_files).'],
    [/targetExpectedHash|File tujuan (?:sudah ada|berubah)/i, 'File tujuan sudah ada atau berubah. Baca ulang targetPath lalu isi targetExpectedHash pada move_file.'],
    [/delete_file memerlukan persetujuan manual/i, 'Penghapusan file (delete_file) selalu memerlukan persetujuan manual lewat tombol Hapus file di panel aktivitas.'],
    [/Native host belum terpasang/i, 'Jalankan installer native host di terminal repo agar server bisa dinyalakan atau dihentikan langsung dari popup.'],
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
