// DOM building and Persian formatting. Data only ever reaches the page as text nodes or attribute values.
export const $ = (s, root = document) => root.querySelector(s);

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}

const ICONS = {
  drive: 'M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9Z',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  file: 'M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 3v5h5',
  img: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8.5 8a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM21 16l-5-5-9 9',
  vid: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM10 9l5 3-5 3Z',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm11-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  up: 'M12 16V4m-5 5 5-5 5 5M5 20h14',
  down: 'M12 4v12m-5-5 5 5 5-5M5 20h14',
  more: 'M12 5h.01M12 12h.01M12 19h.01',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7m2 3a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17',
  users: 'M9 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM3 20a6 6 0 0 1 12 0m1-15.3a3.5 3.5 0 0 1 0 6.6M18 14.5a6 6 0 0 1 3 5.5',
  gear: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  x: 'M6 6l12 12M18 6 6 18',
  share: 'M6 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM17 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM17 15.500a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM8.3 10.8l6.4-3.6m-6.4 6 6.4 3.6',
  edit: 'M4 20h4L19 9l-4-4L4 16Zm9-13 4 4',
  move: 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm12 6H8m3-3-3 3 3 3',
  trash: 'M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13',
  pause: 'M9 5v14M15 5v14',
  play: 'm8 5 11 7-11 7Z',
  retry: 'M20 11a8 8 0 1 0-2 6m2-12v6h-6',
  chev: 'm15 6-6 6 6 6',
  chevd: 'm6 9 6 6 6-6',
};

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name]);
  if (name === 'more') p.setAttribute('stroke-width', '3');
  svg.append(p);
  return svg;
}

export const fa = (n, d = 0) => new Intl.NumberFormat('fa-IR', { maximumFractionDigits: d }).format(n);
export const GB = 1024 ** 3;
export function size(b) {
  if (!b) return fa(0) + ' بایت';
  if (b >= 1024 ** 4) return fa(b / 1024 ** 4, 1) + ' ترابایت';
  if (b >= GB) return fa(b / GB, 1) + ' گیگابایت';
  if (b >= 1024 ** 2) return fa(b / 1024 ** 2, 1) + ' مگابایت';
  return fa(Math.max(1, Math.round(b / 1024))) + ' کیلوبایت';
}
// t is in unix seconds
export const date = t => new Intl.DateTimeFormat('fa-IR-u-ca-persian', { day: 'numeric', month: 'long', year: 'numeric' }).format(t * 1000);

// copyparty reads at most 64 bytes of a password, and a Persian letter takes two
export const PASSWORD_RULE = 'دست‌کم ۸ نویسه؛ حداکثر ۶۴ نویسهٔ انگلیسی یا حدود ۳۲ حرف فارسی';
export const tooLong = p => new TextEncoder().encode(p).length > 64;
export const passwordError = p => tooLong(p) ? 'رمز بلند است: حداکثر ۶۴ نویسهٔ انگلیسی یا حدود ۳۲ حرف فارسی.'
  : p.length < 8 || p !== p.trim() || /[\p{Cc}]/u.test(p) ? 'رمز باید دست‌کم ۸ نویسه باشد و با فاصله شروع یا تمام نشود.' : '';

export function random(n, abc = 'abcdefghjkmnpqrstuvwxyz23456789') {
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), b => abc[b % abc.length]).join('');
}

export function bar(pct, label) {
  const i = h('i');
  i.style.width = Math.min(100, pct) + '%';
  return h('div', { class: 'bar' + (pct > 85 ? ' full' : ''), role: label && 'meter', 'aria-label': label,
    'aria-valuemin': label && '0', 'aria-valuemax': label && '100', 'aria-valuenow': label && Math.round(Math.min(100, pct)) }, i);
}

export const state = (ic, title, text, ...actions) => h('div', { class: 'card state' },
  h('div', { class: 'mark' }, icon(ic)), h('h2', null, title), h('p', { class: 'muted' }, text), actions);
