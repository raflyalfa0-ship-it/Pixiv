#!/usr/bin/env bash
# Pasang pixiv.service dan jaga-tunnel.service di VM yang memakai systemd.
# Jalankan dari folder proyek: sudo bash pixiv/deploy/vm-install.sh
# Hentikan dulu node dan skrip penjaga yang dijalankan manual agar tidak ganda.

set -euo pipefail

if ! command -v systemctl >/dev/null 2>&1 || [ ! -d /run/systemd/system ]; then
  echo "GAGAL: mesin ini tidak memakai systemd. Service tidak bisa dipasang." >&2
  exit 1
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "GAGAL: jalankan dengan sudo." >&2
  exit 1
fi

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
PIXIV_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
USER_NAME="${SUDO_USER:-$(id -un)}"
NODE_BIN="$(command -v node || true)"

if [ -z "$NODE_BIN" ]; then
  echo "GAGAL: node tidak ditemukan di PATH." >&2
  exit 1
fi
if [ ! -f "$PIXIV_DIR/.tunnel-key" ]; then
  echo "GAGAL: $PIXIV_DIR/.tunnel-key tidak ada." >&2
  exit 1
fi
chmod +x "$PIXIV_DIR/scripts/jaga-tunnel.sh"

esc() { printf '%s' "$1" | sed 's/[&|\\]/\\&/g'; }

install_unit() {
  local src="$1" dst="$2"
  sed \
    -e "s|__USER__|$(esc "$USER_NAME")|g" \
    -e "s|__PIXIV_DIR__|$(esc "$PIXIV_DIR")|g" \
    -e "s|__NODE_BIN__|$(esc "$NODE_BIN")|g" \
    "$src" > "$dst"
  chmod 644 "$dst"
}

install_unit "$DEPLOY_DIR/vm/pixiv.service.in" /etc/systemd/system/pixiv.service
install_unit "$DEPLOY_DIR/vm/jaga-tunnel.service.in" /etc/systemd/system/jaga-tunnel.service

systemctl daemon-reload
systemctl enable --now pixiv.service
systemctl enable --now jaga-tunnel.service

echo "Terpasang. Cek status:"
systemctl --no-pager --full status pixiv.service jaga-tunnel.service || true
echo "Log: journalctl -u pixiv -u jaga-tunnel -f"
echo "Cek setelah reboot: sudo bash $PIXIV_DIR/scripts/cek-vps.sh"
