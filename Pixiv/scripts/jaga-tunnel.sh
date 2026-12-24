#!/usr/bin/env bash
# Penjaga tunnel: memastikan server Node hidup dan tunnel Pinggy tersambung.
# Kalau tunnel mati (misalnya habis 60 menit), skrip membuat tunnel baru lalu
# mengirim alamat barunya ke Worker Sites lewat POST /api/_target.
# Alamat baru disimpan di D1, jadi link Sites tidak berubah.
#
# Jalankan di latar belakang:
#   setsid nohup pixiv/scripts/jaga-tunnel.sh >/dev/null 2>&1 &
# Hentikan dengan: kill $(cat /tmp/pixiv-jaga/jaga.pid)
#
# Butuh berkas kunci pixiv/.tunnel-key (sama dengan secret TUNNEL_KEY di Sites).

set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_DIR="${JAGA_STATE_DIR:-/tmp/pixiv-jaga}"
SITE_URL="${JAGA_SITE_URL:-https://randomizer-pixiv-r9ut5u-preview.freebuff.site}"
KEY_FILE="${JAGA_KEY_FILE:-$APP_DIR/.tunnel-key}"
LOCAL_URL="http://127.0.0.1:3000"
CHECK_EVERY=20
# 1 = penjaga menyalakan Node sendiri (VM). 0 = Node diurus systemd (VPS).
MANAGE_NODE="${JAGA_MANAGE_NODE:-1}"

mkdir -p "$STATE_DIR"
LOG="$STATE_DIR/jaga.log"
SSH_PID_FILE="$STATE_DIR/ssh.pid"
URL_FILE="$STATE_DIR/url"
# Penanda alamat yang sudah berhasil dikirim: "<url> <versi-worker>".
MARKER_FILE="$STATE_DIR/registered"

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$LOG"
}

if [ ! -f "$KEY_FILE" ]; then
  log "Kunci tidak ada: $KEY_FILE. Buat dulu atau set JAGA_KEY_FILE."
  exit 1
fi
KEY="$(tr -d '\r\n' < "$KEY_FILE")"

echo $$ > "$STATE_DIR/jaga.pid"

check_local() {
  curl -fsS -m 5 -o /dev/null "$LOCAL_URL/" 2>/dev/null
}

start_node() {
  log "Server Node mati. Menyalakan ulang..."
  if [ ! -d "$APP_DIR/node_modules" ]; then
    (cd "$APP_DIR" && npm ci --omit=dev) >> "$STATE_DIR/npm.log" 2>&1
  fi
  (cd "$APP_DIR" && nohup node server.js >> /tmp/pixiv.log 2>&1 &)
  for _ in $(seq 1 15); do
    sleep 2
    if check_local; then
      log "Server Node hidup lagi."
      return 0
    fi
  done
  log "Server Node masih belum bisa dihubungi."
  return 1
}

check_tunnel() {
  local u="$1"
  [ -n "$u" ] || return 1
  curl -fsS -m 12 -o /dev/null -H "X-Pinggy-No-Screen: true" -H "User-Agent: Mozilla/5.0" "$u/" 2>/dev/null
}

json_field() {
  printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"
}

worker_info() {
  curl -fsS -m 15 -A "Mozilla/5.0" \
    -H "x-tunnel-key: $KEY" \
    "$SITE_URL/api/_target" 2>/dev/null
}

register_target() {
  local u="$1"
  local body resp ver
  body="$(printf '{"url":"%s"}' "$u")"
  resp="$(curl -fsS -m 20 -A "Mozilla/5.0" -X POST \
    -H "content-type: application/json" \
    -H "x-tunnel-key: $KEY" \
    --data "$body" \
    "$SITE_URL/api/_target" 2>/dev/null)" || return 1
  case "$resp" in
    *'"ok":true'*) ;;
    *) return 1 ;;
  esac
  ver="$(json_field "$resp" version)"
  # Penanda ditulis hanya setelah Worker membalas sukses, supaya tidak diulang terus.
  printf '%s %s\n' "$u" "${ver:-unknown}" > "$MARKER_FILE"
  return 0
}

start_tunnel() {
  local old_pid tlog url
  old_pid="$(cat "$SSH_PID_FILE" 2>/dev/null || true)"
  if [ -n "${old_pid:-}" ] && kill -0 "$old_pid" 2>/dev/null; then
    kill "$old_pid" 2>/dev/null || true
    sleep 1
  fi
  tlog="$STATE_DIR/pinggy.log"
  : > "$tlog"
  nohup ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
    -p 443 -R0:127.0.0.1:3000 a.pinggy.io >> "$tlog" 2>&1 &
  echo $! > "$SSH_PID_FILE"

  for _ in $(seq 1 20); do
    sleep 2
    url="$(grep -oE 'https://[a-z0-9.-]+\.free\.pinggy\.net' "$tlog" | head -n 1)"
    if [ -n "$url" ]; then
      sleep 2
      if check_tunnel "$url"; then
        echo "$url" > "$URL_FILE"
        log "Tunnel baru aktif: $url"
        if register_target "$url"; then
          log "Alamat baru sudah dikirim ke Worker Sites."
        else
          log "Gagal mengirim alamat baru ke Worker. Coba lagi di putaran berikutnya."
        fi
        return 0
      fi
    fi
  done
  log "Tunnel baru gagal tersambung. Coba lagi di putaran berikutnya."
  return 1
}

log "Penjaga mulai (PID $$)."
while true; do
  if [ "$MANAGE_NODE" = "1" ]; then
    if ! check_local; then
      start_node
    fi
  elif ! check_local; then
    log "Server Node belum bisa dihubungi; tunggu service pixiv menyalakannya."
    sleep "$CHECK_EVERY"
    continue
  fi

  cur_url="$(cat "$URL_FILE" 2>/dev/null || true)"
  ssh_pid="$(cat "$SSH_PID_FILE" 2>/dev/null || true)"
  alive=0
  if [ -n "${ssh_pid:-}" ] && kill -0 "$ssh_pid" 2>/dev/null; then
    alive=1
  fi
  if [ "$alive" -eq 1 ] && check_tunnel "$cur_url"; then
    # Tunnel hidup. Kirim alamat ke Worker hanya bila belum pernah sukses,
    # tunnel berganti, atau Worker baru di-deploy (versinya berubah).
    marker_url=""
    marker_ver=""
    if [ -f "$MARKER_FILE" ]; then
      read -r marker_url marker_ver < "$MARKER_FILE" || true
    fi
    info="$(worker_info || true)"
    w_url="$(json_field "$info" target)"
    w_ver="$(json_field "$info" version)"
    if [ -z "$w_ver" ] || [ "$marker_url" != "$cur_url" ] || [ "$marker_ver" != "$w_ver" ] || [ "$w_url" != "$cur_url" ]; then
      if register_target "$cur_url"; then
        log "Alamat $cur_url terdaftar di Worker (versi $w_ver)."
      else
        log "Gagal mengirim alamat ke Worker; coba lagi di putaran berikutnya."
      fi
    fi
  else
    log "Tunnel mati atau tidak merespons. Membuat tunnel baru..."
    start_tunnel
  fi

  sleep "$CHECK_EVERY"
done
