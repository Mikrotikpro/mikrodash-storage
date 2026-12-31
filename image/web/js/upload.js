// Resumable chunked upload (up2k) and the upload tray. Files go one at a time.
import { $, h, icon, fa, size } from './dom.js';
import { cp, sleep, hooks, encPath, fileUrl } from './api.js';
import { form, close, say, toast, focusKey, focusOn } from './ui.js';
import { app } from './app.js';
import { here } from './files.js';

let jobs = [];
let seq = 0;
let folded = false;
let running = false;
let refused = 0;   // refusals in a row
let pickTarget = null;

// same rule as copyparty's up2k_chunksize
export function chunkSize(bytes) {
  let chunk = 1024 * 1024, step = 512 * 1024;
  for (;;) {
    for (const mul of [1, 2]) {
      const n = Math.ceil(bytes / chunk);
      if (n <= 256 || (chunk >= 32 * 1024 * 1024 && n <= 4096)) return chunk;
      chunk += step;
      step *= mul;
    }
  }
}

const WHY = {
  net: 'ناموفق: ارتباط قطع شد', quota: 'ناموفق: سقف فضای پوشه پر است', disk: 'ناموفق: دیسک روتر پر است',
  denied: 'ناموفق: دسترسی ندارید', read: 'ناموفق: فایل خوانده نشد', server: 'ناموفق: سرور فایل را نپذیرفت',
  held: 'متوقف شد: سرور چند فایل پشت سر هم را نپذیرفت',
  partial: 'ناموفق: آپلود ناتمام همین فایل در پوشهٔ دیگری هست؛ آن را ادامه دهید یا حذف کنید',
};
const NO_RETRY = ['denied', 'partial', 'server'];   // asking again would only be refused again

class Fail extends Error { constructor(why) { super(why); this.why = why; } }
class Stopped extends Error {}

function classify(status, text) {
  if (status === 403) return 'denied';
  if (/exceeded max (size|num)|volume.*full/i.test(text)) return 'quota';
  if (/(HDD|disk|storage).*full|free space|storage space|No space left/i.test(text)) return 'disk';
  if (text.includes('partial upload exists')) return 'partial';
  return 'server';
}

export function pickFiles(dir) {
  pickTarget = dir;
  $('#picker').click();
}

export function addFiles(files, dir) {
  if (!files.length || !app.me) return;
  if (!dir?.length) return chooseFolder(files);
  for (const file of files) jobs.push({ id: ++seq, file, dir: [...dir], state: 'queue', hashes: null, pct: 0, sent: 0 });
  folded = false;
  draw();
  say('آپلود شروع شد');
  run();
}

function chooseFolder(files) {
  const folders = app.me.folders.filter(f => f.name !== 'backup').map(f => f.name);
  if (!folders.length) return toast('پوشه‌ای برای آپلود ندارید.');
  if (folders.length === 1) return addFiles(files, folders);
  form('آپلود در کدام پوشه؟', h('fieldset', null, h('legend', { class: 'sr' }, 'پوشهٔ مقصد'), folders.map((name, i) =>
    h('label', { class: 'check' }, h('input', { type: 'radio', name: 'dest', value: name, checked: !i }), icon('folder'), h('bdi', null, name)))),
    'آپلود', f => { close(); addFiles(files, [new FormData(f).get('dest')]); });
}

async function run() {
  if (running) return;
  running = true;
  for (let job; (job = jobs.find(j => j.state === 'queue'));) await upload(job);
  running = false;
  draw();
}

const alive = (job, turn) => { if (job.turn !== turn) throw new Stopped(); };

