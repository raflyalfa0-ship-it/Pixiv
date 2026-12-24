# Randomizer Pixiv

Web app satu halaman. Cari karya Pixiv, lalu tekan **Acak** untuk dapat satu karya acak.
Filter: genre/kata kunci, author, urutan (terbaru/terlama), rating dewasa, dan AI/non-AI.

## Cara menjalankan

Butuh Node.js 18 atau lebih baru.

```bash
cd pixiv
npm install
npm start
```

Buka <http://localhost:3000>. Port bisa diganti: `PORT=3001 npm start`.

## Fitur

- **Kata kunci / genre**: tag Pixiv, contoh `女の子`, `風景`, `オリジナル`. Beberapa kata
  dipisah spasi. Wajib diisi.
- **Author (opsional)**: nama author, ID angka, atau link profil Pixiv (contoh
  `https://www.pixiv.net/users/12345`). Acak selalu berangkat dari kata kunci. Author hanya
  menyaring hasil kata kunci itu; kalau dikosongkan, semua author ikut.
- **Urutan**: Terbaru atau Terlama.
- **Rating**: Semua, Aman, atau Dewasa 18+.
- **Karya AI**: Semua, Non-AI, atau AI saja.
- **Jenis karya**: Semua (gabungan), Ilustrasi 2D, Manga, atau Animasi. Pixiv hanya punya
  tiga jenis itu, jadi "2D" dan "ilustrasi" adalah satu pilihan yang sama.
- **Jumlah gambar**: Semua, 1–5, 5–10, atau 10 dan selebihnya.
- **Durasi animasi**: muncul kalau jenis karya **Animasi** dipilih. Pilihan: Semua durasi,
  1–15 detik, 15–30 detik, 30–60 detik, atau 60 detik dan selebihnya. Durasi dihitung dari
  jumlah delay semua frame di metadata animasi Pixiv. Kartu hasil menampilkan durasinya.
- Tombol **Buka** dan **Salin link**, plus kolom link yang bisa dipilih manual.
- Karya yang sudah tampil tidak diulang selama sesi ini.
- Tema gelap, mobile-first, catatan 18+.

## Mode dewasa 18+

Pixiv tidak memberi hasil R-18 ke pengunjung tanpa login. Untuk rating **Dewasa 18+**,
buka bagian "Mode dewasa 18+" di app, lalu tempel cookie `PHPSESSID` dari browser kamu:

1. Login ke pixiv.net.
2. DevTools → Application → Cookies → `https://www.pixiv.net`.
3. Salin nilai `PHPSESSID`, tempel di kolom app, tekan **Simpan cookie**.

Cookie disimpan di `localStorage` browser dan dikirim ke server app ini lewat header
`x-pixiv-cookie` saat mengacak. Server mengingat cookie terakhir di memori selama server
jalan, jadi rating Dewasa tetap bisa dipakai tanpa mengisi ulang. Cookie tidak ditulis ke
disk. Kalau server dijalankan ulang, cookie diambil lagi dari browser saat kamu menekan
Acak. Bisa juga set cookie permanen di server lewat environment variable `PIXIV_COOKIE`
(misalnya `PHPSESSID=...`).

Kalau cookie salah atau kedaluwarsa, Pixiv membalas hasil aman saja. App akan memberi pesan
bahwa cookie tidak berlaku.

## API internal

- `GET /api/random?word=tag&author=id&sort=new|old&rating=all|safe|r18&ai=all|no|only&kind=all|illust|manga|ugoira&pages=all|1-5|5-10|10+&dur=all|1-15|15-30|30-60|60+&exclude=1,2`

Filter `dur` hanya dipakai kalau `kind=ugoira`.
- `GET /api/img?u=<url i.pximg.net>`

Server memanggil halaman pencarian Pixiv dengan User-Agent browser dan Referer pixiv.net.
Rutenya menyesuaikan jenis karya: `/ajax/search/artworks/...` untuk gabungan,
`/ajax/search/illustrations/...` untuk ilustrasi dan animasi, `/ajax/search/manga/...` untuk
manga. Hasil pencarian di-cache 5 menit per kata kunci, urutan, rating, AI, jenis karya,
halaman, dan ada/tidaknya cookie. Jumlah gambar disaring setelah data diambil, jadi tidak
masuk kunci cache. Detail karya dan daftar karya author di-cache 10 menit.

