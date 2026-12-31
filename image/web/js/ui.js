// Dialogs, toasts and focus handling.
import { $, h, icon } from './dom.js';

const dlg = () => $('#dlg');
let back = null;

export function say(text) { $('#live').textContent = text; }

let toastTimer;
export function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  say(text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// Controls carry data-key so focus survives a re-render.
export const focusKey = () => document.activeElement?.dataset.key || null;
export function focusOn(key) {
  const el = key && [...document.querySelectorAll('[data-key]')].find(e => e.dataset.key === key && e.offsetParent);
  (el || $('#main'))?.focus({ preventScroll: true });
}

export function initDialogs() {
  const d = dlg();
  const outside = e => {
    const r = d.getBoundingClientRect();
    return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let downOut = false;
  d.addEventListener('pointerdown', e => { downOut = outside(e); });
  d.addEventListener('click', e => { if (downOut && outside(e) && !d.dataset.busy) d.close(); });
  d.addEventListener('cancel', e => { if (d.dataset.busy) e.preventDefault(); });
  d.addEventListener('close', () => { if (!d.open && !$('#view').open) focusOn(back); });
  $('#view').addEventListener('close', () => { $('#view').replaceChildren(); if (!d.open) focusOn(back); });
  addEventListener('resize', () => { if (d.open && d.className === 'pop') d.close(); });
}

export function rememberFocus() { back = focusKey(); }

// anchor: show as a small popover next to it on wide screens
export function open(title, body, anchor) {
  const d = dlg();
  delete d.dataset.busy;
  if (!d.open) rememberFocus();
  d.className = '';
  d.style.left = d.style.top = '';
  d.replaceChildren(h('div', { class: 'dh' }, h('h2', { id: 'dt' }, title),
    h('button', { class: 'icon', type: 'button', 'aria-label': 'بستن', onclick: () => { if (!d.dataset.busy) d.close(); } }, icon('x'))), ...[body].flat());
  if (anchor && matchMedia('(min-width:600px)').matches) {
    if (d.open) d.close();
    d.className = 'pop';
    d.showModal();
    const r = anchor.getBoundingClientRect();
    d.style.left = Math.max(8, Math.min(r.left, innerWidth - 228)) + 'px';
    d.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - d.offsetHeight - 8)) + 'px';
  } else if (!d.open) d.showModal();
  ($('input:not([type=radio]):not([type=checkbox]),select', d) || $('.menu button,.menu a,.foot .btn', d))?.focus();
}

export const close = () => dlg().close();

export const errorLine = () => h('p', { class: 'err', role: 'alert' });

export const field = (label, control) => h('label', { class: 'f' }, label, control);

// Saving on a router's USB drive can take a while: say so as long as `task` runs.
export const SLOW = 'در حال ذخیره روی روتر… ممکن است تا یک دقیقه طول بکشد.';
export async function busy(button, task) {
  if (button.disabled) return;
  const old = [...button.childNodes];
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const timer = setTimeout(() => { button.textContent = 'در حال انجام…'; say(SLOW); }, 300);
  try { return await task(); }
  catch (x) {
    // no reply does not mean nothing changed
    if (x.code === 'net') dispatchEvent(new Event('mds:stale'));
    throw x;
  } finally {
    clearTimeout(timer);
    button.replaceChildren(...old);
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

// A dialog form. submit(form) may throw (the message is shown) or return a string to show as the error.
export function form(title, content, okLabel, submit, danger) {
  const err = errorLine();
  const ok = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary') }, okLabel);
  const wait = h('p', { class: 'muted hint mt', hidden: true }, SLOW);
  const cancel = h('button', { type: 'button', class: 'btn', onclick: close }, 'انصراف');
  const f = h('form', { novalidate: true }, content, err, wait,
    h('div', { class: 'foot' }, ok, cancel));
  f.addEventListener('submit', async e => {
    e.preventDefault();
    if (ok.disabled) return;
    err.textContent = '';
    const d = dlg();
    const slow = setTimeout(() => { if (f.isConnected) wait.hidden = false; }, 300);
    d.dataset.busy = '1';
    cancel.disabled = true;
    try { err.textContent = (await busy(ok, () => submit(f))) || ''; }
    catch (x) { err.textContent = x.message; }
    clearTimeout(slow);
    wait.hidden = true;
    cancel.disabled = false;
    if (f.isConnected) delete d.dataset.busy;
  });
  open(title, f);
  return { form: f, error: err };
}

export function menu(title, items, anchor) {
  open(h('bdi', null, title), h('div', { class: 'menu' }, items.filter(Boolean).map(([ic, label, run, extra]) =>
    h('button', { type: 'button', class: extra, onclick: () => run(anchor) }, icon(ic), label))), anchor);
}

export function copyRow(text) {
  const code = h('div', { class: 'code' }, text);
  const b = h('button', { type: 'button', class: 'btn', onclick: () => copy(text, b, code) }, 'کپی');
  return h('div', { class: 'copyrow' }, code, b);
}

export async function copy(text, button, source) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    if (source) getSelection().selectAllChildren(source);
    if (!document.execCommand('copy')) return toast('کپی نشد؛ متن را دستی انتخاب کنید.');
  }
  say('کپی شد');
  if (button.dataset.busy) return;
  button.dataset.busy = '1';
  const old = button.textContent;
  button.textContent = 'کپی شد ✓';
  setTimeout(() => { button.textContent = old; delete button.dataset.busy; }, 1500);
}