async function upload(job) {
  const turn = job.turn = ++seq;   // pause and cancel change job.turn, which ends this run
  const { file } = job;
  const chunk = chunkSize(file.size);
  try {
    if (!job.hashes) {
      set(job, 'prep');
      job.hashes = await hash(job, chunk);
      alive(job, turn);
    }
    set(job, 'up');
    let failures = 0, rounds = 0;
    for (;;) {
      try {
        const info = await handshake(job);
        alive(job, turn);
        if (!info.hash.length) break;
        if (++rounds > 4) throw new Fail('server');
        job.partial = { dir: info.purl, name: info.name };
        const missing = [...new Set(info.hash)];
        job.sent = Math.max(0, file.size - missing.reduce((n, x) => n + Math.min(chunk, file.size - job.hashes.indexOf(x) * chunk), 0));
        for (const x of missing) {
          const at = job.hashes.indexOf(x) * chunk;
          await send(job, info, x, file.slice(at, at + chunk));
          alive(job, turn);
          job.sent = Math.min(file.size, job.sent + Math.min(chunk, file.size - at));
          failures = 0;
          rounds = 0;
          progress(job, job.sent);
        }
      } catch (e) {
        alive(job, turn);
        if (!(e instanceof Fail) || e.why !== 'net') throw e;
        if (++failures > 8) throw e;
        job.waiting = true;
        progress(job, job.sent);
        await sleep(Math.min(15000, 500 * 2 ** failures));
        alive(job, turn);
        job.waiting = false;
      }
    }
    job.partial = null;
    refused = 0;
    set(job, 'done');
    say('آپلود شد: ' + file.name);
    if (here.dir && (!here.dir.length || here.dir.join('/') === job.dir.join('/'))) app.refresh();
  } catch (e) {
    job.worker?.terminate();
    if (e instanceof Stopped || job.turn !== turn) return;
    job.why = e instanceof Fail ? e.why : 'server';
    job.waiting = false;
    set(job, 'fail');
    if (job.why === 'denied') hooks.denied();
    // many refused requests in a row would get this device banned: after three, hold the rest
    if (['partial', 'server'].includes(job.why) && ++refused >= 3) {
      for (const j of jobs) if (j.state === 'queue') { j.state = 'fail'; j.why = 'held'; }
      refused = 0;
    }
    draw();
  }
}

function hash(job, chunk) {
  return new Promise((resolve, reject) => {
    const worker = job.worker = new Worker('/js/hash-worker.js');
    job.abort = () => { worker.terminate(); reject(new Stopped()); };
    worker.onerror = () => reject(new Fail('read'));
    worker.onmessage = ({ data }) => {
      if (data.progress) { job.pct = Math.round(data.progress * 100); paint(job); return; }
      worker.terminate();
      if (data.hashes) resolve(data.hashes); else reject(new Fail('read'));
    };
    worker.postMessage({ file: job.file, chunk });
  });
}

async function handshake(job) {
  const { file } = job;
  try {
    const r = await cp(fileUrl(job.dir, true), {
      method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ name: file.name, size: file.size, lmod: Math.floor(file.lastModified / 1000), life: 0, hash: job.hashes }),
    });
    return await r.json();
  } catch (e) {
    if (e.code === 'forbidden' || e.code === 'banned') throw new Fail('denied');
    if (e.code === 'net' || e.status >= 500 && !e.text) throw new Fail('net');
    if (e.status === 502 || e.status === 503 || e.status === 504) throw new Fail('net');
    throw new Fail(classify(e.status, e.text || ''));
  }
}

function send(job, info, digest, blob) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    job.abort = () => x.abort();
    x.open('POST', encPath(info.purl));
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-Up2k-Hash', digest);
    x.setRequestHeader('X-Up2k-Wark', info.wark);
    x.upload.onprogress = e => progress(job, job.sent + e.loaded);
    x.onload = () => {
      if (x.status === 200) return resolve();
      const why = classify(x.status, x.responseText);
      // busy, already received, being written: ask again through a new handshake
      reject(new Fail(x.status >= 500 && why === 'server' || x.status === 400 && why === 'server' ? 'net' : why));
    };
    x.onerror = () => reject(new Fail('net'));
    x.onabort = () => reject(new Stopped());
    x.send(blob);
  });
}

function progress(job, bytes) {
  job.pct = job.file.size ? Math.min(99, Math.floor(bytes / job.file.size * 100)) : 0;
  paint(job);
}
function set(job, state) {
  job.state = state;
  if (state === 'prep' || state === 'done') job.pct = state === 'done' ? 100 : 0;
  draw();
}

function stop(job) {
  job.turn = 0;
  job.waiting = false;
  job.abort?.();
}

function pause(job) {
  if (job.state === 'paused') job.state = 'queue';
  else { stop(job); job.state = 'paused'; }
  draw();
  run();
}

async function cancel(job) {
  stop(job);
  jobs = jobs.filter(j => j !== job);
  draw();
  say('آپلود لغو شد');
  if (!job.partial || app.me.name === 'bak') return;   // bak may not delete
  // remove what already reached the router
  const base = encPath(job.partial.dir);
  for (const name of [job.partial.name + '.PARTIAL', job.partial.name]) {
    await cp(base + encodeURIComponent(name) + '?delete', { method: 'POST' }).catch(() => {});
  }
  app.refresh();
}

function again(job) {
  job.state = 'queue';
  draw();
  run();
}

export function stopUploads() {
  jobs.forEach(stop);
  jobs = [];
  draw();
}

