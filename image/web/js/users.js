// Admin: users and which folders each may use.
import { h, icon, random, PASSWORD_RULE, passwordError } from './dom.js';
import { api } from './api.js';
import { form, field, open, close, copyRow, toast, busy } from './ui.js';
import { app } from './app.js';
import { folderNameError, quotaSelect, quotaValue } from './folders.js';

const userPath = u => 'users/' + encodeURIComponent(u.name);

async function done(message) {
  close();
  toast(message);
  await app.refresh();
}

export async function usersView() {
  const [{ users }, { folders }] = await Promise.all([api('GET', 'users'), api('GET', 'folders')]);
  return [
    h('div', { class: 'head' }, h('h1', null, 'کاربران'),
      h('button', { class: 'btn primary', type: 'button', 'data-key': 'adduser', onclick: () => addUser(folders) }, 'افزودن کاربر')),
    h('ul', { class: 'card people' }, users.map(u => person(u, folders))),
  ];
}

function person(u, folders) {
  const self = u.name === app.me.name;
  const fixed = u.name === 'bak';
  const button = (label, key, onclick, cls = '') => h('button', { class: 'btn ' + cls, type: 'button', 'data-key': key + '-' + u.name, onclick }, label);
  const access = u.admin ? 'همهٔ پوشه‌ها' : fixed ? 'فقط فرستادن به پوشهٔ backup'
    : u.folders.length ? u.folders.map((f, i) => [i ? '، ' : '', h('bdi', null, f)]) : 'هیچ پوشه‌ای';
  const actions = fixed || u.admin ? [] : [
    button('پوشه‌ها', 'folders', () => editFolders(u, folders)),
    button('رمز جدید', 'reset', () => resetPassword(u)),
    button(u.disabled ? 'فعال کردن' : 'غیرفعال کردن', 'toggle', e => toggle(u, e.currentTarget)),
    button('حذف کاربر', 'del', () => removeUser(u), 'danger'),
  ];
  return h('li', null,
    h('div', { class: 'who' }, h('span', { class: 'ft' }, icon('users')), h('span', { class: 'txt' },
      h('span', { class: 'name' }, h('bdi', null, u.name)),
      h('span', { class: 'muted' }, u.admin ? 'مدیر' : fixed ? 'حساب پشتیبان‌گیری' : 'کاربر',
        u.disabled ? h('span', { class: 'badge off' }, 'غیرفعال') : null, self ? h('span', { class: 'badge' }, 'شما') : null))),
    h('div', { class: 'txt' }, h('span', { class: 'muted wrap' }, 'دسترسی: ', access)),
    actions.length ? h('div', { class: 'acts2' }, actions) : null);
}

// Checkboxes for existing folders, plus creating a new folder in place.
function folderPicker(folders, selected) {
  const chosen = new Set(selected);
  const names = folders.filter(f => !f.reserved && !folderNameError(f.name)).map(f => f.name);
  const list = h('div');
  const add = name => list.append(h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: chosen.has(name), onchange: e => e.target.checked ? chosen.add(name) : chosen.delete(name) }),
    icon('folder'), h('bdi', null, name)));
  names.forEach(add);
  const input = h('input', { type: 'text', dir: 'auto' });
  const quota = quotaSelect();
  const err = h('p', { class: 'err', role: 'alert' });
  async function create() {
    const name = input.value.normalize('NFC').trim();
    if (!name) return;
    const bad = names.includes(name) ? 'این پوشه در فهرست هست؛ تیک آن را بزنید.' : folderNameError(name);
    if (bad) throw new Error(bad);
    await api('POST', 'folders', { name, quota: quotaValue(quota) });
    names.push(name);
    chosen.add(name);
    add(name);
    input.value = '';
    await app.reload();
  }
  const make = h('button', { type: 'button', class: 'btn', onclick: () => run() }, 'ساخت');
  const run = () => { err.textContent = ''; busy(make, create).catch(e => { err.textContent = e.message; }); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
  const node = h('fieldset', null, h('legend', null, 'پوشه‌های در دسترس'), list,
    field('سقف فضای پوشهٔ تازه', quota),
    h('div', { class: 'newfolder' }, field('یا پوشهٔ تازه بسازید', input), make), err);
  return { node, create, chosen: () => [...chosen] };
}

function addUser(folders) {
  const name = h('input', { type: 'text', dir: 'ltr', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const password = h('input', { type: 'password', dir: 'ltr', autocomplete: 'new-password' });
  const picker = folderPicker(folders, []);
  form('افزودن کاربر', [field('نام کاربری (انگلیسی)', name), field('رمز عبور', password), h('p', { class: 'muted hint' }, PASSWORD_RULE), picker.node], 'افزودن', async () => {
    const n = name.value.trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,32}$/.test(n)) return 'نام کاربری: ۲ تا ۳۲ حرف انگلیسی، عدد، - یا _.';
    if (['admin', 'bak', '_mds'].includes(n) || n.startsWith('s_')) return 'این نام رزرو شده است.';
    if (passwordError(password.value)) return passwordError(password.value);
    await picker.create();
    await api('POST', 'users', { name: n, password: password.value, folders: picker.chosen() });
    done('کاربر اضافه شد');
  });
}

function editFolders(u, folders) {
  const picker = folderPicker(folders, u.folders);
  form('پوشه‌های کاربر', [h('p', { class: 'muted hint' }, h('bdi', null, u.name), ' · با برداشتن دسترسی، لینک‌های اشتراکی او در آن پوشه هم حذف می‌شوند.'), picker.node], 'ذخیره', async () => {
    await picker.create();
    await api('PATCH', userPath(u), { folders: picker.chosen() });
    done('دسترسی‌ها ذخیره شد');
  });
}

function resetPassword(u) {
  form('ساخت رمز جدید', h('p', { class: 'hint' }, 'رمز فعلی ', h('bdi', null, u.name), ' از کار می‌افتد، از همهٔ دستگاه‌ها خارج می‌شود و لینک‌های اشتراکی او برای همیشه حذف می‌شوند.'), 'ساخت رمز', async () => {
    const password = random(12);
    await api('PATCH', userPath(u), { password });
    await app.refresh();
    open('رمز جدید', [copyRow(password), h('p', { class: 'muted hint mt' }, 'این رمز فقط همین یک بار نشان داده می‌شود.'),
      h('button', { class: 'btn primary block', type: 'button', onclick: close }, 'تمام')]);
  });
}

async function toggle(u, button) {
  if (u.disabled) {
    try { await busy(button, () => api('PATCH', userPath(u), { disabled: false })); } catch (e) { return toast(e.message); }
    return done('فعال شد');
  }
  form('غیرفعال کردن حساب', h('p', { class: 'hint' }, h('bdi', null, u.name), ' دیگر نمی‌تواند وارد شود. فایل‌ها می‌مانند، ولی لینک‌های اشتراکی او برای همیشه حذف می‌شوند.'), 'غیرفعال کن', async () => {
    await api('PATCH', userPath(u), { disabled: true });
    done('غیرفعال شد');
  }, true);
}

function removeUser(u) {
  form('حذف کاربر؟', h('p', { class: 'hint' }, 'حساب ', h('bdi', null, u.name), ' و لینک‌های اشتراکی او برای همیشه حذف می‌شوند و برنمی‌گردند. فایل‌های روی دیسک پاک نمی‌شوند.'), 'حذف کاربر', async () => {
    await api('DELETE', userPath(u));
    done('کاربر حذف شد');
  }, true);
}
