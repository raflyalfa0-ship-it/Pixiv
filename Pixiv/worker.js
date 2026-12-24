'use strict';

// Worker ini melayani halaman statis dari folder public/ (env.ASSETS), lalu
// meneruskan /api/* ke server Node lewat tunnel. Pixiv memblokir request
// langsung dari IP Cloudflare Worker, jadi panggilan Pixiv tetap di server Node.
// Alamat server bisa diatur lewat secret Sites TARGET_URL, atau lewat tabel D1
// (diisi otomatis oleh scripts/jaga-tunnel.sh saat tunnel berganti alamat).
// Nilai di bawah hanya cadangan.
const TARGET = 'https://jzpgo-15-204-163-140.free.pinggy.net';
// Versi Worker. Naikkan nilainya setiap deploy supaya skrip penjaga tahu
// Worker sudah diganti dan mendaftarkan ulang alamat tunnel sekali.
const WORKER_VERSION = '2026-12-21-1';

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function currentTarget(env) {
  // TARGET_URL (secret Sites) selalu menang, supaya pindah ke hostname tetap
  // langsung berlaku walau D1 masih menyimpan alamat tunnel lama dari penjaga.
  const fixed = env && env.TARGET_URL;
  if (fixed) return String(fixed).replace(/\/$/, '');
  let base = TARGET;
  try {
    if (env && env.DB) {
      const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
        .bind('target_url')
        .first();
      if (row && row.value) base = row.value;
    }
  } catch (e) {
    // Kalau D1 belum siap, pakai alamat cadangan.
  }
  return String(base).replace(/\/$/, '');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Simpan alamat tunnel baru dari skrip penjaga. Butuh secret TUNNEL_KEY.
    if (url.pathname === '/api/_target') {
      const key = request.headers.get('x-tunnel-key') || '';
      if (!env || !env.TUNNEL_KEY || key !== env.TUNNEL_KEY) {
        return json({ ok: false, error: 'Forbidden' }, 403);
      }
      if (request.method === 'GET') {
        const target = await currentTarget(env);
        return json({ ok: true, target, version: WORKER_VERSION });
      }
      if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
      let body;
      try {
        body = await request.json();
      } catch (e) {
        return json({ ok: false, error: 'Bad JSON' }, 400);
      }
      const target = String((body && body.url) || '').replace(/\/$/, '');
      if (!/^https:\/\/[a-z0-9.-]+$/i.test(target)) {
        return json({ ok: false, error: 'Alamat tidak valid' }, 400);
      }
      try {
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
        await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .bind('target_url', target)
          .run();
      } catch (e) {
        return json({ ok: false, error: 'Gagal menyimpan alamat' }, 500);
      }
      return json({ ok: true, target, version: WORKER_VERSION });
    }

    // Halaman, CSS, dan JS dilayani langsung oleh Sites. UI tetap terbuka
    // walau server Node atau tunnel sedang mati.
    if (!url.pathname.startsWith('/api/') && env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    const base = await currentTarget(env);
    const dest = base + url.pathname + url.search;
    const isApi = url.pathname.startsWith('/api/');

    // Coba dua kali: tunnel kadang putus sebentar lalu tersambung lagi.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const headers = new Headers(request.headers);
        headers.delete('host');
        // Lewati halaman peringatan gratis Pinggy supaya balasan API tetap JSON.
        headers.set('X-Pinggy-No-Screen', 'true');
        const init = { method: request.method, headers, redirect: 'manual' };
        if (request.method !== 'GET' && request.method !== 'HEAD') init.body = request.body;
        const res = await fetch(dest, init);
        // 520-530 = tunnel/Cloudflare gagal menjangkau server. Coba sekali lagi
        // dan jangan teruskan halaman error Cloudflare ke browser.
        if (res.status >= 520 && res.status <= 530) {
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            continue;
          }
          break;
        }
        // Hanya /api/random yang harus JSON (data karya). /api/img balasannya gambar,
        // jadi diteruskan apa adanya.
        if (url.pathname === '/api/random' && !(res.headers.get('content-type') || '').includes('application/json')) {
          break;
        }
        return res;
      } catch (e) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }
      }
    }
    // API dapat balasan JSON supaya app bisa menampilkan pesan yang jelas.
    // Halaman lain dialihkan ke server Node hanya bila env.ASSETS tidak ada.
    if (isApi) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Server app sedang tidak bisa dihubungi. Tunggu sebentar lalu tekan Acak lagi.' }),
        { status: 502, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }
    if (env && env.ASSETS) return env.ASSETS.fetch(request);
    return Response.redirect(dest, 302);
  },
};
