// Files: home (top-level folders), folder listing, file actions, preview.
import { $, h, icon, fa, size, date, bar, state, random } from './dom.js';
import { api, cp, ls, multipart, rawPath, fileUrl, encPath } from './api.js';
import { open, close, menu, form, field, copyRow, toast, say, focusKey, focusOn, rememberFocus } from './ui.js';
import { app } from './app.js';
import { folderNameError, newFolder, editFolder, renameFolder, editAccess, deleteFolder } from './folders.js';
import { pickFiles } from './upload.js';

export const here = { dir: null };   // folder on screen as path segments ([] = home), null elsewhere
let query = '';
let shownDir = '';

const EXT = {
  img: /^(jpe?g|png|gif|webp|bmp|avif|heic|heif|svg)$/i,
  vid: /^(mp4|webm|mov|mkv|m4v|ogv)$/i,
  music: /^(mp3|m4a|aac|ogg|opus|wav|flac)$/i,
};
const kindOf = name => Object.keys(EXT).find(k => EXT[k].test(name.split('.').pop())) || 'file';

const isHeic = name => /\.(heic|heif)$/i.test(name);

// route parts -> path segments, or null if not a safe path
export function parseDir(parts) {
  try {
    const segs = parts.map(decodeURIComponent);
    return segs.every(s => s && s !== '.' && s !== '..' && !s.includes('/')) ? segs : null;
  } catch { return null; }
}
export const hashOf = segs => '#files' + segs.map(s => '/' + encodeURIComponent(s)).join('');

export function nameError(n) {
  if (!n) return 'نام را بنویسید.';
  if (n === '.' || n === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(n)) return 'نام نباید این نویسه‌ها را داشته باشد: \\ / : * ? " < > |';
  if (new TextEncoder().encode(n).length > 240) return 'نام خیلی بلند است.';
  return '';
}

const allowed = segs => !segs.length || app.me.folders.some(f => f.name === segs[0]);

export async function filesView(rest, alive) {
  const dir = parseDir(rest);
  here.dir = null;
  // never ask for a folder we may not have: refusals get the client banned
  if (dir && !allowed(dir)) await app.reload();
  if (!dir || !allowed(dir)) { location.replace('#files'); return null; }
  if (dir.join('/') !== shownDir) { query = ''; shownDir = dir.join('/'); }

  if (app.me.name === 'bak') {
    here.dir = ['backup'];
    return [head(), state('up', 'این حساب فقط فایل می‌فرستد', 'فایل‌ها به پوشهٔ پشتیبان می‌روند و از این حساب دیده نمی‌شوند.',
      h('button', { class: 'btn primary', type: 'button', onclick: () => pickFiles(['backup']) }, icon('up'), 'آپلود فایل'))];
  }

  let data;
  try { data = dir.length ? await ls(fileUrl(dir, true)) : await homeData(); }
  catch (e) {
    if (e.code !== 'not_found') throw e;
    return [head(), crumbs(dir), state('folder', 'پوشه پیدا نشد', e.message, h('a', { class: 'btn primary plain', href: '#files' }, 'بازگشت به فایل‌ها'))];
  }
  if (!alive()) return null;
  here.dir = dir;

  const upload = () => pickFiles(dir);
  const uploadButton = (cls, label = 'آپلود', key = cls) =>
    h('button', { class: 'btn primary ' + cls, type: 'button', 'data-key': 'up-' + key, onclick: upload }, icon('up'), label);
  const canUpload = dir.length || app.me.folders.some(f => f.name !== 'backup');
  const newButton = (dir.length || app.me.admin) ? h('button', { class: 'btn', type: 'button', 'data-key': 'newdir',
    onclick: () => dir.length ? newDir(dir) : newFolder() }, icon('folder'), 'پوشهٔ جدید') : null;

  const listing = h('div', { id: 'listing' });
  const draw = () => drawList(listing, dir, data, uploadButton);
  const search = h('input', { type: 'search', id: 'q', 'data-key': 'q', 'aria-label': 'جست‌وجو در این پوشه', placeholder: 'جست‌وجو در این پوشه', value: query,
    oninput: e => { query = e.target.value; draw(); } });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'نحوهٔ نمایش' },
    [['list', 'نمایش فهرستی'], ['grid', 'نمایش کاشی']].map(([k, t]) => h('button', { type: 'button', 'data-key': 'layout-' + k,
      'aria-pressed': String(app.layout === k), 'aria-label': t, onclick: () => { app.layout = k; app.refresh(); } }, icon(k))));
  draw();
  return [
    head(h('span', { class: 'group' }, newButton, canUpload ? uploadButton('upload') : null)),
    crumbs(dir),
    h('div', { class: 'tools' }, h('div', { class: 'search' }, icon('search'), search), seg),
    canUpload && (data.dirs.length || data.files.length) ? h('button', { class: 'drop', type: 'button', 'data-key': 'drop', onclick: upload }, icon('up'), 'فایل‌ها را اینجا بکشید یا کلیک کنید') : '',
    listing,
    canUpload ? uploadButton('fab') : '',
  ];
}

