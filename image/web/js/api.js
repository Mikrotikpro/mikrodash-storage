// Calls to the service API (/api) and to copyparty (/f). See docs/API.md.
const MESSAGES = {
  auth: 'دوباره وارد شوید.', forbidden: 'اجازهٔ این کار را ندارید.', bad_request: 'درخواست درست نبود.',
  bad_password: 'رمز فعلی درست نیست.', weak_password: 'رمز باید دست‌کم ۸ نویسه و حداکثر ۶۴ بایت (حدود ۳۲ حرف فارسی) باشد و با فاصله شروع یا تمام نشود.',
  exists: 'همین نام قبلاً ساخته شده است.', not_found: 'پیدا نشد؛ شاید حذف یا جابه‌جا شده است.',
  not_empty: 'پوشه خالی نیست. اول محتوای آن را پاک یا جابه‌جا کنید.', reserved: 'این نام رزرو شده است.',
  bad_name: 'این نام مجاز نیست.', server: 'سرور خطا داد. کمی بعد دوباره امتحان کنید.',
  net: 'ارتباط با روتر برقرار نشد. اتصال را بررسی کنید.',
  banned: 'دسترسی این دستگاه به‌خاطر تلاش‌های ناموفق موقتاً بسته شده است. بعداً دوباره امتحان کنید.',
};

export class Err extends Error {
  constructor(code, status = 0, text = '') {
    super(MESSAGES[code] || MESSAGES.server);
    Object.assign(this, { code, status, text });
  }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const hooks = { denied() {} };   // set by the app: session lost or access removed

export const encPath = p => p.split('/').map(encodeURIComponent).join('/');
export const rawPath = (segs, dir) => '/f/' + segs.join('/') + (dir && segs.length ? '/' : '');
export const fileUrl = (segs, dir) => encPath(rawPath(segs, dir));

export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api/' + path, {
      method,
      headers: { 'X-MDS': '1', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch { throw new Err('net'); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  const e = new Err(data.error || 'server', r.status);
  if (e.code === 'auth') hooks.denied();
  throw e;
}

// A request to copyparty. Retries while it reloads (503); never retries a refusal, which could ban the client.
export async function cp(url, options) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try { r = await fetch(url, { cache: 'no-store', ...options }); } catch { throw new Err('net'); }
    if (r.status === 503 && attempt < 8) { await sleep(700); continue; }
    if (r.ok) return r;
    const text = await r.text().catch(() => '');
    if (r.status === 401 || r.status === 403) {
      if (text.includes('thank you for playing')) throw new Err('banned', 403);
      hooks.denied();
      throw new Err('forbidden', r.status);
    }
    throw new Err(r.status === 404 ? 'not_found' : 'server', r.status, text);
  }
}

const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };

// url is an encoded folder URL ending in "/"
export async function ls(url) {
  const data = await (await cp(url + '?ls')).json();
  const entry = x => ({ name: decode(x.href.split('?')[0].replace(/\/$/, '')), sz: x.sz, ts: x.ts, ext: x.ext });
  const dirs = data.dirs.map(entry);
  let files = data.files.map(entry);
  // an unfinished upload shows as "name" (empty placeholder) plus "name.PARTIAL": merge them into one row
  const partial = new Map();
  for (const f of files) {
    const m = /^(.*)\.PARTIAL(-[^/]*)?$/s.exec(f.name);
    if (m) partial.set(f.name, m[1]);
  }
  // only an empty "name" is a placeholder; a complete file of that name is a separate file and stays
  const placeholders = new Set(files.filter(f => !f.sz && [...partial.values()].includes(f.name)).map(f => f.name));
  files = files.filter(f => !placeholders.has(f.name)).map(f => {
    const name = partial.get(f.name);
    return name === undefined ? f : { ...f, partial: true, disk: f.name, name, placeholder: placeholders.has(name) };
  });
  return { dirs, files };
}

export function multipart(url, fields) {
  const body = new FormData();
  for (const [k, v] of fields) body.append(k, v);
  return cp(url, { method: 'POST', body });
}

export async function login(user, password) {
  const body = new FormData();
  body.append('act', 'login');
  body.append('uname', user);
  body.append('cppwd', password);
  let text;
  try { text = await (await fetch('/', { method: 'POST', body })).text(); } catch { throw new Err('net'); }
  if (text.includes('thank you for playing')) throw new Err('banned', 403);
}
