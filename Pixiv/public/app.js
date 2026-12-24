'use strict';

const COOKIE_KEY = 'rpixiv_cookie_v1';

const els = {
  word: document.getElementById('word'),
  author: document.getElementById('author'),
  roll: document.getElementById('rollBtn'),
  card: document.getElementById('card'),
  placeholder: document.getElementById('placeholder'),
  content: document.getElementById('content'),
  thumb: document.getElementById('thumb'),
  badge: document.getElementById('badge'),
  aiBadge: document.getElementById('aiBadge'),
  title: document.getElementById('title'),
  authorName: document.getElementById('authorLine'),
  date: document.getElementById('date'),
  pages: document.getElementById('pages'),
  tags: document.getElementById('tags'),
  open: document.getElementById('openBtn'),
  copyLink: document.getElementById('copyLink'),
  linkField: document.getElementById('linkField'),
  status: document.getElementById('status'),
  cookieInput: document.getElementById('cookieInput'),
  saveCookie: document.getElementById('saveCookie'),
  clearCookie: document.getElementById('clearCookie'),
  cookieState: document.getElementById('cookieState'),
  toast: document.getElementById('toast'),
};

let current = null;
let busy = false;
let shown = [];
const groups = new Map();

function setupChoices() {
  for (const group of document.querySelectorAll('[data-choice]')) {
    groups.set(group.dataset.choice, group);
    group.addEventListener('click', (event) => {
      const btn = event.target.closest('.opt');
      if (!btn || !group.contains(btn)) return;
      setChoice(group.dataset.choice, btn.dataset.value);
    });
  }
}

function choice(name) {
  const group = groups.get(name);
  const on = group && group.querySelector('.opt[aria-checked="true"]');
  return on ? on.dataset.value : '';
}

function setChoice(name, value) {
  const group = groups.get(name);
  if (!group) return;
  for (const btn of group.querySelectorAll('.opt')) {
    btn.setAttribute('aria-checked', String(btn.dataset.value === value));
  }
  if (name === 'rating' && value === 'r18' && !loadCookie()) {
    document.querySelector('.adv').open = true;
    showStatus('Rating Dewasa butuh cookie Pixiv. Tempel cookie di bagian Mode dewasa 18+.', true);
  }
  // Durasi hanya ada untuk animasi, jadi pilihannya disembunyikan untuk jenis lain.
  if (name === 'kind') {
    const field = document.getElementById('durField');
    const isAnim = value === 'ugoira';
    field.hidden = !isAnim;
    if (!isAnim) setChoice('dur', 'all');
  }
}

function loadCookie() {
  try {
    return localStorage.getItem(COOKIE_KEY) || '';
  } catch {
    return '';
  }
}

function saveCookie(value) {
  try {
    if (value) localStorage.setItem(COOKIE_KEY, value);
    else localStorage.removeItem(COOKIE_KEY);
  } catch {
    /* localStorage diblokir: abaikan */
  }
  renderCookieState();
}

function renderCookieState() {
  const has = Boolean(loadCookie());
  els.cookieState.textContent = has
    ? 'Cookie tersimpan di browser ini. Rating Dewasa 18+ bisa dipakai terus sampai kamu tekan Hapus cookie.'
    : 'Belum ada cookie. Rating Dewasa 18+ tidak akan memberi hasil.';
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.add('hidden'), 2200);
}

function showStatus(text, isError) {
  if (!text) {
    els.status.classList.add('hidden');
    els.status.textContent = '';
    return;
  }
  els.status.textContent = text;
  els.status.classList.toggle('error', Boolean(isError));
  els.status.classList.remove('hidden');
}

function setBusy(value) {
  busy = value;
  els.roll.disabled = value;
  els.roll.querySelector('.roll-icon').textContent = value ? '⏳' : '🎲';
}

function formatDuration(ms) {
  const sec = ms / 1000;
  const text = sec >= 10 ? String(Math.round(sec)) : String(Math.round(sec * 10) / 10).replace('.', ',');
  return `${text} detik`;
}

