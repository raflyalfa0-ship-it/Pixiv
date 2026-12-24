'use strict';

const path = require('path');
const express = require('express');

const PORT = Number(process.env.PORT) || 3000;
const BASE = 'https://www.pixiv.net';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ENV_COOKIE = String(process.env.PIXIV_COOKIE || '').trim();

const SORTS = new Set(['new', 'old']);
const RATINGS = new Set(['all', 'safe', 'r18']);
const AI_MODES = new Set(['all', 'no', 'only']);
const KINDS = new Set(['all', 'illust', 'manga', 'ugoira']);
const PAGE_BANDS = new Set(['all', '1-5', '5-10', '10+']);
const DUR_BANDS = new Set(['all', '1-15', '15-30', '30-60', '60+']);

// Jenis karya memakai rute berbeda di Pixiv. Parameter type di rute artworks
// diabaikan, jadi rutenya yang harus diganti.
const KIND_ROUTE = { all: 'artworks', illust: 'illustrations', ugoira: 'illustrations', manga: 'manga' };

// Rentang jumlah gambar sengaja tumpang tindih di angka 5 dan 10.
const PAGE_BAND_TEST = {
  '1-5': (n) => n >= 1 && n <= 5,
  '5-10': (n) => n >= 5 && n <= 10,
  '10+': (n) => n >= 10,
};

// Rentang durasi animasi dalam milidetik, juga tumpang tindih di batasnya.
const DUR_BAND_TEST = {
  '1-15': (ms) => ms >= 1000 && ms <= 15000,
  '15-30': (ms) => ms >= 15000 && ms <= 30000,
  '30-60': (ms) => ms >= 30000 && ms <= 60000,
  '60+': (ms) => ms >= 60000,
};

// Durasi tidak ada di hasil pencarian, jadi beberapa kandidat diperiksa satu
// per satu. Batas ini menjaga permintaan ke Pixiv tetap hemat.
const DUR_CHECK_LIMIT = 12;

// Penanda cookie di kunci cache: hasil dengan cookie bisa berbeda dari tanpa cookie.
const cookieTag = (cookie) => (cookie ? 'c' : '-');

// Cookie dari browser disimpan di memori server setelah dipakai sekali, supaya
// rating Dewasa tetap jalan walau browser lupa mengirimnya. Tidak ditulis ke disk.
let sessionCookie = '';

const SEARCH_TTL_MS = 5 * 60 * 1000;
const DETAIL_TTL_MS = 10 * 60 * 1000;
const cache = new Map();
const inflight = new Map(); // key -> Promise, supaya permintaan sama tidak dobel

function cacheGet(key, ttl) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttl) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 400) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 80);
    for (const [k] of oldest) cache.delete(k);
  }
}

// Permintaan yang sama dan masih berjalan dipakai bersama, tidak dikirim dua kali.
function shareInflight(key, work) {
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = work();
  inflight.set(key, job);
  const done = () => inflight.delete(key);
  job.then(done, done);
  return job;
}

// Cookie hanya diterima dalam bentuk pendek dan aman.
function cleanCookie(raw) {
  const text = String(raw || '').trim().slice(0, 300);
  if (!text) return '';
  if (!/^[A-Za-z0-9_=;%.,-]+$/.test(text)) return '';
  return text.includes('=') ? text : `PHPSESSID=${text}`;
}

function headersFor(cookie) {
  const h = {
    'User-Agent': UA,
    Referer: `${BASE}/`,
    'Accept-Language': 'en-US,en;q=0.9,ja;q=0.8',
    Accept: 'application/json',
  };
  const c = cleanCookie(cookie) || ENV_COOKIE;
  if (c) h.Cookie = c;
  return h;
}

// Antrean permintaan ke Pixiv: maksimal 2 berjalan sekaligus, beri jeda 150 ms.
// Tanpa ini satu tekan Acak bisa mengirim beberapa permintaan serentak dan kena 429.
const MAX_CONCURRENT = 2;
const MIN_GAP_MS = 150;
let activeRequests = 0;
let nextStartAt = 0;
const waiting = [];

