#!/usr/bin/env bash
# Cek setelah reboot VPS: pixiv.service dan jaga-tunnel.service harus aktif,
# server lokal menjawab, dan log tidak berisi error.
# Jalankan: sudo bash /opt/pixiv-app/pixiv/scripts/cek-vps.sh

set -u

APP_URL="${CEK_APP_URL:-http://127.0.0.1:3000/}"
STATE_DIR="${JAGA_STATE_DIR:-/var/lib/pixiv-jaga}"
FAIL=0

ok() { printf 'OK   %s\n' "$*"; }
bad() { printf 'GAGAL %s\n' "$*"; FAIL=1; }

for svc in pixiv jaga-tunnel; do
  if systemctl is-enabled --quiet "$svc" 2>/dev/null; then
    ok "$svc enabled (ikut jalan saat boot)"
  else
    bad "$svc tidak enabled"
  fi
  if systemctl is-active --quiet "$svc" 2>/dev/null; then
    ok "$svc active"
  else
    bad "$svc tidak active (cek: journalctl -u $svc -b -n 50)"
  fi
done

if curl -fsS -m 5 -o /dev/null "$APP_URL" 2>/dev/null; then
  ok "server lokal menjawab ($APP_URL)"
else
  bad "server lokal tidak menjawab ($APP_URL)"
fi

if [ -s "$STATE_DIR/registered" ]; then
  ok "alamat tunnel sudah terdaftar di Worker"
else
  bad "penanda $STATE_DIR/registered belum ada"
fi

errs="$(journalctl -u pixiv -u jaga-tunnel -b -p err --no-pager -o cat 2>/dev/null || true)"
if [ -z "$errs" ]; then
  ok "journal tidak berisi error sejak boot"
else
  bad "journal berisi error sejak boot:"
  printf '%s\n' "$errs" | tail -n 10
fi

if [ -f "$STATE_DIR/jaga.log" ]; then
  if grep -qE 'Gagal|gagal|tidak bisa dihubungi|masih belum' "$STATE_DIR/jaga.log"; then
    printf 'INFO jaga.log berisi pesan gagal (bisa jadi sudah pulih):\n'
    grep -E 'Gagal|gagal|tidak bisa dihubungi|masih belum' "$STATE_DIR/jaga.log" | tail -n 5
  else
    ok "jaga.log tanpa pesan gagal"
  fi
  printf 'INFO 2 baris terakhir jaga.log:\n'
  tail -n 2 "$STATE_DIR/jaga.log"
fi

if [ "$FAIL" -eq 0 ]; then
  echo "SEMUA CEK LULUS"
else
  echo "ADA CEK YANG GAGAL"
fi
exit "$FAIL"
