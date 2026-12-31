// Share links and settings.
import { h, icon, fa, size, date, bar, state, PASSWORD_RULE, passwordError } from './dom.js';
import { api } from './api.js';
import { form, field, errorLine, copy, copyRow, toast, busy } from './ui.js';
import { app } from './app.js';

export async function linksView() {
  const { shares } = await api('GET', 'shares');
  const title = h('div', { class: 'head' }, h('h1', null, 'لینک‌های اشتراکی'));
  if (!shares.length) return [title, state('link', 'هنوز لینکی نساخته‌اید', 'از منوی کنار هر فایل، «اشتراک‌گذاری» را بزنید.',
    h('a', { class: 'btn plain', href: '#files' }, 'رفتن به فایل‌ها'))];
  return [title, h('ul', { class: 'card rows links' }, shares.sort((a, b) => b.created - a.created).map(linkRow))];
}

function linkRow(s) {
  const url = location.origin + '/s/' + s.key;
  const parts = s.path.split('/').filter(Boolean);
  if (parts[0] === 'f') parts.shift();
  const name = parts.at(-1) || 'همهٔ پوشه‌ها';
  const expired = s.expires && s.expires * 1000 < Date.now();
  const copyButton = h('button', { class: 'btn quiet', type: 'button', 'data-key': 'copy-' + s.key, onclick: () => copy(url, copyButton) }, 'کپی لینک');
  return h('li', null,
    h('div', { class: 'main' }, h('span', { class: 'ft' }, icon('link')), h('span', { class: 'txt' },
      h('span', { class: 'name', title: parts.join('/') }, h('bdi', null, name)),
      h('span', { class: 'muted' }, s.password ? 'رمزدار' : 'بدون رمز', ' · ',
        expired ? h('span', { class: 'badge off' }, 'منقضی شده') : s.expires ? 'تا ' + date(s.expires) : 'بدون انقضا',
        app.me.admin ? [' · سازنده: ', h('bdi', null, s.owner)] : null),
      h('span', { class: 'muted name' }, h('bdi', { dir: 'ltr' }, url)))),
    expired ? null : h('a', { class: 'btn quiet plain', href: '/s/' + s.key, target: '_blank', rel: 'noopener' }, 'دیدن صفحه'),
    copyButton,
    h('button', { class: 'btn quiet danger', type: 'button', 'data-key': 'unlink-' + s.key, onclick: async e => {
      try { await busy(e.currentTarget, () => api('DELETE', 'shares/' + encodeURIComponent(s.key))); } catch (e) { return toast(e.message); }
      toast('لینک حذف شد');
      app.refresh();
    } }, 'حذف لینک'));
}

export async function settingsView() {
  await app.reload();
  const admin = app.me.admin;
  const card = (title, ...body) => h('section', { class: 'card' }, h('h2', null, title), body);
  let space;
  if (admin) {
    const { total, free } = app.disk;
    space = card('فضای دیسک', bar((total - free) / total * 100), h('p', null, `${size(total - free)} از ${size(total)} پر است`),
      h('p', { class: 'muted' }, `${size(free)} (${fa(free / total * 100)}٪) خالی`));
  } else {
    space = card('فضای من', app.me.folders.length ? app.me.folders.map(f => [
      h('p', null, h('bdi', null, f.name), ': ', f.quota ? `${size(f.used)} از ${size(f.quota)}` : size(f.used)),
      f.quota ? bar(f.used / f.quota * 100) : null]) : h('p', { class: 'muted' }, 'هنوز پوشه‌ای ندارید.'));
  }
  return [
    h('div', { class: 'head' }, h('h1', null, 'تنظیمات')),
    h('div', { class: 'settings' },
      space,
      card('نشانی سرور', copyRow(location.origin), h('p', { class: 'muted mt' }, 'با این نشانی از هر جا وارد فضای خود شوید.')),
      card('تغییر رمز من', passwordForm()),
      admin ? card('حساب پشتیبان‌گیری',
        h('p', { class: 'muted hint' }, 'این حساب فقط فایل می‌فرستد؛ نمی‌تواند چیزی را ببیند، دانلود یا پاک کند. فایل‌های رسیده را در پوشهٔ ',
          h('a', { class: 'accent', href: '#files/backup' }, 'backup'), ' می‌بینید.'),
        h('ol', null,
          h('li', null, 'در دستگاه یا برنامهٔ پشتیبان‌گیر، این نشانی را وارد کنید:', copyRow(location.origin + '/backup/')),
          h('li', null, 'نام کاربری: ', h('bdi', null, 'bak')),
          h('li', null, 'رمز حساب bak را وارد کنید (همان که هنگام نصب ساخته شده است).'),
          h('li', null, 'فایل را با روش HTTP (دستور PUT یا POST) بفرستید.'),
          h('li', null, 'فایل خالی نفرستید.')),
        h('p', { class: 'muted mt' }, 'اتصال WebDAV (درایو شبکه) و نشانی‌های قدیمیِ خارج از ', h('bdi', null, '/backup/'), ' بسته شده‌اند.')) : null,
      card('خروج', h('p', { class: 'muted hint' }, 'با حساب ', h('bdi', null, app.me.name), ' وارد شده‌اید.'),
        h('button', { class: 'btn danger', type: 'button', onclick: app.logout }, 'خروج از حساب'))),
  ];
}

function passwordForm() {
  const input = auto => h('input', { type: 'password', autocomplete: auto, dir: 'ltr' });
  const old = input('current-password');
  const a = input('new-password');
  const b = input('new-password');
  const message = errorLine();
  const ok = h('button', { class: 'btn primary' }, 'ذخیرهٔ رمز');
  const f = h('form', { novalidate: true }, field('رمز فعلی', old), field('رمز جدید', a), h('p', { class: 'muted hint' }, PASSWORD_RULE),
    field('تکرار رمز جدید', b), message, ok);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    message.classList.remove('accent');
    message.textContent = !old.value ? 'رمز فعلی را وارد کنید.'
      : passwordError(a.value) || (a.value !== b.value ? 'تکرار رمز یکسان نیست.' : '');
    if (message.textContent) return;
    try {
      await busy(ok, () => api('POST', 'password', { old: old.value, new: a.value }));
      f.reset();
      message.classList.add('accent');
      message.textContent = 'رمز عوض شد.';
    } catch (x) { message.textContent = x.message; }
  });
  return f;
}