// The admin's home lists every folder with who may use it, plus loose files. Others see only their grants.
async function homeData() {
  if (!app.me.admin) {
    await app.reload();
    return { dirs: app.me.folders.map(f => ({ ...f, top: true })), files: [] };
  }
  const [{ folders }, root] = await Promise.all([api('GET', 'folders'), ls('/f/'), app.reload()]);
  return { dirs: folders.map(f => ({ ...f, top: true })), files: root.files };
}

const head = actions => h('div', { class: 'head' }, h('h1', null, 'فایل‌ها'), actions);

function crumbs(dir) {
  const parts = [app.me.admin ? 'همهٔ پوشه‌ها' : 'پوشه‌های من', ...dir];
  return h('div', { class: 'crumbs', role: 'navigation', 'aria-label': 'مسیر' }, parts.map((name, i) => [
    h('a', { href: hashOf(dir.slice(0, i)), 'aria-current': i === parts.length - 1 ? 'page' : null }, h('bdi', null, name)),
    i < parts.length - 1 ? icon('chev') : null]));
}

function drawList(box, dir, data, uploadButton) {
  const all = [...data.dirs.map(d => ({ ...d, isDir: true })), ...data.files];
  const q = query.trim().toLocaleLowerCase();
  const list = all.filter(x => x.name.toLocaleLowerCase().includes(q));
  if (!all.length) {
    box.replaceChildren(!dir.length
      ? state('folder', app.me.admin ? 'هنوز پوشه‌ای نیست' : 'هنوز پوشه‌ای ندارید', app.me.admin ? 'با «پوشهٔ جدید» اولین پوشه را بسازید.' : 'از مدیر بخواهید به شما دسترسی بدهد.')
      : state('folder', 'این پوشه خالی است', 'با دکمهٔ زیر اولین فایل را اضافه کنید.', uploadButton('', 'آپلود فایل', 'empty')));
    return;
  }
  if (!list.length) {
    box.replaceChildren(state('search', 'چیزی پیدا نشد', 'نام دیگری را امتحان کنید.', h('button', { class: 'btn', type: 'button',
      onclick: () => { query = ''; $('#q').value = ''; drawList(box, dir, data, uploadButton); $('#q').focus(); } }, 'پاک کردن جست‌وجو')));
    return;
  }
  const grid = app.layout === 'grid';
  box.replaceChildren(h('ul', { class: grid ? 'grid' : 'card rows' }, list.map(x => row(x, dir, grid))));
}