Supaya tidak kena batas permintaan (429), permintaan ke Pixiv diantre: maksimal 2 berjalan
sekaligus dengan jeda 150 ms, permintaan yang sama tidak dikirim dobel, dan satu tekan **Acak**
memakai paling banyak 2 halaman pencarian (halaman ketiga hanya kalau kosong).
Filter durasi memeriksa metadata animasi paling banyak 12 kandidat per halaman, dan metadata
yang sudah diambil di-cache 10 menit. Animasi panjang (di atas 15 detik) jarang, jadi app
mengambil data dari 2 halaman lalu memeriksa beberapa karya. Kalau tidak ada yang cocok,
UI menyarankan tag lain, urutan Terlama, atau rentang durasi lain. Kalau Pixiv
tetap membalas 429, server berhenti meminta selama 20 detik dan UI menampilkan pesan tunggu.
Kalau author diisi, app hanya menyaring hasil pencarian kata kunci: ID angka/link profil
menyaring `userId`, nama author menyaring `userName` (tanpa beda huruf besar/kecil). Tanpa
kata kunci, permintaan ditolak dengan 400 walau author diisi.
Frontend tidak memanggil Pixiv langsung, jadi masalah CORS dan hotlink tidak muncul.

Gambar diambil lewat proxy `/api/img` karena `i.pximg.net` menolak permintaan tanpa
Referer pixiv.net. Proxy hanya menerima host `i.pximg.net` dan `pixiv.pximg.net`.

## Skrip penjaga tunnel otomatis

`scripts/jaga-tunnel.sh` mengecek server Node dan tunnel Pinggy tiap 20 detik. Kalau tunnel
mati (misalnya habis 60 menit), skrip membuat tunnel baru, menguji alamatnya, lalu menyimpan
alamat itu ke database D1 milik Worker lewat `POST /api/_target`. Link Sites tidak berubah.
Skrip ini butuh berkas kunci `pixiv/.tunnel-key` yang isinya sama dengan secret Sites
`TUNNEL_KEY`.

Skrip tidak menulis ke D1 tiap putaran. Alamat dikirim hanya saat tunnel baru dibuat,
setelah Worker di-deploy ulang (nilai `WORKER_VERSION` di `worker.js` berubah), atau bila
alamat di D1 berbeda. Setelah berhasil, penanda disimpan di `/tmp/pixiv-jaga/registered`
(berisi alamat dan versi Worker), jadi permintaan tidak diulang. Naikkan `WORKER_VERSION`
di `worker.js` setiap deploy agar skrip mendaftar ulang sekali.

```bash
setsid nohup pixiv/scripts/jaga-tunnel.sh >/dev/null 2>&1 &
cat /tmp/pixiv-jaga/jaga.log
```

Hentikan dengan `kill $(cat /tmp/pixiv-jaga/jaga.pid)`. Skrip hanya hidup selama mesin
(VPS/VM) tempat ia dijalankan hidup. Untuk VPS permanen, pasang
`deploy/jaga-tunnel.service` (ikhtisar di [DEPLOY.md](DEPLOY.md), Opsi A2). Di VM yang
memakai systemd, jalankan `sudo bash pixiv/deploy/vm-install.sh` untuk memasang kedua
service (`deploy/vm/`). Di VPS, cek
kesehatan kedua service setelah reboot dengan `sudo bash scripts/cek-vps.sh`. Setelah pindah,
hentikan penjaga di VM lama supaya tidak ada dua penjaga.

## Deploy permanen (URL Sites tetap)

Worker Sites meneruskan permintaan ke alamat di `TARGET_URL` (secret Sites). Kalau server
Node dan tunnel berjalan permanen dengan alamat tetap, URL Sites tidak perlu diganti lagi.
Lihat [DEPLOY.md](DEPLOY.md) untuk langkah lengkap: systemd, Cloudflare Tunnel bernama,
atau hosting Node dengan URL HTTPS tetap, lalu set `TARGET_URL` di Sites → Secrets.

## Catatan

- App ini hanya menampilkan pratinjau dan link ke pixiv.net. Tidak ada karya yang disimpan.
- Pencarian tanpa login dibatasi Pixiv sampai 10 halaman (600 karya). Urutan **Terlama**
  berarti halaman paling akhir dari batas itu, bukan karya paling tua di seluruh Pixiv.
- Filter AI memakai `ai_type=1` untuk Non-AI. Untuk AI saja, app menyaring `aiType=2`
  dari hasil yang diambil.
- Filter author tidak memanggil profil author terpisah. Nama author hanya ketemu kalau
  muncul di halaman hasil kata kunci yang diambil (halaman 1-3, atau halaman akhir untuk
  urutan Terlama). Kalau tidak ketemu, app menyarankan cek ejaan, pakai ID/link profil, atau
  ganti kata kunci.
- Kalau Pixiv membatasi permintaan, UI menampilkan pesan untuk menunggu 1-2 menit.
- Butuh koneksi internet ke pixiv.net.