function formatDate(raw) {
  if (!raw) return 'Tanggal tidak tersedia';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return 'Tanggal tidak tersedia';
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

function renderGallery(g) {
  current = g;
  els.placeholder.classList.add('hidden');
  els.content.classList.remove('hidden');

  els.title.textContent = g.title || `Karya #${g.id}`;
  els.date.textContent = formatDate(g.date);
  els.pages.textContent = g.duration > 0 ? `Animasi · ${formatDuration(g.duration)}` : `${g.pages} gambar`;
  els.badge.classList.toggle('hidden', !g.r18);
  els.aiBadge.classList.toggle('hidden', !g.ai);

  els.authorName.innerHTML = '';
  if (g.authorId && g.authorUrl) {
    const a = document.createElement('a');
    a.href = g.authorUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = g.author || `User ${g.authorId}`;
    els.authorName.appendChild(a);
  } else {
    els.authorName.textContent = g.author || 'Author tidak diketahui';
  }

  els.tags.innerHTML = '';
  for (const tag of (g.tags || []).slice(0, 8)) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = '#' + tag;
    els.tags.appendChild(chip);
  }

  const url = g.url || `https://www.pixiv.net/artworks/${g.id}`;
  els.open.href = url;
  els.linkField.value = url;

  if (g.image) {
    els.thumb.style.visibility = 'hidden';
    els.thumb.onload = () => {
      els.thumb.style.visibility = 'visible';
    };
    els.thumb.onerror = () => {
      els.thumb.style.visibility = 'hidden';
    };
    els.thumb.src = g.image;
  } else {
    els.thumb.removeAttribute('src');
  }
}

async function roll() {
  if (busy) return;
  const word = els.word.value.trim();
  const author = els.author.value.trim();
  if (!word) {
    showStatus('Isi kata kunci/genre dulu. Author opsional.', true);
    els.word.focus();
    return;
  }

  setBusy(true);
  showStatus('');

  const kind = choice('kind') || 'all';
  const params = new URLSearchParams({
    word,
    author,
    sort: choice('sort') || 'new',
    rating: choice('rating') || 'all',
    ai: choice('ai') || 'all',
    kind,
    pages: choice('count') || 'all',
  });
  if (kind === 'ugoira') params.set('dur', choice('dur') || 'all');
  if (shown.length > 0) params.set('exclude', shown.slice(-120).join(','));

  const headers = { Accept: 'application/json' };
  const cookie = loadCookie();
  if (cookie) headers['x-pixiv-cookie'] = cookie;

  try {
    const res = await fetch(`/api/random?${params.toString()}`, { headers });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok || !data || !data.ok || !data.gallery) {
      if (data && data.needLogin) {
        document.querySelector('.adv').open = true;
        els.cookieInput.focus();
      }
      const fallback = data
        ? 'Gagal mengambil karya. Coba lagi, ya.'
        : 'Server app sedang tidak bisa dihubungi. Tunggu sebentar lalu tekan Acak lagi.';
      showStatus((data && data.error) || fallback, true);
      return;
    }

    renderGallery(data.gallery);
    shown.push(data.gallery.id);
    if (shown.length > 150) shown = shown.slice(-100);
  } catch {
    showStatus(
      'Tidak bisa menghubungi server app. Cek koneksi internet lalu tekan Acak lagi.',
      true
    );
  } finally {
    setBusy(false);
  }
}

function legacyCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function copyText(text, okMessage) {
  if (legacyCopy(text)) {
    showToast(okMessage);
    return;
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      () => showToast(okMessage),
      () => {
        showToast('Tidak bisa salin otomatis. Link ada di kolom bawah.');
        els.linkField.focus();
        els.linkField.select();
      }
    );
    return;
  }
  showToast('Tidak bisa salin otomatis. Link ada di kolom bawah.');
  els.linkField.focus();
  els.linkField.select();
}

els.roll.addEventListener('click', roll);

els.copyLink.addEventListener('click', () => {
  if (!current) return;
  copyText(els.linkField.value || current.url, 'Link disalin');
});

els.linkField.addEventListener('click', () => els.linkField.select());
els.linkField.addEventListener('focus', () => els.linkField.select());

els.saveCookie.addEventListener('click', () => {
  const value = els.cookieInput.value.trim();
  if (!value) {
    showToast('Isi cookie dulu');
    return;
  }
  saveCookie(value);
  els.cookieInput.value = '';
  showToast('Cookie disimpan');
});

els.clearCookie.addEventListener('click', () => {
  saveCookie('');
  els.cookieInput.value = '';
  showToast('Cookie dihapus');
});

setupChoices();
renderCookieState();
