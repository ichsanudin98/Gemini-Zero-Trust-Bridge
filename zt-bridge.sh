#!/usr/bin/env bash

umask 077

# Resolve lokasi asli skrip (aman walau dipanggil lewat symlink/alias)
SOURCE_PATH="${BASH_SOURCE[0]}"
while [ -L "$SOURCE_PATH" ]; do
  DIR_TMP="$(cd -P "$(dirname "$SOURCE_PATH")" && pwd)"
  SOURCE_PATH="$(readlink "$SOURCE_PATH")"
  [[ "$SOURCE_PATH" != /* ]] && SOURCE_PATH="$DIR_TMP/$SOURCE_PATH"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE_PATH")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server/server.mjs"

# Config pribadi disimpan di luar repo agar aman untuk open-source
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG_FILE="$CONFIG_DIR/gemini-zt-bridge.conf"

# Runtime file disimpan di RAM (/dev/shm) bila tersedia agar token tidak menyentuh disk
if [ -d "/dev/shm" ] && [ -w "/dev/shm" ]; then
  RUNTIME_DIR="/dev/shm/gemini-zt-bridge-${UID:-$(id -u)}"
else
  RUNTIME_DIR="/tmp/gemini-zt-bridge-${UID:-$(id -u)}"
fi
mkdir -p "$RUNTIME_DIR"

PID_FILE="$RUNTIME_DIR/server.pid"
LOG_FILE="$RUNTIME_DIR/server.log"
META_FILE="$RUNTIME_DIR/session.meta"

# Warna ANSI
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
DIM='\033[2m'
NC='\033[0m'

# --- Helper Config ---
load_config() {
  EXT_IDS=""
  DEFAULT_WORKSPACE=""
  DEFAULT_PORT="43110"
  DEFAULT_DOCKER=""
  [ -f "$CONFIG_FILE" ] || return 0
  while IFS='=' read -r key val; do
    case "$key" in
      EXT_IDS) EXT_IDS="$val" ;;
      DEFAULT_WORKSPACE) DEFAULT_WORKSPACE="$val" ;;
      DEFAULT_PORT) DEFAULT_PORT="${val:-43110}" ;;
      DEFAULT_DOCKER) DEFAULT_DOCKER="$val" ;;
    esac
  done < "$CONFIG_FILE"
}

save_config() {
  mkdir -p "$CONFIG_DIR"
  cat > "$CONFIG_FILE" <<EOF
EXT_IDS=${EXT_IDS//$'\n'/}
DEFAULT_WORKSPACE=${DEFAULT_WORKSPACE//$'\n'/}
DEFAULT_PORT=${DEFAULT_PORT//$'\n'/}
DEFAULT_DOCKER=${DEFAULT_DOCKER//$'\n'/}
EOF
}

load_meta() {
  ACTIVE_WORKSPACE=""
  ACTIVE_PORT=""
  ACTIVE_DOCKER=""
  [ -f "$META_FILE" ] || return 0
  while IFS='=' read -r key val; do
    case "$key" in
      ACTIVE_WORKSPACE) ACTIVE_WORKSPACE="$val" ;;
      ACTIVE_PORT) ACTIVE_PORT="$val" ;;
      ACTIVE_DOCKER) ACTIVE_DOCKER="$val" ;;
    esac
  done < "$META_FILE"
}

# --- Helper Sistem ---
expand_path() {
  local p="$1"
  echo "${p/#\~/$HOME}"
}

copy_to_clipboard() {
  local text="$1"
  if command -v wl-copy >/dev/null 2>&1 && [ -n "${WAYLAND_DISPLAY:-}" ]; then
    printf '%s' "$text" | wl-copy
    return 0
  elif command -v xclip >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
    printf '%s' "$text" | xclip -selection clipboard
    return 0
  elif command -v xsel >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
    printf '%s' "$text" | xsel --clipboard --input
    return 0
  elif command -v pbcopy >/dev/null 2>&1; then
    printf '%s' "$text" | pbcopy
    return 0
  fi
  return 1
}

is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  if kill -0 "$pid" 2>/dev/null; then
    local cmd
    cmd="$(ps -p "$pid" -o args= 2>/dev/null || true)"
    if [[ "$cmd" == *"server.mjs"* ]]; then
      return 0
    fi
  fi
  return 1
}

get_token() {
  [ -f "$LOG_FILE" ] || return 1
  grep -m1 -oE 'Token[[:space:]]*:[[:space:]]*[0-9a-f]+' "$LOG_FILE" \
    | awk -F': ' '{print $2}' \
    | tr -d '[:space:]'
}

cleanup_runtime() {
  rm -f "$PID_FILE" "$LOG_FILE" "$META_FILE"
}

# --- Aksi Utama ---
configure_settings() {
  load_config
  echo -e "\n${CYAN}=== Konfigurasi Default (tersimpan di ~/.config) ===${NC}"
  read -r -p "Extension ID(s) [pisah koma jika >1] (${EXT_IDS:-wajib diisi}): " input_ext
  [ -n "$input_ext" ] && EXT_IDS="$input_ext"

  read -r -p "Default Workspace Path (${DEFAULT_WORKSPACE:-kosong}): " input_ws
  [ -n "$input_ws" ] && DEFAULT_WORKSPACE="$input_ws"

  read -r -p "Default Port (${DEFAULT_PORT:-43110}): " input_port
  [ -n "$input_port" ] && DEFAULT_PORT="$input_port"

  read -r -p "Default Docker Image [ketik 'off' untuk matikan] (${DEFAULT_DOCKER:-OFF}): " input_docker
  if [ "$input_docker" = "off" ] || [ "$input_docker" = "OFF" ]; then
    DEFAULT_DOCKER=""
  elif [ -n "$input_docker" ]; then
    DEFAULT_DOCKER="$input_docker"
  fi

  save_config
  echo -e "${GREEN}Konfigurasi disimpan ke $CONFIG_FILE${NC}"
}

start_server() {
  local quick_mode="${1:-0}"
  load_config

  if [ ! -f "$SERVER_JS" ]; then
    echo -e "${RED}Error: $SERVER_JS tidak ditemukan.${NC}"
    return 1
  fi

  if is_running; then
    echo -e "${YELLOW}Server sudah berjalan (PID $(cat "$PID_FILE")). Gunakan Restart atau Stop dulu.${NC}"
    return 0
  fi

  cleanup_runtime

  if [ -z "$EXT_IDS" ]; then
    echo -e "${YELLOW}Extension ID belum diset (setup pertama kali).${NC}"
    read -r -p "Masukkan Chrome Extension ID: " EXT_IDS
    if [ -z "$EXT_IDS" ]; then
      echo -e "${RED}Dibatalkan: Extension ID wajib diisi.${NC}"
      return 1
    fi
  fi

  local ws="$DEFAULT_WORKSPACE"
  local port="${DEFAULT_PORT:-43110}"
  local docker_img="$DEFAULT_DOCKER"

  if [ "$quick_mode" != "1" ] || [ -z "$ws" ]; then
    read -r -p "Workspace Path [${ws:-wajib diisi}]: " input_ws
    [ -n "$input_ws" ] && ws="$input_ws"
  fi

  if [ -z "$ws" ]; then
    echo -e "${RED}Dibatalkan: Workspace Path wajib diisi.${NC}"
    return 1
  fi

  local resolved_ws
  resolved_ws="$(expand_path "$ws")"
  if [ ! -d "$resolved_ws" ]; then
    echo -e "${RED}Error: Folder workspace tidak ditemukan -> $resolved_ws${NC}"
    return 1
  fi

  # Simpan sebagai default terakhir agar sesi berikutnya tinggal tekan Enter
  DEFAULT_WORKSPACE="$ws"
  save_config

  local args=("$SERVER_JS" "--workspace" "$resolved_ws" "--ext-id" "$EXT_IDS" "--port" "$port")
  if [ -n "$docker_img" ]; then
    args+=("--docker" "$docker_img")
  fi

  : > "$LOG_FILE"
  nohup node "${args[@]}" > "$LOG_FILE" 2>&1 < /dev/null &
  local pid=$!
  echo "$pid" > "$PID_FILE"

  cat > "$META_FILE" <<EOF
ACTIVE_WORKSPACE=$resolved_ws
ACTIVE_PORT=$port
ACTIVE_DOCKER=$docker_img
EOF

  # Tunggu token muncul (maks 3 detik)
  local token=""
  for _ in $(seq 1 30); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo -e "${RED}Server gagal menyala. Log error:${NC}"
      cat "$LOG_FILE"
      cleanup_runtime
      return 1
    fi
    token="$(get_token || true)"
    [ -n "$token" ] && break
    sleep 0.1
  done

  if [ -z "$token" ]; then
    echo -e "${RED}Timeout membaca token dari server. Cek log:${NC}"
    cat "$LOG_FILE"
    return 1
  fi

  echo -e "\n${GREEN}✅ Gemini Zero-Trust Bridge AKTIF!${NC}"
  echo -e "   PID       : $pid"
  echo -e "   Workspace : $resolved_ws"
  echo -e "   Port      : $port"
  echo -e "   Token     : ${CYAN}$token${NC}"

  if copy_to_clipboard "$token"; then
    echo -e "   Clipboard : ${GREEN}Token otomatis tersalin! Tinggal Ctrl+V di Popup Extension.${NC}"
  else
    echo -e "   Clipboard : ${DIM}(Install xclip/wl-clipboard jika ingin auto-copy)${NC}"
  fi
}

stop_server() {
  if ! is_running; then
    cleanup_runtime
    echo -e "${YELLOW}Server tidak sedang berjalan.${NC}"
    return 0
  fi

  local pid
  pid="$(cat "$PID_FILE")"
  echo -e "Menghentikan server (PID $pid)..."
  kill "$pid" 2>/dev/null || true

  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done

  if kill -0 "$pid" 2>/dev/null; then
    echo -e "${YELLOW}Tidak merespons SIGTERM, memaksa SIGKILL...${NC}"
    kill -9 "$pid" 2>/dev/null || true
  fi

  cleanup_runtime
  echo -e "${GREEN}✅ Server berhenti & log/token di RAM sudah dibersihkan.${NC}"
}

force_kill_all() {
  local pids
  pids="$(pgrep -f "server/server\.mjs" || true)"
  if [ -z "$pids" ]; then
    cleanup_runtime
    echo -e "${YELLOW}Tidak ada proses server/server.mjs yang aktif.${NC}"
    return 0
  fi
  echo -e "${RED}Menemukan proses aktif:${NC} $pids"
  kill -9 $pids 2>/dev/null || true
  cleanup_runtime
  echo -e "${GREEN}✅ Semua proses server.mjs berhasil di-kill & runtime dibersihkan.${NC}"
}

show_status_and_token() {
  if ! is_running; then
    echo -e "${RED}Status: STOPPED${NC}"
    return 1
  fi
  load_meta
  local pid token
  pid="$(cat "$PID_FILE")"
  token="$(get_token || true)"

  echo -e "\n${GREEN}Status    : RUNNING (PID $pid)${NC}"
  echo -e "Workspace : ${ACTIVE_WORKSPACE:-unknown}"
  echo -e "Port      : ${ACTIVE_PORT:-43110}"
  echo -e "Docker    : ${ACTIVE_DOCKER:-OFF}"
  echo -e "Log (RAM) : $LOG_FILE"
  echo -e "Token     : ${CYAN}${token:-tidak terbaca}${NC}"

  if [ -n "$token" ] && copy_to_clipboard "$token"; then
    echo -e "Clipboard : ${GREEN}Token disalin ulang ke clipboard!${NC}"
  fi
}

view_logs() {
  if [ ! -f "$LOG_FILE" ]; then
    echo -e "${YELLOW}Belum ada log sesi aktif.${NC}"
    return
  fi
  echo -e "${CYAN}--- Live Audit Log (Tekan Ctrl+C untuk kembali ke menu, server tetap jalan) ---${NC}"
  trap 'true' INT
  tail -n 30 -f "$LOG_FILE"
  trap - INT
  echo ""
}

# --- Mode Subcommand Langsung (opsional) ---
case "${1:-}" in
  start)   start_server 1; exit $? ;;
  stop)    stop_server; exit $? ;;
  restart) stop_server; start_server 1; exit $? ;;
  kill)    force_kill_all; exit $? ;;
  status|token) show_status_and_token; exit $? ;;
  logs)    view_logs; exit $? ;;
  config)  configure_settings; exit $? ;;
esac

# --- Menu Interaktif ---
while true; do
  load_config
  echo -e "\n${CYAN}============================================${NC}"
  echo -e "${CYAN}   🛡️  GEMINI ZERO-TRUST BRIDGE MANAGER${NC}"
  echo -e "${CYAN}============================================${NC}"
  if is_running; then
    load_meta
    echo -e " Status    : ${GREEN}● RUNNING${NC} (PID $(cat "$PID_FILE") | Port ${ACTIVE_PORT:-43110})"
    echo -e " Workspace : ${ACTIVE_WORKSPACE:-unknown}"
  else
    echo -e " Status    : ${RED}○ STOPPED${NC}"
    echo -e " Default   : ${DIM}${DEFAULT_WORKSPACE:-belum diset}${NC}"
  fi
  echo -e "${CYAN}--------------------------------------------${NC}"
  echo " 1) Start Server (pilih/pakai workspace default)"
  echo " 2) Stop Server (hapus token & log RAM)"
  echo " 3) Restart Server (generate token baru)"
  echo " 4) Status & Copy Token Sesi Aktif"
  echo " 5) Lihat Live Audit Log"
  echo " 6) Force Kill Semua Proses server.mjs"
  echo " 7) Ubah Config Default (Ext ID, Port, Docker)"
  echo " 0) Keluar (server tetap jalan di background)"
  echo -e "${CYAN}--------------------------------------------${NC}"
  read -r -p "Pilih menu [0-7]: " choice

  case "$choice" in
    1) start_server 0 ;;
    2) stop_server ;;
    3) stop_server && start_server 1 ;;
    4) show_status_and_token ;;
    5) view_logs ;;
    6) force_kill_all ;;
    7) configure_settings ;;
    0) echo "Keluar dari menu."; exit 0 ;;
    *) echo -e "${RED}Pilihan tidak valid.${NC}" ;;
  esac
done