const busy = j => ['queue', 'prep', 'up'].includes(j.state);
const text = j => j.state === 'done' ? 'انجام شد' : j.state === 'fail' ? WHY[j.why]
  : j.state === 'queue' ? 'در صف' : j.state === 'prep' ? `در حال آماده‌سازی… ${fa(j.pct)}٪`
  : (j.state === 'paused' ? 'متوقف · ' : j.waiting ? 'منتظر اتصال… · ' : '') + `${fa(j.pct)}٪ از ${size(j.file.size)}`;

function paint(job) {
  const li = $(`#tray [data-up="${job.id}"]`);
  if (!li) return;
  $('.muted', li).textContent = text(job);
  $('.bar i', li).style.width = job.pct + '%';
}

function draw() {
  const tray = $('#tray');
  const show = jobs.length > 0 && !!app.me;
  tray.hidden = !show;
  document.body.classList.toggle('has-tray', show);
  if (!show) { tray.replaceChildren(); return; }
  const left = jobs.filter(busy).length;
  const bad = jobs.filter(j => j.state === 'fail').length;
  const paused = jobs.filter(j => j.state === 'paused').length;
  const keep = tray.contains(document.activeElement) ? focusKey() : null;
  const button = (key, ic, label, onclick) => h('button', { class: 'icon', type: 'button', 'data-key': key, 'aria-label': label, title: label, onclick }, icon(ic));
  const items = jobs.map(j => {
    const bar = h('i');
    bar.style.width = j.pct + '%';
    return h('li', { 'data-up': j.id },
      h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, j.file.name)),
        h('span', { class: 'muted' + (j.state === 'fail' ? ' bad' : '') }, text(j)),
        h('div', { class: 'bar' + (j.state === 'fail' ? ' full' : '') }, bar)),
      ['prep', 'up', 'paused'].includes(j.state) ? button('pause' + j.id, j.state === 'paused' ? 'play' : 'pause', (j.state === 'paused' ? 'ادامهٔ آپلود ' : 'توقف آپلود ') + j.file.name, () => pause(j))
        : j.state === 'fail' && !NO_RETRY.includes(j.why) ? button('again' + j.id, 'retry', 'تلاش دوباره ' + j.file.name, () => again(j)) : null,
      j.state !== 'done' ? button('cancel' + j.id, 'x', 'لغو آپلود ' + j.file.name, () => cancel(j)) : null);
  });
  const fold = button('fold', 'chevd', (folded ? 'باز کردن' : 'جمع کردن') + ' فهرست آپلود', () => { folded = !folded; draw(); });
  fold.setAttribute('aria-expanded', String(!folded));
  tray.replaceChildren(
    h('header', null, h('h2', null, left ? `در حال آپلود ${fa(left)} فایل` : paused ? 'آپلود متوقف است' : bad ? `${fa(bad)} فایل آپلود نشد` : 'آپلود تمام شد'),
      fold, left || paused ? null : button('clear', 'x', 'بستن', () => { jobs = []; draw(); $('#main').focus(); })),
    h('ul', { hidden: folded }, items),
    left || paused || bad ? h('p', { class: 'muted note', hidden: folded }, 'اگر صفحه را تازه کنید یا ببندید، برای ادامه باید همان فایل را دوباره انتخاب کنید.') : '');
  if (keep) focusOn(keep);
  document.body.style.setProperty('--tray', tray.offsetHeight + 'px');
}

export function initUploads() {
  $('#picker').addEventListener('change', e => { addFiles([...e.target.files], pickTarget); e.target.value = ''; });
  addEventListener('beforeunload', e => { if (jobs.some(j => busy(j) || j.state === 'paused')) e.preventDefault(); });
  addEventListener('online', () => { for (const j of jobs) if (j.state === 'fail' && j.why === 'net') j.state = 'queue'; draw(); run(); });
  addEventListener('resize', () => { if (jobs.length) draw(); });

  // drag and drop onto a file view
  let depth = 0;
  const hasFiles = e => e.dataTransfer?.types.includes('Files');
  const overlay = on => { $('.dragover').hidden = !on; };
  const canDrop = () => app.me && /^#files|^$/.test(location.hash) && here.dir && !$('#dlg').open && !$('#view').open;
  addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); depth++; if (canDrop()) overlay(true); } });
  addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) { depth = 0; overlay(false); } });
  addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay(false);
    if (!canDrop()) return;
    const isFolder = [...e.dataTransfer.items].map(i => !!i.webkitGetAsEntry?.()?.isDirectory);
    const files = [...e.dataTransfer.files].filter((f, i) => !isFolder[i]);
    if (isFolder.some(Boolean)) toast('آپلود پوشه پشتیبانی نمی‌شود؛ فایل‌ها را انتخاب کنید.');
    addFiles(files, here.dir);
  });
}