function withSlot() {
  return new Promise((resolve) => {
    const start = () => {
      activeRequests += 1;
      const wait = Math.max(0, nextStartAt - Date.now());
      nextStartAt = Date.now() + Math.max(wait, MIN_GAP_MS);
      setTimeout(() => {
        resolve(() => {
          activeRequests -= 1;
          const next = waiting.shift();
          if (next) next();
        });
      }, wait);
    };
    if (activeRequests < MAX_CONCURRENT) start();
    else waiting.push(start);
  });
}

// Setelah 429, berhenti meminta sebentar. Tanpa jeda ini permintaan yang masih
// antre tetap dikirim dan batas dari Pixiv jadi makin lama hilang.
const COOLDOWN_MS = 20 * 1000;
let cooldownUntil = 0;

function rateError() {
  const err = new Error('rate');
  err.status = 429;
  return err;
}

async function pixivJson(pathAndQuery, cookie) {
  if (Date.now() < cooldownUntil) throw rateError();
  const release = await withSlot();
  let res;
  try {
    if (Date.now() < cooldownUntil) throw rateError();
    res = await fetch(`${BASE}${pathAndQuery}`, {
      headers: headersFor(cookie),
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    if (e && e.status === 429) throw e;
    const err = new Error('network');
    err.status = 502;
    throw err;
  } finally {
    release();
  }
  if (res.status === 429) {
    cooldownUntil = Date.now() + COOLDOWN_MS;
    throw rateError();
  }
  if (!res.ok) {
    const err = new Error(`Upstream ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    const err = new Error((data && data.message) || 'Balasan Pixiv tidak valid');
    err.status = 502;
    throw err;
  }
  return data.body;
}

function searchPath({ word, sort, rating, ai, kind = 'all', page }) {
  const p = new URLSearchParams({
    word,
    order: sort === 'old' ? 'date' : 'date_d',
    mode: rating,
    p: String(page),
    s_mode: 's_tag',
    type: kind,
  });
  if (ai === 'no') p.set('ai_type', '1');
  return `/ajax/search/${KIND_ROUTE[kind]}/${encodeURIComponent(word)}?${p.toString()}`;
}

async function searchPage({ word, sort, rating, ai, kind = 'all', page }, cookie) {
  // Kunci memuat semua filter yang mengubah isi halaman, termasuk jenis karya.
  // Jumlah gambar dan kata tambahan disaring setelah data diambil, jadi tidak
  // ikut kunci: satu halaman dipakai ulang untuk beberapa pilihan itu.
  const key = ['search', word, sort, rating, ai, kind, page, cookieTag(cookie)].join(':');
  const cached = cacheGet(key, SEARCH_TTL_MS);
  if (cached) return cached;
  return shareInflight(key, async () => {
    const body = await pixivJson(searchPath({ word, sort, rating, ai, kind, page }), cookie);
    // Rute artworks membalas illustManga, rute illustrations membalas illust
    // atau manga untuk type manga.
    const illust = (body && (body.illustManga || body.illust || body.manga)) || {};
    const result = {
      items: (Array.isArray(illust.data) ? illust.data : []).map(normalizeWork).filter(Boolean),
      total: Number(illust.total) || 0,
      lastPage: Math.max(1, Number(illust.lastPage) || 1),
    };
    cacheSet(key, result);
    return result;
  });
}

function normalizeWork(it) {
  const id = Number(it && it.id);
  if (!id) return null;
  const tags = Array.isArray(it.tags) ? it.tags.map(String) : [];
  return {
    id,
    title: String(it.title || `Karya #${id}`),
    pages: Number(it.pageCount) || 1,
    illustType: Number.isInteger(it.illustType) ? it.illustType : null,
    xRestrict: Number(it.xRestrict) || 0,
    aiType: Number(it.aiType) || 0,
    tags,
    userId: Number(it.userId) || 0,
    userName: String(it.userName || ''),
    date: String(it.createDate || it.updateDate || ''),
    thumb: String(it.url || ''),
  };
}

function normalizeDetail(b) {
  const id = Number(b && (b.illustId || b.id));
  if (!id) return null;
  const urls = b.urls || {};
  return {
    id,
    title: String(b.illustTitle || b.title || `Karya #${id}`),
    pages: Number(b.pageCount) || 1,
    illustType: Number.isInteger(b.illustType) ? b.illustType : null,
    xRestrict: Number(b.xRestrict) || 0,
    aiType: Number(b.aiType) || 0,
    tags: Array.isArray(b.tags && b.tags.tags) ? b.tags.tags.map((t) => String(t.tag)) : [],
    userId: Number(b.userId) || 0,
    userName: String(b.userName || ''),
    date: String(b.createDate || ''),
    thumb: String(urls.small || urls.thumb || urls.mini || ''),
    big: String(urls.regular || urls.small || urls.thumb || ''),
    bookmarks: Number(b.bookmarkCount) || 0,
  };
}

async function getDetail(id, cookie) {
  const key = `detail:${id}:${cookieTag(cookie)}`;
  const cached = cacheGet(key, DETAIL_TTL_MS);
  if (cached) return cached;
  return shareInflight(key, async () => {
    const detail = normalizeDetail(await pixivJson(`/ajax/illust/${id}`, cookie));
    if (!detail) {
      const err = new Error('Karya tidak ditemukan');
      err.status = 404;
      throw err;
    }
    cacheSet(key, detail);
    return detail;
  });
}

// Durasi animasi = jumlah delay semua frame. Data ini hanya ada di ugoira_meta.
async function getUgoiraDuration(id, cookie) {
  const key = `ugoira:${id}:${cookieTag(cookie)}`;
  const cached = cacheGet(key, DETAIL_TTL_MS);
  if (typeof cached === 'number') return cached;
  return shareInflight(key, async () => {
    const body = await pixivJson(`/ajax/illust/${id}/ugoira_meta`, cookie);
    const frames = Array.isArray(body && body.frames) ? body.frames : [];
    const ms = frames.reduce((sum, f) => sum + (Number(f && f.delay) || 0), 0);
    if (!(ms > 0)) {
      const err = new Error('Durasi animasi tidak tersedia');
      err.status = 404;
      throw err;
    }
    cacheSet(key, ms);
    return ms;
  });
}

// Tambahkan durasi ke karya animasi supaya bisa ditampilkan di kartu.
async function withDuration(work, cookie) {
  if (!work || work.illustType !== 2 || work.duration) return work;
  try {
    const ms = await getUgoiraDuration(work.id, cookie);
    if (ms != null) work.duration = ms;
  } catch {
    /* durasi hanya pelengkap; karya tetap ditampilkan */
  }
  return work;
}

// illustType dari Pixiv: 0 ilustrasi, 1 manga, 2 animasi (ugoira).
function accepts(work, { rating, ai, words, kind = 'all', pages = 'all', authorName = '', authorId = 0 }) {
  if (authorId && work.userId !== authorId) return false;
  if (authorName && String(work.userName || '').toLowerCase() !== authorName) return false;
  if (rating === 'r18' && !(work.xRestrict > 0)) return false;
  if (rating === 'safe' && work.xRestrict > 0) return false;
  if (ai === 'no' && work.aiType === 2) return false;
  if (ai === 'only' && work.aiType !== 2) return false;
  if (kind === 'illust' && work.illustType !== 0) return false;
  if (kind === 'manga' && work.illustType !== 1) return false;
  if (kind === 'ugoira' && work.illustType !== 2) return false;
  const inBand = PAGE_BAND_TEST[pages];
  if (inBand && !inBand(work.pages)) return false;
  if (words.length > 0) {
    const hay = `${work.title} ${(work.tags || []).join(' ')}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
  }
  return true;
}

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function shuffle(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Saring satu halaman hasil pencarian, lalu ambil satu karya acak.
// Filter durasi perlu metadata animasi. Durasi yang sudah tersimpan di cache
// diperiksa dulu tanpa meminta ulang ke Pixiv, lalu kandidat baru diperiksa
// sampai batas DUR_CHECK_LIMIT supaya permintaan ke Pixiv tetap hemat.
async function pickFrom(items, exclude, filters, cookie) {
  const usable = items.filter((w) => !exclude.has(w.id) && accepts(w, filters));
  if (usable.length === 0) return null;
  const band = DUR_BAND_TEST[filters.dur];
  if (!band) return pickRandom(usable);
  const fresh = [];
  for (const work of shuffle(usable)) {
    const key = `ugoira:${work.id}:${cookieTag(cookie)}`;
    const known = cacheGet(key, DETAIL_TTL_MS);
    if (typeof known === 'number') {
      if (band(known)) {
        work.duration = known;
        return work;
      }
    } else if (fresh.length < DUR_CHECK_LIMIT) {
      fresh.push(work);
    }
  }
  for (const work of fresh) {
    let ms = null;
    try {
      ms = await getUgoiraDuration(work.id, cookie);
    } catch (e) {
      if (e.status === 429) throw e;
      continue;
    }
    if (ms != null && band(ms)) {
      work.duration = ms;
      return work;
    }
  }
  return null;
}

// Detail dipakai untuk gambar lebih besar dan jumlah bookmark. Kalau detail
// gagal, data pencarian tetap cukup untuk ditampilkan.
async function detailOrSelf(picked, cookie) {
  try {
    return await getDetail(picked.id, cookie);
  } catch {
    return picked;
  }
}

function asPublic(work) {
  const image = work.big || work.thumb;
  return {
    id: work.id,
    title: work.title,
    pages: work.pages,
    r18: work.xRestrict > 0,
    ai: work.aiType === 2,
    tags: (work.tags || []).slice(0, 8),
    author: work.userName,
    authorId: work.userId,
    authorUrl: work.userId ? `${BASE}/users/${work.userId}` : '',
    date: work.date,
    bookmarks: work.bookmarks || 0,
    duration: Number(work.duration) || 0,
    image: image ? `/api/img?u=${encodeURIComponent(image)}` : '',
    url: `${BASE}/artworks/${work.id}`,
  };
}

async function randomFromSearch({ word, sort, rating, ai, kind, pages, dur, exclude, authorName, authorId, cookie }) {
  const first = await searchPage({ word, sort, rating, ai, kind, page: 1 }, cookie);
  if (first.total === 0) {
    const err = new Error(`Tidak ada karya untuk "${word}". Coba kata lain.`);
    err.status = 404;
    throw err;
  }
  const lastPage = Math.max(1, Math.min(first.lastPage, 10));
  const basePages = sort === 'old' ? [lastPage, lastPage - 1, lastPage - 2] : [1, 2, 3];
  // Dua halaman cukup untuk hampir semua kasus. Halaman ketiga hanya cadangan.
  // Dengan filter durasi, satu halaman bisa perlu beberapa permintaan metadata,
  // jadi halaman cadangan dibatasi dua.
  const pageList = [...new Set(basePages.filter((p) => p >= 1))].slice(0, dur !== 'all' ? 2 : 3);
  const filters = { rating, ai, words: [], kind, pages, dur, authorName, authorId };

  let sawSafeOnly = false;
  let authorSeen = false;
  for (let i = 0; i < pageList.length; i++) {
    const page = pageList[i];
    let data;
    try {
      data = page === 1 ? first : await searchPage({ word, sort, rating, ai, kind, page }, cookie);
    } catch (e) {
      // Halaman cadangan boleh gagal; batas permintaan tetap diteruskan.
      if (e.status === 429 || i < 2) throw e;
      continue;
    }
    if (authorName && data.items.some((w) => String(w.userName || '').toLowerCase() === authorName)) {
      authorSeen = true;
    }
    if (authorId && data.items.some((w) => w.userId === authorId)) {
      authorSeen = true;
    }
    if (
      rating === 'r18' &&
      data.items.length > 0 &&
      data.items.every((w) => w.xRestrict === 0)
    ) {
      sawSafeOnly = true;
    }
    const picked = await pickFrom(data.items, exclude, filters, cookie);
    if (picked) {
      const work = await withDuration(await detailOrSelf(picked, cookie), cookie);
      return { work, poolSize: data.total, authorId: work.userId || authorId || 0 };
    }
  }

  if ((authorName || authorId) && !authorSeen) {
    const err = new Error(
      authorName
        ? `Nama author "${authorName}" tidak ada di hasil kata kunci "${word}". Cek ejaan nama, pakai ID angka atau link profil Pixiv, atau ganti kata kunci.`
        : `Author itu tidak ada di hasil kata kunci "${word}". Coba kata kunci lain, atau kosongkan Author.`
    );
    err.status = 404;
    throw err;
  }
  if (authorName || authorId) {
    const err = new Error(
      'Tidak ada karya author itu yang cocok dengan kata kunci dan filter. Coba kata kunci lain, atau longgarkan filter jenis, jumlah gambar, atau durasi.'
    );
    err.status = 404;
    throw err;
  }

  if (rating === 'r18' && sawSafeOnly) {
    const err = new Error(
      'Pixiv hanya memberi hasil aman. Cookie Pixiv tidak berlaku atau belum diisi. Isi cookie PHPSESSID di bagian Mode dewasa, lalu coba lagi.'
    );
    err.status = 403;
    throw err;
  }
  if (dur !== 'all') {
    const err = new Error(
      'Tidak ada animasi dengan durasi itu yang ketemu di hasil kata kunci ini. Animasi dengan durasi itu jarang, dan app hanya memeriksa sebagian hasil. Coba kata kunci lain, urutan Terlama, atau rentang durasi lain.'
    );
    err.status = 404;
    throw err;
  }
  if (rating === 'r18') {
    const err = new Error(
      'Tidak ada karya dewasa yang cocok. Coba kata lain atau tekan Acak lagi.'
    );
    err.status = 404;
    throw err;
  }
  const err = new Error(
    'Belum dapat karya yang cocok. Coba longgarkan filter jenis, jumlah gambar, atau durasi, atau tekan Acak lagi.'
  );
  err.status = 404;
  throw err;
}

const app = express();
app.disable('x-powered-by');

const imgCache = new Map();
const IMG_TTL_MS = 30 * 60 * 1000;

async function fetchImage(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: `${BASE}/`,
      Accept: 'image/avif,image/webp,image/*;q=0.8',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return null;
  const type = res.headers.get('content-type') || '';
  if (!type.startsWith('image/')) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) return null;
  return { type, buf };
}

app.get('/api/img', async (req, res) => {
  const raw = String(req.query.u || '').slice(0, 600);
  let url;
  try {
    url = new URL(raw);
  } catch {
    return res.status(400).json({ ok: false, error: 'URL gambar tidak valid.' });
  }
  if (url.protocol !== 'https:' || !['i.pximg.net', 'pixiv.pximg.net'].includes(url.hostname)) {
    return res.status(400).json({ ok: false, error: 'Host gambar tidak diizinkan.' });
  }
  const key = url.toString();
  const hit = imgCache.get(key);
  if (hit && Date.now() - hit.at < IMG_TTL_MS) {
    res.setHeader('Content-Type', hit.type);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.end(hit.buf);
  }
  try {
    const got = await fetchImage(key);
    if (got) {
      imgCache.set(key, { at: Date.now(), ...got });
      if (imgCache.size > 120) {
        const oldest = [...imgCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 20);
        for (const [k] of oldest) imgCache.delete(k);
      }
      res.setHeader('Content-Type', got.type);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.end(got.buf);
    }
  } catch (e) {
    console.error('[api/img]', e.message);
  }
  res.status(404).json({ ok: false, error: 'Gambar tidak tersedia.' });
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    index: 'index.html',
    etag: true,
    setHeaders(res) {
      res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/api/random', async (req, res) => {
  const word = String(req.query.word || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  // Author opsional: ID angka/link profil jadi authorId, selain itu nama author.
  // Nama author dicocokkan dengan hasil pencarian kata kunci.
  const authorRaw = String(req.query.author || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  let authorId = 0;
  let authorName = '';
  if (authorRaw) {
    const direct = authorRaw.match(/users\/(\d+)/) || authorRaw.match(/^(\d{1,12})$/);
    if (direct) authorId = Number(direct[1]);
    else authorName = authorRaw.toLowerCase();
  }
  const sort = SORTS.has(req.query.sort) ? String(req.query.sort) : 'new';
  const rating = RATINGS.has(req.query.rating) ? String(req.query.rating) : 'all';
  const ai = AI_MODES.has(req.query.ai) ? String(req.query.ai) : 'all';
  const kind = KINDS.has(req.query.kind) ? String(req.query.kind) : 'all';
  const pages = PAGE_BANDS.has(req.query.pages) ? String(req.query.pages) : 'all';
  // Di query string, tanda + bisa berubah jadi spasi. Terima "60" juga.
  const durRaw = String(req.query.dur || '').trim();
  // Validasi nilai durasi: nilai yang tidak dikenal ditolak 400.
  let durWanted = durRaw;
  if (durRaw !== '') {
    if (durRaw === '60') durWanted = '60+';
    if (!DUR_BANDS.has(durWanted)) {
      return res.status(400).json({
        ok: false,
        error: 'Pilihan durasi tidak dikenal. Pakai: all, 1-15, 15-30, 30-60, atau 60+.',
      });
    }
  }
  const dur = kind === 'ugoira' && durRaw !== '' ? durWanted : 'all';
  const exclude = new Set(
    String(req.query.exclude || '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 500)
  );
  const given = cleanCookie(req.get('x-pixiv-cookie'));
  if (given) sessionCookie = given;
  const cookie = given || sessionCookie;

  if (!word) {
    return res.status(400).json({
      ok: false,
      error: 'Isi kata kunci atau genre dulu. Author opsional. Contoh: 女の子 atau 風景.',
    });
  }
  if (rating === 'r18' && !cookie && !ENV_COOKIE) {
    return res.status(400).json({
      ok: false,
      needLogin: true,
      error:
        'Mode dewasa butuh login Pixiv. Buka bagian "Mode dewasa 18+" lalu tempel cookie PHPSESSID dari browser kamu.',
    });
  }

  try {
    const result = await randomFromSearch({
      word,
      sort,
      rating,
      ai,
      kind,
      pages,
      dur,
      exclude,
      authorName,
      authorId,
      cookie,
    });
    res.json({
      ok: true,
      sort,
      rating,
      ai,
      kind,
      pages,
      dur,
      poolSize: result.poolSize,
      authorId: result.authorId,
      gallery: asPublic(result.work),
    });
  } catch (e) {
    console.error('[api/random]', e.message);
    let message = 'Gagal mengambil data dari Pixiv. Cek koneksi lalu coba lagi.';
    if (e.status === 429) {
      message = 'Pixiv membatasi permintaan. Tunggu sekitar 20 detik lalu tekan Acak lagi.';
    } else if (e.status && e.status < 500 && e.message) {
      message = e.message;
    } else if (e.status === 502) {
      message = 'Pixiv tidak menjawab dengan benar. Coba lagi sebentar.';
    }
    res
      .status(e.status === 429 ? 429 : e.status && e.status < 500 ? e.status : 502)
      .json({ ok: false, error: message, needLogin: Boolean(e.needLogin) });
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: 'Endpoint tidak ditemukan.' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Randomizer Pixiv jalan di http://0.0.0.0:${PORT}`);
});