function row(x, dir, grid) {
  const segs = [...dir, x.disk || x.name];
  const kind = x.isDir ? 'folder' : kindOf(x.name);
  const thumb = h('span', { class: 'ft' + (x.isDir ? ' dir' : '') }, icon(kind));
  if ((kind === 'img' || kind === 'vid') && !x.partial && x.sz) {
    // HEIC only converts to JPEG here: the image's Pillow writes no WebP, and ffmpeg reads no HEVC
    const img = h('img', { src: fileUrl(segs) + (isHeic(x.name) ? '?th=j' : '?th=w'), alt: '', loading: 'lazy' });
    img.addEventListener('error', () => img.remove());
    thumb.append(img);
  }
  const meta = [];
  if (x.top) {
    meta.push(h('span', { class: 'muted' }, x.quota ? `${size(x.used)} از ${size(x.quota)}` : size(x.used)));
    if (x.quota) meta.push(bar(x.used / x.quota * 100, 'فضای مصرف‌شده'));
    if (app.me.admin) meta.push(h('span', { class: 'muted wrap' }, x.reserved ? 'ویژهٔ پشتیبان‌گیری (رزرو)'
      : x.users.length ? ['دسترسی: ', x.users.map((u, i) => [i ? '، ' : '', h('bdi', null, u)])] : 'دسترسی: فقط مدیر'));
  } else {
    const bits = [x.partial ? 'آپلود ناتمام' : x.isDir ? 'پوشه' : size(x.sz)];
    if (!grid && x.ts) bits.push(date(x.ts));
    meta.push(h('span', { class: 'muted' }, bits.join(' · ')));
  }
  const inner = [thumb, h('span', { class: 'txt' }, h('span', { class: 'name', title: x.name }, h('bdi', null, x.name)), meta)];
  const key = x.disk || x.name;
  const main = x.isDir ? h('a', { class: 'main', href: hashOf(segs), 'data-key': 'open-' + key }, inner)
    : kind !== 'file' && !x.partial ? h('button', { class: 'main', type: 'button', 'data-key': 'open-' + key, onclick: () => preview(x, segs, kind) }, inner)
    : h('div', { class: 'main' }, inner);
  const download = x.isDir || x.partial ? null : h('a', { class: 'icon dl', href: fileUrl(segs) + '?dl', download: x.name, 'aria-label': 'دانلود ' + x.name, 'data-key': 'dl-' + key,
    onclick: () => say('دانلود شروع شد') }, icon('down'), h('span', null, 'دانلود'));
  const more = h('button', { class: 'icon', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': 'گزینه‌های ' + x.name, 'data-key': 'more-' + key,
    onclick: e => actions(x, dir, e.currentTarget) }, icon('more'));
  return grid ? h('li', { class: 'card' }, main, h('div', { class: 'acts' }, download || h('span'), more))
    : h('li', null, main, download, more);
}

function actions(x, dir, anchor) {
  const segs = [...dir, x.disk || x.name];
  const zip = () => {
    close();
    h('a', { href: fileUrl(segs, true) + '?zip', download: x.name + '.zip' }).click();   // a download, not a navigation
    toast('دانلود زیپ شروع شد');
  };
  if (x.partial) return menu(x.name, [['trash', 'حذف فایل ناتمام', () => removeItem(x, dir), 'danger']], anchor);
  const items = [
    x.isDir && ['down', 'دانلود (فایل زیپ)', zip],
    ['share', 'اشتراک‌گذاری', () => share(segs, x.isDir, x.name)],
  ];
  if (x.top) {
    // top-level folders are managed by the admin through the service only
    if (app.me.admin) {
      // a name from an older install (for example with a dot) must be changed before it can be granted or limited
      const named = run => () => x.reserved || !folderNameError(x.name) ? run(x) : (close(), toast('اول نام این پوشه را تغییر دهید.'));
      if (!x.reserved) items.push(['users', 'دسترسی‌ها', named(editAccess)]);
      items.push(['drive', 'سقف فضا', named(editFolder)]);
      if (!x.reserved) items.push(['edit', 'تغییر نام', () => renameFolder(x)], ['trash', 'حذف', () => deleteFolder(x), 'danger']);
    }
  } else {
    items.push(['edit', 'تغییر نام', () => rename(x, dir)], ['move', 'انتقال', () => move(x, dir)],
      ['trash', 'حذف', () => removeItem(x, dir), 'danger']);
  }
  menu(x.name, items, anchor);
}

