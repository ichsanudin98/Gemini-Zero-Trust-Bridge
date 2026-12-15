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
if [ -n "${ZT_BRIDGE_RUNTIME_DIR:-}" ]; then
  RUNTIME_DIR="$ZT_BRIDGE_RUNTIME_DIR"
elif [ -d "/dev/shm" ] && [ -w "/dev/shm" ]; then
  RUNTIME_DIR="/dev/shm/gemini-zt-bridge-${UID:-$(id -u)}"
else
  RUNTIME_DIR="/tmp/gemini-zt-bridge-${UID:-$(id -u)}"
fi
SESSIONS_DIR="$RUNTIME_DIR/sessions"
if [ -L "$RUNTIME_DIR" ] || [ -L "$SESSIONS_DIR" ]; then
  echo "Runtime directory tidak boleh berupa symlink." >&2
  exit 1
fi
if [ -e "$RUNTIME_DIR" ] && [ ! -O "$RUNTIME_DIR" ]; then
  echo "Runtime directory bukan milik user ini." >&2
  exit 1
fi
mkdir -p "$SESSIONS_DIR"
chmod 700 "$RUNTIME_DIR" "$SESSIONS_DIR"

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
  DEFAULT_TIMEOUT="30000"
  [ -f "$CONFIG_FILE" ] || return 0
  while IFS='=' read -r key val; do
    case "$key" in
      EXT_IDS) EXT_IDS="$val" ;;
      DEFAULT_WORKSPACE) DEFAULT_WORKSPACE="$val" ;;
      DEFAULT_PORT) DEFAULT_PORT="${val:-43110}" ;;
      DEFAULT_DOCKER) DEFAULT_DOCKER="$val" ;;
      DEFAULT_TIMEOUT) DEFAULT_TIMEOUT="${val:-30000}" ;;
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
DEFAULT_TIMEOUT=${DEFAULT_TIMEOUT//$'\n'/}
EOF
}

# --- Helper Sistem & Multi-Session ---
expand_path() {
  local p="$1"
  echo "${p/#\~/$HOME}"
}

