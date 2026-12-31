// Admin: top-level folders (create, rename, quota, access, delete).
import { h, icon, fa, size, GB } from './dom.js';
import { api } from './api.js';
import { form, field, close, toast } from './ui.js';
import { app } from './app.js';

export function folderNameError(n) {
  if (!n) return 'نام پوشه را بنویسید.';
  // same rule as the service: ASCII letters and digits, accented Latin, Persian letters, marks and digits
  const fine = [...n].every(c => /[A-Za-z0-9 _\u200c-]/.test(c) || (/[\u00c0-\u024f]/.test(c) && /\p{L}/u.test(c))
    || (/[\u0600-\u06ff]/.test(c) && /[\p{L}\p{M}\p{Nd}]/u.test(c)));
  if ([...n].length > 64 || !fine || n !== n.trim() || !/[\p{L}\p{N}]/u.test(n))
    return 'نام پوشه فقط حرف فارسی یا انگلیسی، عدد، فاصله، - و _ باشد (تا ۶۴ نویسه).';
  if (/^(backup|_mds)$/i.test(n)) return 'این نام رزرو شده است.';
  return '';
}

export const folderPath = name => 'folders/' + encodeURIComponent(name);

export function quotaSelect(current = null) {
  const options = [...new Set([null, ...[1, 5, 10, 20, 50, 100, 500].map(g => g * GB), current])]
    .sort((a, b) => (a || 0) - (b || 0));
  return h('select', { name: 'quota' }, options.map(q =>
    h('option', { value: q ?? '', selected: q === current }, q ? size(q) : 'بدون سقف')));
}
export const quotaValue = select => select.value ? Number(select.value) : null;

async function done(message) {
  close();
  toast(message);
  await app.reload();
  await app.refresh();
}

export function newFolder() {
  const name = h('input', { type: 'text', dir: 'auto' });
  const quota = quotaSelect();
  form('پوشهٔ جدید', [field('نام پوشه', name), field('سقف فضا', quota),
    h('p', { class: 'muted hint' }, 'بعد از ساخت، از منوی پوشه «دسترسی‌ها» را برای کاربران تنظیم کنید.')], 'ساخت پوشه', async () => {
    const n = name.value.normalize('NFC').trim();
    if (folderNameError(n)) return folderNameError(n);
    await api('POST', 'folders', { name: n, quota: quotaValue(quota) });
    done('پوشه ساخته شد');
  });
}

export function renameFolder(folder) {
  const name = h('input', { type: 'text', dir: 'auto', value: folder.name });
  form('تغییر نام پوشه', [field('نام جدید', name), h('p', { class: 'muted hint' }, 'دسترسی کاربران حفظ می‌شود، ولی لینک‌های اشتراکی این پوشه حذف می‌شوند.')], 'ذخیره', async () => {
    const n = name.value.normalize('NFC').trim();
    if (n === folder.name) return close();
    if (folderNameError(n)) return folderNameError(n);
    await api('PATCH', folderPath(folder.name), { name: n });
    done('نام تغییر کرد');
  });
}

export function editFolder(folder) {
  const quota = quotaSelect(folder.quota);
  const { error } = form('سقف فضای پوشه', [h('p', { class: 'muted hint' }, h('bdi', null, folder.name), ' · مصرف فعلی: ', size(folder.used)),
    field('سقف فضا', quota)], 'ذخیره', async () => {
    await api('PATCH', folderPath(folder.name), { quota: quotaValue(quota) });
    done('سقف فضا تغییر کرد');
  });
  const warn = () => { error.textContent = quota.value && Number(quota.value) < folder.used ? 'کمتر از مصرف فعلی است؛ آپلود تازه ممکن نمی‌شود.' : ''; };
  quota.addEventListener('change', warn);
  warn();
}

export async function editAccess(folder) {
  let users;
  try { users = (await api('GET', 'users')).users.filter(u => !u.admin && u.name !== 'bak'); }
  catch (e) { close(); return toast(e.message); }
  const boxes = users.map(u => h('input', { type: 'checkbox', checked: u.folders.includes(folder.name) }));
  form('دسترسی‌ها', [h('p', { class: 'muted hint' }, h('bdi', null, folder.name), ' · مدیر همیشه دسترسی دارد. با برداشتن تیک یک کاربر، لینک‌های اشتراکی او در این پوشه حذف می‌شوند.'),
    users.length ? h('fieldset', null, h('legend', { class: 'sr' }, 'کاربران'), users.map((u, i) =>
      h('label', { class: 'check' }, boxes[i], icon('users'), h('bdi', null, u.name))))
      : h('p', { class: 'hint' }, 'هنوز کاربری ندارید. از صفحهٔ «کاربران» اضافه کنید.')], 'ذخیره', async () => {
    for (const [i, u] of users.entries()) {
      const had = u.folders.includes(folder.name);
      if (boxes[i].checked === had) continue;
      const folders = had ? u.folders.filter(f => f !== folder.name) : [...u.folders, folder.name];
      await api('PATCH', 'users/' + encodeURIComponent(u.name), { folders });
      u.folders = folders;
    }
    done('دسترسی‌ها ذخیره شد');
  });
}

export function deleteFolder(folder) {
  form('حذف پوشه؟', h('p', { class: 'hint' }, 'پوشهٔ ', h('bdi', null, folder.name), ' حذف می‌شود. فقط پوشهٔ خالی حذف می‌شود.'), 'حذف پوشه', async () => {
    await api('DELETE', folderPath(folder.name));
    done('پوشه حذف شد');
  }, true);
}
