# Panduan deploy permanen

Tujuan: server Node selalu jalan, URL tunnel tetap, dan URL Sites tidak perlu diganti.

Ada dua bagian yang harus permanen:

1. **Server Node** (`server.js`) yang memanggil Pixiv.
2. **Tunnel** dari internet ke server Node.

Worker Sites hanya meneruskan permintaan ke alamat di `TARGET_URL`. Selama alamat itu
tidak berubah, Worker dan URL Sites tidak perlu diubah lagi.

> Penting: VM tempat chat ini berjalan bersifat sementara. Proses di dalamnya bisa hilang
> saat VM diarsipkan. Untuk permanen, jalankan server Node di mesin yang selalu menyala:
> VPS kecil, mini PC, atau hosting Node.

## Ringkasan alur

```
Browser → URL Sites (tetap) → Worker Sites → TARGET_URL (tetap) → server Node → Pixiv
```

## Opsi A (disarankan): VPS/mini PC + Cloudflare Tunnel bernama

Cara ini memakai domain sendiri di Cloudflare. Tunnel bernama punya hostname tetap,
misalnya `https://pixiv-api.domainkamu.com`, dan jalan sebagai service yang otomatis
restart.

### 1. Siapkan server Node

Di mesin yang selalu menyala (Node.js 18+ dan git):

```bash
git clone <repo> /opt/pixiv-app   # atau salin folder pixiv ke /opt/pixiv-app
cd /opt/pixiv-app/pixiv
npm install --omit=dev
```

Uji sebentar:

```bash
PORT=3000 node server.js
# buka http://127.0.0.1:3000 di mesin itu, lalu Ctrl+C
```

Pasang sebagai service systemd supaya jalan terus dan restart kalau mati:

```bash
sudo cp deploy/pixiv.service /etc/systemd/system/pixiv.service
# sesuaikan WorkingDirectory dan User di file itu bila perlu
sudo systemctl daemon-reload
sudo systemctl enable --now pixiv
sudo systemctl status pixiv
```

Log: `journalctl -u pixiv -f`.

Cookie dewasa permanen (opsional): buat file `/etc/pixiv-app.env` berisi
`PIXIV_COOKIE=PHPSESSID=...` dengan izin `600`, lalu arahkan service ke file itu.
Jangan simpan cookie di repo.

### 2. Buat tunnel bernama (URL tetap)

1. Buka Cloudflare Zero Trust → **Networks → Tunnels → Create a tunnel**.
2. Pilih **Cloudflared**, beri nama, lalu lanjut.
3. Di bagian **Public hostname**, isi:
   - Subdomain: `pixiv-api`
   - Domain: domain kamu
   - Service: `http://127.0.0.1:3000`
   Simpan. Hostname ini yang tidak akan berubah.
4. Ikuti perintah instalasi yang ditampilkan Cloudflare di mesin server (service
   `cloudflared` dipasang dan jalan otomatis).
5. Uji dari komputer lain: `curl -I https://pixiv-api.domainkamu.com/` harus membalas
   `200`.

Alternatif tanpa dashboard: `deploy/cloudflared-config.yml` berisi contoh config untuk
`cloudflared tunnel create`, `cloudflared tunnel route dns`, dan
`cloudflared service install`.

### 3. Arahkan Worker Sites ke hostname tetap

Di panel Sites → project `randomizer-pixiv` → **Secrets**, tambahkan:

```
TARGET_URL = https://pixiv-api.domainkamu.com
```

Worker membaca `env.TARGET_URL` lebih dulu daripada nilai bawaan di `worker.js`.
Setelah secret disimpan, deploy ulang Sites satu kali (atau kalau nilainya sama dengan
URL lama, tidak perlu deploy). Mulai saat itu URL tunnel boleh berubah kapan saja tanpa
menyentuh kode Worker.

Bisa juga lewat secret Sites dari chat: simpan URL di sebuah file di workspace, lalu
minta saya set secret `TARGET_URL` dari file itu. Jangan menempel cookie atau token di chat.

### Opsi A2: VPS + Pinggy + skrip penjaga (tanpa domain)

Kalau belum punya domain atau Cloudflare, jalankan server Node dan skrip penjaga di VPS.
Alamat Pinggy tetap berganti tiap jam, tetapi skrip penjaga membuat tunnel baru dan
mendaftarkannya ke D1 lewat `POST /api/_target`. URL Sites tetap sama.

