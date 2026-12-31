// Public share page: /s/<key>/ . Subfolders are kept in the hash. Never signs in or out.
import { $, h, icon, fa, size, state } from './dom.js';

const key = location.pathname.split('/')[2] || '';
const base = '/s/' + encodeURIComponent(key) + '/';
const cookie = value => { document.cookie = `mdsh=${value}; Path=/s/${encodeURIComponent(key)}; Secure; SameSite=Strict${value ? '' : '; Max-Age=0'}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };
let tried = false;

const page = (...kids) => $('#public').replaceChildren(h('div', { class: 'box' }, kids, h('p', { class: 'muted' }, 'میکرودش استوریج')));
const card = (ic, ...kids) => h('div', { class: 'card' }, h('div', { class: 'mark' }, icon(ic)), kids);
const download = (href, label) => h('a', { class: 'btn primary block plain', href, download: true }, icon('down'), label);
const enc = parts => parts.map(encodeURIComponent).join('/');

function path() {
  const parts = location.hash.slice(1).split('/').filter(Boolean).map(decode);
  return parts.every(p => p !== '.' && p !== '..' && !p.includes('/')) ? parts : [];
}

async function load() {
  const parts = path();
  const url = base + (parts.length ? enc(parts) + '/' : '');
  let r, text;
  try {
    for (let i = 0; ; i++) {
      r = await fetch(url + '?ls', { cache: 'no-store' });
      if (r.status !== 503 || i >= 8) break;
      await sleep(700);
    }
    text = await r.text();
  } catch { return failed(); }
  if (text.includes('thank you for playing')) return page(card('link', h('h1', null, 'دسترسی موقتاً بسته است'),
    h('p', { class: 'muted' }, 'به‌خاطر تلاش‌های ناموفق، این دستگاه مدتی مسدود شده است. بعداً دوباره امتحان کنید.')));
  if (r.status === 401 || r.status === 403) return locked();
  if (!r.ok) return r.status === 404 ? gone() : failed();
  let data;
  try { data = JSON.parse(text); } catch { return failed(); }
  show(data, parts, url);
}

function failed() {
  page(card('x', h('h1', null, 'صفحه باز نشد'), h('p', { class: 'muted' }, 'ارتباط برقرار نشد. اتصال اینترنت را بررسی کنید.'),
    h('button', { class: 'btn primary block', type: 'button', onclick: load }, 'تلاش دوباره')));
}

function gone() {
  page(card('link', h('h1', null, 'این لینک دیگر کار نمی‌کند'),
    h('p', { class: 'muted' }, 'مهلت آن تمام شده یا فرستنده آن را برداشته است. از فرستنده لینک تازه بخواهید.')));
}

// copyparty answers the same way for "needs a password" and "no longer exists"
function locked() {
  const input = h('input', { type: 'password', dir: 'ltr', autocomplete: 'off' });
  const err = h('p', { class: 'err', role: 'alert' }, tried ? 'رمز درست نیست، یا این لینک دیگر کار نمی‌کند.' : '');
  cookie('');   // never keep sending a password that was refused
  const f = h('form', { novalidate: true }, h('label', { class: 'f' }, 'رمز لینک', input), err,
    h('button', { class: 'btn primary block' }, 'باز کردن'));
  f.addEventListener('submit', e => {
    e.preventDefault();
    if (!/^[A-Za-z0-9._-]{4,32}$/.test(input.value)) { err.textContent = 'رمز لینک را درست وارد کنید (دست‌کم ۴ نویسهٔ انگلیسی).'; return; }
    tried = true;
    cookie(input.value);
    load();
  });
  page(card('link', h('h1', null, 'این لینک رمز دارد'), h('p', { class: 'muted' }, 'اگر رمزی نگرفته‌اید، شاید مهلت لینک تمام شده است.'), f));
  input.focus();
}

function show(data, parts, url) {
  const entry = x => { const href = x.href.split('?')[0].replace(/\/$/, ''); return { name: decode(href), sz: x.sz }; };
  const dirs = data.dirs.map(entry);
  const files = data.files.map(entry).filter(f => !/\.PARTIAL(-|$)/.test(f.name));
  const fileUrl = name => url + encodeURIComponent(name) + '?dl';
  if (!parts.length && !dirs.length && files.length === 1) {
    const [f] = files;
    return page(card('file', h('h1', null, h('bdi', null, f.name)), h('p', { class: 'muted' }, size(f.sz)), download(fileUrl(f.name), 'دانلود')));
  }
  const total = files.reduce((n, f) => n + f.sz, 0);
  const item = (ic, name, meta, main, action) => h('li', null, main(h('span', { class: 'ft' + (ic === 'folder' ? ' dir' : '') }, icon(ic)),
    h('span', { class: 'txt' }, h('span', { class: 'name', title: name }, h('bdi', null, name)), meta ? h('span', { class: 'muted' }, meta) : null)), action);
  const up = parts.slice(0, -1);
  page(card('folder', h('h1', null, parts.length ? h('bdi', null, parts.at(-1)) : 'پوشهٔ اشتراکی'),
    h('p', { class: 'muted' }, `${fa(dirs.length + files.length)} مورد` + (files.length ? ` · ${size(total)}` : '')),
    dirs.length || files.length ? download(url + '?zip', 'دانلود همه (فایل زیپ)') : null),
    parts.length ? h('a', { class: 'btn quiet plain', href: '#' + enc(up) }, 'بازگشت') : null,
    dirs.length || files.length ? h('ul', { class: 'card rows hint' },
      dirs.map(d => item('folder', d.name, '', (...k) => h('a', { class: 'main', href: '#' + enc([...parts, d.name]) }, k))),
      files.map(f => item('file', f.name, size(f.sz), (...k) => h('div', { class: 'main' }, k),
        h('a', { class: 'icon dl', href: fileUrl(f.name), download: f.name, 'aria-label': 'دانلود ' + f.name }, icon('down')))))
      : h('p', { class: 'muted hint' }, 'این پوشه خالی است.'));
}

addEventListener('hashchange', load);
load();