copy_to_clipboard() {
  [ "${ZT_BRIDGE_NO_CLIPBOARD:-0}" = "1" ] && return 1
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

pid_file_of()  { echo "$SESSIONS_DIR/$1.pid"; }
log_file_of()  { echo "$SESSIONS_DIR/$1.log"; }
meta_file_of() { echo "$SESSIONS_DIR/$1.meta"; }

cleanup_port_runtime() {
  local p="$1"
  rm -f "$(pid_file_of "$p")" "$(log_file_of "$p")" "$(meta_file_of "$p")"
}

is_port_running() {
  local p="$1"
  local pf
  pf="$(pid_file_of "$p")"
  [ -f "$pf" ] || return 1
  local pid
  pid="$(cat "$pf" 2>/dev/null)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  if kill -0 "$pid" 2>/dev/null; then
    local cmd
    cmd="$(ps -p "$pid" -o args= 2>/dev/null || true)"
    if [[ "$cmd" == *"$SERVER_JS"* ]]; then
      return 0
    fi
  fi
  return 1
}

prune_stale_sessions() {
  local pf p
  for pf in "$SESSIONS_DIR"/*.pid; do
    [ -e "$pf" ] || continue
    p="$(basename "$pf" .pid)"
    if ! is_port_running "$p"; then
      cleanup_port_runtime "$p"
    fi
  done
}

list_active_ports() {
  prune_stale_sessions
  local pf ports=()
  for pf in "$SESSIONS_DIR"/*.pid; do
    [ -e "$pf" ] || continue
    ports+=("$(basename "$pf" .pid)")
  done
  if [ "${#ports[@]}" -gt 0 ]; then
    printf '%s\n' "${ports[@]}" | sort -n
  fi
}

load_meta_of() {
  local p="$1"
  ACTIVE_WORKSPACE=""
  ACTIVE_PORT="$p"
  ACTIVE_DOCKER=""
  ACTIVE_TIMEOUT="30000"
  local mf
  mf="$(meta_file_of "$p")"
  [ -f "$mf" ] || return 0
  while IFS='=' read -r key val; do
    case "$key" in
      ACTIVE_WORKSPACE) ACTIVE_WORKSPACE="$val" ;;
      ACTIVE_PORT) ACTIVE_PORT="$val" ;;
      ACTIVE_DOCKER) ACTIVE_DOCKER="$val" ;;
      ACTIVE_TIMEOUT) ACTIVE_TIMEOUT="${val:-30000}" ;;
    esac
  done < "$mf"
}

get_token_of() {
  local lf
  lf="$(log_file_of "$1")"
  [ -f "$lf" ] || return 1
  grep -m1 -oE 'Token[[:space:]]*:[[:space:]]*[0-9a-f]+' "$lf" \
    | awk -F': ' '{print $2}' \
    | tr -d '[:space:]'
}

is_port_free() {
  local p="$1"
  node -e '
    const net = require("node:net");
    const s = net.createServer();
    s.once("error", () => process.exit(1));
    s.once("listening", () => s.close(() => process.exit(0)));
    s.listen(Number(process.argv[1]), "127.0.0.1");
  ' "$p" 2>/dev/null
}

find_next_free_port() {
  local start_port="${1:-43110}"
  local p="$start_port"
  for _ in $(seq 0 50); do
    if ! is_port_running "$p" && is_port_free "$p"; then
      echo "$p"
      return 0
    fi
    p=$((p + 1))
  done
  return 1
}

find_port_by_workspace() {
  local target="$1"
  local p
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    load_meta_of "$p"
    if [ "$ACTIVE_WORKSPACE" = "$target" ]; then
      echo "$p"
      return 0
    fi
  done < <(list_active_ports)
  return 1
}

# Memilih port sesi secara interaktif bila lebih dari 1 sesi aktif
PICKED_PORT=""
pick_session_port() {
  local arg_port="${1:-}"
  PICKED_PORT=""

  if [ -n "$arg_port" ]; then
    if is_port_running "$arg_port"; then
      PICKED_PORT="$arg_port"
      return 0
    fi
    echo -e "${RED}Tidak ada sesi aktif di port $arg_port.${NC}"
    return 1
  fi

  local ports=()
  local p
  while IFS= read -r p; do
    [ -n "$p" ] && ports+=("$p")
  done < <(list_active_ports)

  if [ "${#ports[@]}" -eq 0 ]; then
    echo -e "${YELLOW}Tidak ada sesi server yang sedang berjalan.${NC}"
    return 1
  fi

  if [ "${#ports[@]}" -eq 1 ]; then
    PICKED_PORT="${ports[0]}"
    return 0
  fi

  echo -e "\n${CYAN}Pilih sesi aktif:${NC}"
  local i=1
  for p in "${ports[@]}"; do
    load_meta_of "$p"
    echo -e "  ${i}) Port ${CYAN}$p${NC} | $(basename "$ACTIVE_WORKSPACE") ${DIM}($ACTIVE_WORKSPACE)${NC}"
    i=$((i + 1))
  done
  read -r -p "Pilih nomor [1-${#ports[@]}] atau ketik nomor port: " sel
  if [[ "$sel" =~ ^[0-9]+$ ]]; then
    if [ "$sel" -ge 1 ] && [ "$sel" -le "${#ports[@]}" ]; then
      PICKED_PORT="${ports[$((sel - 1))]}"
      return 0
    elif is_port_running "$sel"; then
      PICKED_PORT="$sel"
      return 0
    fi
  fi
  echo -e "${RED}Pilihan tidak valid.${NC}"
  return 1
}

# --- Aksi Utama ---
configure_settings() {
  load_config
  echo -e "\n${CYAN}=== Konfigurasi Default (tersimpan di ~/.config) ===${NC}"
  read -r -p "Extension ID(s) [pisah koma jika >1] (${EXT_IDS:-wajib diisi}): " input_ext
  [ -n "$input_ext" ] && EXT_IDS="$input_ext"

  read -r -p "Default Workspace Path (${DEFAULT_WORKSPACE:-kosong}): " input_ws
  [ -n "$input_ws" ] && DEFAULT_WORKSPACE="$input_ws"

  read -r -p "Start Port Default (${DEFAULT_PORT:-43110}): " input_port
  [ -n "$input_port" ] && DEFAULT_PORT="$input_port"

  read -r -p "Default Docker Image [ketik 'off' untuk matikan] (${DEFAULT_DOCKER:-OFF}): " input_docker
  if [ "$input_docker" = "off" ] || [ "$input_docker" = "OFF" ]; then
    DEFAULT_DOCKER=""
  elif [ -n "$input_docker" ]; then
    DEFAULT_DOCKER="$input_docker"
  fi

  read -r -p "Default Command Timeout ms [100-300000] (${DEFAULT_TIMEOUT:-30000}): " input_timeout
  if [ -n "$input_timeout" ]; then
    if [[ "$input_timeout" =~ ^[0-9]+$ ]] && [ "$input_timeout" -ge 100 ] && [ "$input_timeout" -le 300000 ]; then
      DEFAULT_TIMEOUT="$input_timeout"
    else
      echo -e "${YELLOW}Timeout tidak valid (gunakan 100-300000 ms); mempertahankan nilai lama.${NC}"
    fi
  fi

  save_config
  echo -e "${GREEN}Konfigurasi disimpan ke $CONFIG_FILE${NC}"
}

start_server() {
  local quick_mode="${1:-0}"
  local arg_ws="${2:-}"
  local arg_port="${3:-}"
  local restart_docker="${4-__default__}"
  local restart_timeout="${5-__default__}"
  load_config
  prune_stale_sessions

  if [ ! -f "$SERVER_JS" ]; then
    echo -e "${RED}Error: $SERVER_JS tidak ditemukan.${NC}"
    return 1
  fi

  if [ -z "$EXT_IDS" ]; then
    echo -e "${YELLOW}Extension ID belum diset (setup pertama kali).${NC}"
    read -r -p "Masukkan Chrome Extension ID: " EXT_IDS
    if [ -z "$EXT_IDS" ]; then
      echo -e "${RED}Dibatalkan: Extension ID wajib diisi.${NC}"
      return 1
    fi
  fi

  local ws="${arg_ws:-$DEFAULT_WORKSPACE}"
  local docker_img="$DEFAULT_DOCKER"
  [ "$restart_docker" != "__default__" ] && docker_img="$restart_docker"
  local cmd_timeout="${ZT_COMMAND_TIMEOUT:-${DEFAULT_TIMEOUT:-30000}}"
  [ "$restart_timeout" != "__default__" ] && cmd_timeout="$restart_timeout"
  if ! [[ "$cmd_timeout" =~ ^[0-9]+$ ]] || [ "$cmd_timeout" -lt 100 ] || [ "$cmd_timeout" -gt 300000 ]; then
    echo -e "${RED}Command timeout tidak valid: $cmd_timeout (harus 100-300000 ms).${NC}"
    return 1
  fi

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
  resolved_ws="$(cd "$resolved_ws" && pwd -P)"

  # Cek apakah workspace yang sama sudah berjalan
  local existing_port
  existing_port="$(find_port_by_workspace "$resolved_ws" || true)"
  if [ -n "$existing_port" ]; then
    echo -e "${YELLOW}Workspace ini sudah aktif di port $existing_port!${NC}"
    show_session_detail "$existing_port"
    return 0
  fi

  local suggested_port
  suggested_port="$(find_next_free_port "${DEFAULT_PORT:-43110}")" || {
    echo -e "${RED}Tidak menemukan port kosong mulai dari ${DEFAULT_PORT:-43110}.${NC}"
    return 1
  }

  local port="${arg_port:-$suggested_port}"
  if [ "$quick_mode" != "1" ] && [ -z "$arg_port" ]; then
    read -r -p "Port Lokal [${suggested_port}]: " input_port
    [ -n "$input_port" ] && port="$input_port"
  fi

  if ! [[ "$port" =~ ^[0-9]+$ ]] || [ "$port" -lt 1024 ] || [ "$port" -gt 65535 ]; then
    echo -e "${RED}Port tidak valid: $port${NC}"
    return 1
  fi

  if is_port_running "$port" || ! is_port_free "$port"; then
    echo -e "${RED}Port $port sedang dipakai. Gunakan port lain (mis. $suggested_port).${NC}"
    return 1
  fi

  DEFAULT_WORKSPACE="$ws"
  save_config

  local args=("$SERVER_JS" "--workspace" "$resolved_ws" "--ext-id" "$EXT_IDS" "--port" "$port" "--command-timeout" "$cmd_timeout")
  if [ -n "$docker_img" ]; then
    args+=("--docker" "$docker_img")
  fi

  local pf lf mf
  pf="$(pid_file_of "$port")"
  lf="$(log_file_of "$port")"
  mf="$(meta_file_of "$port")"

  : > "$lf"
  nohup node "${args[@]}" > "$lf" 2>&1 < /dev/null &
  local pid=$!
  echo "$pid" > "$pf"

  cat > "$mf" <<EOF
ACTIVE_WORKSPACE=$resolved_ws
ACTIVE_PORT=$port
ACTIVE_DOCKER=$docker_img
ACTIVE_TIMEOUT=$cmd_timeout
EOF

  local token=""
  for _ in $(seq 1 30); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo -e "${RED}Server gagal menyala. Log error:${NC}"
      cat "$lf"
      cleanup_port_runtime "$port"
      return 1
    fi
    token="$(get_token_of "$port" || true)"
    [ -n "$token" ] && break
    sleep 0.1
  done

  if [ -z "$token" ]; then
    echo -e "${RED}Timeout membaca token dari server. Cek log:${NC}"
    cat "$lf"
    return 1
  fi

  echo -e "\n${GREEN}✅ Zero Trust Bridge v2 AKTIF!${NC}"
  echo -e "   Workspace : $(basename "$resolved_ws") ${DIM}($resolved_ws)${NC}"
  echo -e "   Port      : ${CYAN}$port${NC} (PID $pid)"

  local connection_code="ztbridge:v1:$port:$token"
  echo -e "   Koneksi   : ${CYAN}$connection_code${NC}"
  if copy_to_clipboard "$connection_code"; then
    echo -e "   Clipboard : ${GREEN}Kode koneksi tersalin! Tempel di Popup Extension, lalu klik Hubungkan.${NC}"
  else
    echo -e "   Clipboard : ${DIM}(Install xclip/wl-clipboard jika ingin auto-copy)${NC}"
  fi
}

stop_single_port() {
  local port="$1"
  if ! is_port_running "$port"; then
    cleanup_port_runtime "$port"
    echo -e "${YELLOW}Port $port tidak sedang berjalan.${NC}"
    return 0
  fi

  local pid
  pid="$(cat "$(pid_file_of "$port")")"
  echo -e "Menghentikan server port $port (PID $pid)..."
  kill "$pid" 2>/dev/null || true

  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done

  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
  fi

  cleanup_port_runtime "$port"
  echo -e "${GREEN}✅ Port $port berhenti & token RAM dibersihkan.${NC}"
}

stop_server() {
  local target="${1:-}"
  if [ "$target" = "all" ]; then
    local p any=0
    while IFS= read -r p; do
      [ -n "$p" ] || continue
      stop_single_port "$p"
      any=1
    done < <(list_active_ports)
    [ "$any" -eq 0 ] && echo -e "${YELLOW}Tidak ada sesi aktif.${NC}"
    return 0
  fi

  if pick_session_port "$target"; then
    stop_single_port "$PICKED_PORT"
  fi
}

restart_server() {
  local target="${1:-}"
  if ! pick_session_port "$target"; then
    return 1
  fi
  local p="$PICKED_PORT"
  load_meta_of "$p"
  local ws="$ACTIVE_WORKSPACE"
  local docker_img="$ACTIVE_DOCKER"
  local cmd_timeout="$ACTIVE_TIMEOUT"
  stop_single_port "$p"
  start_server 1 "$ws" "$p" "$docker_img" "$cmd_timeout"
}

force_kill_all() {
  local p any=0
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if is_port_running "$p"; then
      stop_single_port "$p"
      any=1
    fi
  done < <(list_active_ports)
  [ "$any" -eq 0 ] && echo -e "${YELLOW}Tidak ada sesi Bridge terkelola yang aktif.${NC}"
  [ "$any" -eq 1 ] && echo -e "${GREEN}✅ Semua sesi Bridge terkelola dihentikan & runtime dibersihkan.${NC}"
  return 0
}

show_session_detail() {
  local p="$1"
  load_meta_of "$p"
  local pid token
  pid="$(cat "$(pid_file_of "$p")")"
  token="$(get_token_of "$p" || true)"

  echo -e "\n${GREEN}Status    : RUNNING (Port $p | PID $pid)${NC}"
  echo -e "Workspace : ${ACTIVE_WORKSPACE:-unknown}"
  echo -e "Docker    : ${ACTIVE_DOCKER:-OFF}"
  echo -e "Timeout   : ${ACTIVE_TIMEOUT:-30000} ms"
  echo -e "Log (RAM) : $(log_file_of "$p")"

  local connection_code="ztbridge:v1:$p:$token"
  if [ -n "$token" ]; then echo -e "Koneksi   : ${CYAN}$connection_code${NC}"; fi
  if [ -n "$token" ] && copy_to_clipboard "$connection_code"; then
    echo -e "Clipboard : ${GREEN}Kode koneksi port $p disalin ke clipboard!${NC}"
  fi
}

show_status_and_token() {
  local target="${1:-}"
  if pick_session_port "$target"; then
    show_session_detail "$PICKED_PORT"
  fi
}

view_logs() {
  local target="${1:-}"
  if ! pick_session_port "$target"; then
    return 1
  fi
  local lf
  lf="$(log_file_of "$PICKED_PORT")"
  echo -e "${CYAN}--- Live Audit Log Port $PICKED_PORT (Tekan Ctrl+C untuk kembali, server tetap jalan) ---${NC}"
  trap 'true' INT
  tail -n 30 -f "$lf"
  trap - INT
  echo ""
}

pack_release_bundles() {
  local out_dir="$1"
  local version="$2"
  mkdir -p "$out_dir"
  local stage_dir
  stage_dir="$(mktemp -d)"

  local ext_name="zero-trust-bridge-extension-v${version}"
  local full_name="zero-trust-bridge-v${version}"

  cp -R "$SCRIPT_DIR/extension" "$stage_dir/$ext_name"
  mkdir -p "$stage_dir/$full_name"
  cp -R "$SCRIPT_DIR/extension" "$SCRIPT_DIR/server" "$SCRIPT_DIR/zt-bridge.sh" "$SCRIPT_DIR/README.md" "$stage_dir/$full_name/"
  chmod +x "$stage_dir/$full_name/zt-bridge.sh"

  if command -v zip >/dev/null 2>&1; then
    (cd "$stage_dir" && zip -rq "$out_dir/${ext_name}.zip" "$ext_name")
  else
    tar -czf "$out_dir/${ext_name}.tar.gz" -C "$stage_dir" "$ext_name"
  fi
  tar -czf "$out_dir/${full_name}.tar.gz" -C "$stage_dir" "$full_name"
  rm -rf "$stage_dir"
}

create_github_release() {
  local mode="${1:-prerelease}"
  local custom_tag="${2:-}"
  local pre_flag=()

  case "$mode" in
    prerelease|--prerelease|pre) pre_flag=(--prerelease) ;;
    release|--release|stable)    pre_flag=() ;;
    v*|[0-9]*)
      custom_tag="$mode"
      mode="prerelease"
      pre_flag=(--prerelease)
      ;;
    *)
      echo -e "${RED}Mode tidak dikenal: $mode. Gunakan: prerelease | release${NC}" >&2
      return 1
      ;;
  esac

  if ! command -v gh >/dev/null 2>&1; then
    echo -e "${RED}GitHub CLI (gh) belum terpasang. Install gh lalu jalankan: gh auth login${NC}" >&2
    return 1
  fi
  if ! gh auth status >/dev/null 2>&1; then
    echo -e "${RED}gh belum login. Jalankan: gh auth login${NC}" >&2
    return 1
  fi
  if [ -n "$(git -C "$SCRIPT_DIR" status --porcelain)" ]; then
    echo -e "${RED}Working tree masih kotor. Commit/stash perubahan dulu sebelum release.${NC}" >&2
    return 1
  fi

  local branch version tag tmp_out
  branch="$(git -C "$SCRIPT_DIR" rev-parse --abbrev-ref HEAD)"
  version="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version)" "$SCRIPT_DIR/extension/manifest.json")"
  tag="${custom_tag:-v$version}"

  echo -e "${CYAN}Push branch '$branch' ke origin...${NC}"
  git -C "$SCRIPT_DIR" push -u origin "$branch" || return 1

  tmp_out="$(mktemp -d)"
  trap 'rm -rf "$tmp_out"' RETURN
  pack_release_bundles "$tmp_out" "$version"

  echo -e "${CYAN}Membuat GitHub ${mode} '$tag' dari branch '$branch'...${NC}"
  gh -R "$(git -C "$SCRIPT_DIR" remote get-url origin)" release create "$tag" \
    "$tmp_out"/* \
    --target "$branch" \
    --title "Zero Trust Bridge $tag ($branch)" \
    --generate-notes \
    "${pre_flag[@]}"
}

interactive_release_menu() {
  local version branch
  version="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version)" "$SCRIPT_DIR/extension/manifest.json")"
  branch="$(git -C "$SCRIPT_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "unknown")"

  echo -e "\n${CYAN}--- Bundle & GitHub Release ---${NC}"
  echo -e " Branch aktif : ${CYAN}$branch${NC}"
  echo -e " Versi        : ${CYAN}v$version${NC}"
  echo " 1) GitHub Pre-release (cocok untuk branch non-main)"
  echo " 2) GitHub Release (stabil)"
  echo " 3) Pack bundle lokal saja (.zip & .tar.gz)"
  echo " 0) Kembali"
  read -r -p "Pilih [0-3]: " r_choice || return 0

  case "$r_choice" in
    1|2)
      local mode="prerelease"
      [ "$r_choice" = "2" ] && mode="release"
      local default_tag="v${version}"
      local tag_input
      read -r -p "Tag release [${default_tag}]: " tag_input
      create_github_release "$mode" "${tag_input:-$default_tag}"
      ;;
    3)
      local out_input
      read -r -p "Folder output [/tmp/ztb-dist]: " out_input
      local out_dir
      out_dir="$(expand_path "${out_input:-/tmp/ztb-dist}")"
      pack_release_bundles "$out_dir" "$version"
      echo -e "${GREEN}✅ Bundle dibuat di $out_dir:${NC}"
      ls -1 "$out_dir"
      ;;
    0|"") return 0 ;;
    *) echo -e "${RED}Pilihan tidak valid.${NC}" ;;
  esac
}

# --- Mode Subcommand Langsung ---
case "${1:-}" in
  start)   start_server 1 "${2:-}" "${3:-}"; exit $? ;;
  stop)    stop_server "${2:-}"; exit $? ;;
  restart) restart_server "${2:-}"; exit $? ;;
  kill)    force_kill_all; exit $? ;;
  status|token) show_status_and_token "${2:-}"; exit $? ;;
  logs)    view_logs "${2:-}"; exit $? ;;
  config)  configure_settings; exit $? ;;
  install-native-host) load_config; exec node "$SCRIPT_DIR/server/native-host.mjs" --install --ext-id "${2:-$EXT_IDS}" ;;
  uninstall-native-host) exec node "$SCRIPT_DIR/server/native-host.mjs" --uninstall ;;
  mcp)     shift; exec node "$SCRIPT_DIR/server/mcp.mjs" "$@" ;;
  mcp-config)
    ws_dir="${2:-$PWD}"
    ws_dir="$(expand_path "$ws_dir")"
    ws_dir="$(cd -P "$ws_dir" 2>/dev/null && pwd || echo "$ws_dir")"
    node -e 'const [ws, entry] = process.argv.slice(1); console.log(JSON.stringify({ mcpServers: { "zero-trust-bridge": { command: process.execPath, args: [entry, "--workspace", ws] } } }, null, 2));' "$ws_dir" "$SCRIPT_DIR/server/mcp.mjs"
    exit 0 ;;
esac

# --- Menu Interaktif Multi-Workspace ---
while true; do
  load_config
  prune_stale_sessions
  echo -e "\n${CYAN}==================================================${NC}"
  echo -e "${CYAN}   🛡️  ZERO TRUST BRIDGE (MULTI-WORKSPACE)${NC}"
  echo -e "${CYAN}==================================================${NC}"

  active_ports=()
  while IFS= read -r p; do
    [ -n "$p" ] && active_ports+=("$p")
  done < <(list_active_ports)

  if [ "${#active_ports[@]}" -gt 0 ]; then
    echo -e " Sesi Aktif (${GREEN}${#active_ports[@]}${NC}):"
    for p in "${active_ports[@]}"; do
      load_meta_of "$p"
      pid="$(cat "$(pid_file_of "$p")")"
      echo -e "   ${GREEN}●${NC} :${CYAN}$p${NC}  $(basename "$ACTIVE_WORKSPACE")  ${DIM}(PID $pid | $ACTIVE_WORKSPACE)${NC}"
    done
  else
    echo -e " Status    : ${RED}○ STOPPED${NC}"
    echo -e " Default   : ${DIM}${DEFAULT_WORKSPACE:-belum diset}${NC}"
  fi

  echo -e "${CYAN}--------------------------------------------------${NC}"
  echo " 1) Start Workspace Baru (otomatis cari port kosong)"
  echo " 2) Stop 1 Workspace"
  echo " 3) Stop Semua Workspace"
  echo " 4) Restart 1 Workspace (generate token baru)"
  echo " 5) Status & Copy Token Sesi"
  echo " 6) Lihat Live Audit Log"
  echo " 7) Force Kill Semua Sesi Bridge Terkelola"
  echo " 8) Ubah Config Default (Ext ID, Port, Docker)"
  echo " 9) Buat Bundle / GitHub Release (Pre-release / Release)"
  echo " 0) Keluar (semua server tetap jalan di background)"
  echo -e "${CYAN}--------------------------------------------------${NC}"
  read -r -p "Pilih menu [0-9]: " choice || exit 0

  case "$choice" in
    1) start_server 0 ;;
    2) stop_server ;;
    3) stop_server all ;;
    4) restart_server ;;
    5) show_status_and_token ;;
    6) view_logs ;;
    7) force_kill_all ;;
    8) configure_settings ;;
    9) interactive_release_menu ;;
    0) echo "Keluar dari menu."; exit 0 ;;
    *) echo -e "${RED}Pilihan tidak valid.${NC}" ;;
  esac
done
