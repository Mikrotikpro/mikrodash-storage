// Shell, login, routing.
import { $, h, icon, size, bar, state, tooLong, passwordError } from './dom.js';
import { api, login, hooks, Err } from './api.js';
import { initDialogs, errorLine, field, say, toast, focusKey, focusOn } from './ui.js';
import { filesView, parseDir } from './files.js';
import { linksView, settingsView } from './pages.js';
import { usersView } from './users.js';
import { initUploads, stopUploads } from './upload.js';

export const app = {
  me: null,
  disk: null,          // /api/status for the admin
  layout: 'list',
  async reload() {     // fetch who we are and what we may access
    app.me = await api('GET', 'me');
    if (app.me.admin) app.disk = (await api('GET', 'status')).disk;
    drawNav();
  },
  refresh: () => render(true),
  logout,
};

const NAV = [['files', 'folder', 'فایل‌ها'], ['links', 'link', 'لینک‌ها'], ['users', 'users', 'کاربران'], ['settings', 'gear', 'تنظیمات']];
const VIEWS = { files: filesView, links: linksView, users: usersView, settings: settingsView };
const route = () => { const [page, ...rest] = location.hash.slice(1).split('/'); return { page, rest }; };

export function storage() {
  if (app.me.admin) {
    const d = app.disk;
    return d && { used: d.total - d.free, total: d.total };
  }
  const f = app.me.folders;
  const used = f.reduce((n, x) => n + x.used, 0);
  return { used, total: f.length && f.every(x => x.quota) ? f.reduce((n, x) => n + x.quota, 0) : null };
}

function drawNav() {
  const { page } = route();
  const links = () => NAV.filter(n => n[0] !== 'users' || app.me.admin).map(([key, ic, label]) =>
    h('a', { href: '#' + key, 'aria-current': key === page ? 'page' : null, 'data-key': 'nav-' + key }, icon(ic), h('span', null, label)));
  const s = storage();
  $('#bottom').replaceChildren(...links());
  $('#side').replaceChildren(
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, icon('drive')), 'میکرودش استوریج'), ...links(),
    s ? h('div', { class: 'store' }, s.total ? bar(s.used / s.total * 100) : null,
      h('p', { class: 'muted' }, s.total ? `${size(s.used)} از ${size(s.total)}` : `${size(s.used)} مصرف شده`)) : '');
}

let generation = 0;
async function render(keep) {
  if (!app.me) return;
  const gen = ++generation;
  let { page, rest } = route();
  if (!VIEWS[page] || (page === 'users' && !app.me.admin)) { history.replaceState(null, '', '#files'); page = 'files'; rest = []; }
  $('#login').hidden = true;
  $('#app').hidden = false;
  drawNav();
  const main = $('#main');
  const focused = keep && main.contains(document.activeElement) ? focusKey() : null;
  const wait = keep ? 0 : setTimeout(() => main.replaceChildren(h('p', { class: 'state muted' }, 'در حال دریافت…')), 250);
  let nodes;
  try {
    nodes = await VIEWS[page](rest, () => gen === generation);
  } catch (e) {
    if (!(e instanceof Err)) console.error(e);
    nodes = [state('x', 'صفحه باز نشد', e.message,
      h('button', { class: 'btn primary', type: 'button', onclick: () => render() }, 'تلاش دوباره'))];
  }
  clearTimeout(wait);
  if (gen !== generation || !app.me || !nodes) return;
  main.replaceChildren(...nodes);
  drawNav();
  if (focused) focusOn(focused);
}

function showLogin(message = '') {
  app.me = null;
  generation++;
  stopUploads();
  for (const d of [$('#dlg'), $('#view')]) if (d.open) d.close();
  $('#app').hidden = true;
  $('#main').replaceChildren();
  const err = errorLine();
  err.textContent = message;
  const user = h('input', { type: 'text', name: 'u', autocomplete: 'username', dir: 'ltr', autocapitalize: 'none', spellcheck: 'false' });
  const pass = h('input', { type: 'password', name: 'p', autocomplete: 'current-password', dir: 'ltr' });
  const ok = h('button', { class: 'btn primary block' }, 'ورود');
  const f = h('form', { novalidate: true },
    h('div', { class: 'mark' }, icon('drive')), h('h1', null, 'میکرودش استوریج'),
    h('p', { class: 'muted' }, 'فضای شخصی شما روی روتر خودتان'),
    field('نام کاربری', user), field('رمز عبور', pass), err, ok);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const name = user.value.trim().toLowerCase();
    if (!name || !pass.value) { err.textContent = 'نام کاربری و رمز را وارد کنید.'; return; }
    if (tooLong(pass.value)) { err.textContent = passwordError(pass.value); return; }
    ok.disabled = true;
    err.textContent = '';
    try {
      await login(name, pass.value);
      await app.reload();
      await render();
    } catch (x) {
      err.textContent = x.code === 'auth' ? 'نام کاربری یا رمز درست نیست.' : x.message;
    }
    ok.disabled = false;
  });
  $('#login').replaceChildren(f);
  $('#login').hidden = false;
  user.focus();
}

async function logout() {
  try { await api('POST', 'logout'); } catch (e) { if (e.code !== 'auth') return toast(e.message); }
  history.replaceState(null, '', '/');
  showLogin();
  say('خارج شدید');
}

// A refusal means the session ended or a grant was removed. Ask the service once; never retry the request.
let checking = false;
hooks.denied = async () => {
  if (checking || !app.me) return;
  checking = true;
  stopUploads();
  try {
    await app.reload();
    toast('دسترسی شما تغییر کرده است.');
    if (location.hash === '#files') render(); else location.hash = 'files';
  } catch (e) {
    if (e.code === 'auth') showLogin('نشست شما تمام شده است؛ دوباره وارد شوید.');
  }
  checking = false;
};

addEventListener('mds:stale', () => render(true));

addEventListener('hashchange', async () => {
  if (!app.me) return;
  for (const d of [$('#dlg'), $('#view')]) if (d.open) d.close();
  await render();
  scrollTo(0, 0);
  $('#main').focus({ preventScroll: true });
});

async function start() {
  // a bookmarked folder URL (/f/a/b/) opens that folder
  if (location.pathname.startsWith('/f/')) {
    const dir = parseDir(location.pathname.slice(3).split('/').filter(Boolean));
    history.replaceState(null, '', '/#files' + (dir || []).map(s => '/' + encodeURIComponent(s)).join(''));
  }
  initDialogs();
  initUploads();
  try {
    await app.reload();
    await render();
  } catch (e) {
    if (e.code === 'auth') showLogin();
    else {
      $('#login').replaceChildren(state('x', 'اتصال برقرار نشد', e.message,
        h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, 'تلاش دوباره')));
      $('#login').hidden = false;
    }
  }
}
start();