async function done(message) {
  const key = focusKey();
  close();
  toast(message);
  await app.refresh();
  focusOn(key);
}

const post = url => cp(url, { method: 'POST' });
const moveTo = (from, to) => post(fileUrl(from) + '?move=' + encodeURIComponent(rawPath(to)));
const conflict = e => e.text?.includes('target file exists') || e.status === 405 ? 'همین نام در مقصد هست.' : e.message;

function newDir(dir) {
  const input = h('input', { type: 'text', dir: 'auto', maxlength: 120 });
  form('پوشهٔ جدید', field('نام پوشه', input), 'ساخت پوشه', async () => {
    const name = input.value.trim();
    if (nameError(name)) return nameError(name);
    try { await multipart(fileUrl(dir, true), [['act', 'mkdir'], ['name', name]]); }
    catch (e) { return conflict(e); }
    done('پوشه ساخته شد');
  });
}

function rename(x, dir) {
  const input = h('input', { type: 'text', dir: 'auto', value: x.name });
  form('تغییر نام', field('نام جدید', input), 'ذخیره', async () => {
    const name = input.value.trim();
    if (name === x.name) return close();
    if (nameError(name)) return nameError(name);
    try { await moveTo([...dir, x.name], [...dir, name]); }
    catch (e) { return conflict(e); }
    done('نام تغییر کرد');
  });
}

// Folder chooser. Users stay inside the current top-level folder (moving across folders is the admin's job).
function move(x, dir) {
  const source = [...dir, x.name];
  const floor = app.me.admin ? 0 : 1;
  const inside = segs => x.isDir && source.every((s, i) => segs[i] === s);
  const show = async at => {
    let subs;
    try {
      subs = at.length ? (await ls(fileUrl(at, true))).dirs.map(d => d.name)
        : app.me.folders.map(f => f.name);
    } catch (e) { close(); return toast(e.message); }
    const options = subs.map(n => [...at, n]).filter(s => !inside(s));
    const usable = s => s.length && s.join('/') !== dir.join('/');
    const radio = (segs, label, checked) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'dest', value: JSON.stringify(segs), checked }), icon('folder'), h('bdi', null, label));
    const content = h('fieldset', null, h('legend', { class: 'muted' }, 'مقصد: ', h('bdi', null, at.join(' / ') || 'همهٔ پوشه‌ها')),
      usable(at) ? h('div', { class: 'pick' }, radio(at, 'همین‌جا', true)) : null,
      options.map(s => h('div', { class: 'pick' }, usable(s) ? radio(s, s.at(-1)) : h('span', { class: 'check' }, icon('folder'), h('bdi', null, s.at(-1))),
        h('button', { type: 'button', class: 'icon', 'aria-label': 'رفتن به داخل ' + s.at(-1), onclick: () => show(s) }, icon('chev')))),
      !usable(at) && !options.length ? h('p', { class: 'muted' }, 'پوشهٔ دیگری اینجا نیست. اول یک پوشه بسازید.') : null,
      at.length > floor ? h('button', { type: 'button', class: 'btn quiet', onclick: () => show(at.slice(0, -1)) }, 'یک پوشه بالاتر') : null);
    form('انتقال به…', content, 'انتقال', async f => {
      const picked = new FormData(f).get('dest');
      if (!picked) return 'پوشهٔ مقصد را انتخاب کنید.';
      try { await moveTo(source, [...JSON.parse(picked), x.name]); }
      catch (e) { return conflict(e); }
      done('منتقل شد');
    });
  };
  show(dir);
}