1. Salin folder `pixiv/` ke `/opt/pixiv-app/pixiv` di VPS, lalu jalankan
   `cd /opt/pixiv-app/pixiv && npm install --omit=dev`.
2. Buat user `pixiv` dan siapkan service Node seperti di langkah 1 Opsi A
   (`deploy/pixiv.service`). Jalankan `sudo systemctl enable --now pixiv`.
3. Salin isi `pixiv/.tunnel-key` dari mesin lama ke VPS lewat `scp` (jangan lewat chat):

   ```bash
   scp pixiv/.tunnel-key user@vps:/tmp/tunnel-key
   # di VPS:
   sudo mv /tmp/tunnel-key /etc/pixiv-jaga.key
   sudo chown pixiv:pixiv /etc/pixiv-jaga.key
   sudo chmod 600 /etc/pixiv-jaga.key
   ```

4. Pasang service penjaga:

   ```bash
   sudo cp /opt/pixiv-app/pixiv/deploy/jaga-tunnel.service /etc/systemd/system/
   # sesuaikan WorkingDirectory, ExecStart, JAGA_SITE_URL, dan JAGA_KEY_FILE bila perlu
   sudo systemctl daemon-reload
   sudo systemctl enable --now jaga-tunnel
   sudo systemctl status jaga-tunnel
   ```

   Service ini memakai `JAGA_MANAGE_NODE=0`, jadi Node hanya diurus `pixiv.service` dan
tidak dinyalakan ganda. State dan penanda disimpan di `/var/lib/pixiv-jaga`.
5. Cek log: `journalctl -u jaga-tunnel -f` atau `sudo tail -f /var/lib/pixiv-jaga/jaga.log`.
   Untuk memastikan kedua service tetap aktif setelah reboot dan log bersih, jalankan:

   ```bash
   sudo bash /opt/pixiv-app/pixiv/scripts/cek-vps.sh
   ```

   Skrip memeriksa `pixiv` dan `jaga-tunnel` (enabled + active), server lokal, penanda
tunnel, error journal sejak boot, dan pesan gagal di `jaga.log`. Hasil akhir:
   `SEMUA CEK LULUS` atau `ADA CEK YANG GAGAL` (exit code 1).
6. Di mesin lama, hentikan penjaga dan Node supaya tidak ada dua penjaga yang menulis
   alamat bergantian: `kill $(cat /tmp/pixiv-jaga/jaga.pid)` lalu hentikan `node server.js`.

Mulai sekarang penjaga hidup lagi otomatis setelah VPS reboot (`Restart=always` dan
`enable`). Kalau nanti pindah ke Cloudflare Tunnel bernama, hentikan `jaga-tunnel`
(`sudo systemctl disable --now jaga-tunnel`) lalu ikuti langkah 3 Opsi A.

## Opsi B: hosting Node dengan URL HTTPS tetap

Kalau tidak mau mengurus VPS dan domain, pakai hosting yang menjalankan server Node terus
menerus (misalnya Railway, Render, Fly.io, atau Koyeb; pilih paket yang tidak menidurkan
service). Deploy folder `pixiv/` dengan:

- Build: `npm install --omit=dev`
- Start: `npm start`
- Port: ikuti variabel `PORT` dari hosting (server sudah membaca `process.env.PORT`)
- Variabel: `PIXIV_COOKIE` (opsional, agar rating 18+ tetap jalan setelah restart)

Hosting memberi URL HTTPS tetap, misalnya `https://pixiv-api.onrender.com`. URL itu
langsung dipakai sebagai `TARGET_URL` di Sites → Secrets. Tunnel tidak diperlukan.

Catatan: hosting di belakang Cloudflare (Cloudflare Workers/Pages) tidak cocok, karena
Pixiv memblokir permintaan dari IP Cloudflare. Pilih hosting yang memberi IP keluar biasa.

## Cek setelah pindah

1. `curl https://pixiv-api.domainkamu.com/` → `200`.
2. Buka URL Sites → Acak rating Dewasa 18+ jenis Animasi → karya R-18 tampil.
3. Restart server Node (`sudo systemctl restart pixiv`), lalu tekan Acak lagi → tetap
   jalan (cookie diambil ulang dari browser atau dari `PIXIV_COOKIE`).

## Yang perlu diubah kalau nanti pindah lagi

Hanya satu: nilai `TARGET_URL` di Sites → Secrets. URL Sites tetap sama.