function removeItem(x, dir) {
  const what = h('p', { class: 'hint' }, h('bdi', null, x.name), x.isDir ? ' و همهٔ محتوای آن' : '', ' برای همیشه پاک می‌شود و برنمی‌گردد.');
  form('حذف شود؟', what, 'حذف', async () => {
    await post(fileUrl([...dir, x.disk || x.name], x.isDir) + '?delete');
    if (x.placeholder) await post(fileUrl([...dir, x.name]) + '?delete').catch(e => { if (e.code !== 'not_found') throw e; });
    done('حذف شد');
  }, true);
}

export function share(segs, isDir, name) {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', dir: 'ltr' });
  const exp = h('select', null, [['1440', `${fa(1)} روز`], ['10080', `${fa(7)} روز`], ['43200', `${fa(30)} روز`], ['', 'بدون انقضا']]
    .map(([v, t]) => h('option', { value: v, selected: v === '10080' }, t)));
  form('اشتراک‌گذاری', [h('p', { class: 'muted hint' }, h('bdi', null, name)), field('رمز لینک (اختیاری)', pw), field('اعتبار', exp)], 'ساخت لینک', async () => {
    if (pw.value && !/^[A-Za-z0-9._-]{4,32}$/.test(pw.value)) return 'رمز لینک: ۴ تا ۳۲ حرف انگلیسی، عدد، نقطه، خط تیره یا زیرخط.';
    const k = random(12, 'abcdefghijklmnopqrstuvwxyz0123456789');
    // post to the shared folder itself (or the file's folder): a user has no access above their own folder
    await cp(fileUrl(isDir ? segs : segs.slice(0, -1), true) + '?share', { method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ k, vp: [rawPath(segs, isDir)], pw: pw.value, exp: exp.value, perms: ['read'] }) });
    const until = exp.value ? 'معتبر تا ' + date(Date.now() / 1000 + exp.value * 60) : 'بدون انقضا';
    open('لینک آماده است', [copyRow(location.origin + '/s/' + k),
      h('p', { class: 'muted hint mt' }, `${pw.value ? 'رمزدار' : 'بدون رمز'} · ${until}`),
      h('button', { class: 'btn primary block', type: 'button', onclick: close }, 'تمام')]);
  });
}

function preview(x, segs, kind) {
  rememberFocus();
  const view = $('#view');
  const src = fileUrl(segs);
  // browsers other than Safari cannot show HEIC: the server converts it
  const heic = isHeic(x.name);
  const media = kind === 'img' ? h('img', { src: heic ? null : src, alt: x.name })
    : h(kind === 'vid' ? 'video' : 'audio', { src, controls: true, playsinline: true, preload: 'metadata' });
  const failed = () => media.replaceWith(h('p', null, 'پیش‌نمایش این فایل در این مرورگر ممکن نیست. آن را دانلود کنید.'));
  media.addEventListener('error', failed);
  view.replaceChildren(
    h('div', { class: 'dh' }, h('h2', { id: 'vt' }, h('bdi', null, x.name)),
      h('button', { class: 'icon', type: 'button', 'aria-label': 'بستن', onclick: () => view.close() }, icon('x'))),
    h('div', { class: 'stage' }, heic ? h('p', { role: 'status' }, 'در حال آماده‌سازی تصویر…') : null, media),
    h('div', { class: 'bot' }, h('a', { class: 'btn plain', href: src + '?dl', download: x.name }, icon('down'), 'دانلود'),
      h('button', { class: 'btn', type: 'button', onclick: () => { view.close(); share(segs, false, x.name); } }, icon('share'), 'اشتراک‌گذاری')));
  view.showModal();
  if (heic) converted(src, media, failed);
}

// copyparty answers a failed conversion with a placeholder SVG, so look at what came back
async function converted(src, img, failed) {
  const note = img.previousSibling;
  try {
    const blob = await (await cp(src + '?th=jf3')).blob();
    if (!/^image\/(webp|jpeg)/.test(blob.type)) throw new Error(blob.type);
    img.src = URL.createObjectURL(blob);
    img.addEventListener('load', () => URL.revokeObjectURL(img.src), { once: true });
  } catch { failed(); }
  note?.remove();
}
