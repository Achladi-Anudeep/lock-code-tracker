// Lock Codes: track brute-force attempts on a 4-digit lock (0000-9999).
// All data stays on this device in IndexedDB.

const TOTAL = 10000;
const pad = (n) => String(n).padStart(4, '0');
const $ = (id) => document.getElementById(id);

/* ---------------- Storage (IndexedDB) ---------------- */
const DB_NAME = 'lock-codes';
let dbp;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('attempts', { keyPath: 'code' }); // { code: number, at: ms }
        d.createObjectStore('meta');                           // key 'state' -> { current, found, foundAt }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}
async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    Promise.resolve(fn(t)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

const store = {
  async load() {
    return tx(['attempts', 'meta'], 'readonly', async (t) => {
      const [attempts, meta] = await Promise.all([
        reqP(t.objectStore('attempts').getAll()),
        reqP(t.objectStore('meta').get('state')),
      ]);
      return { attempts, meta };
    });
  },
  put: (code, at) => tx(['attempts'], 'readwrite', (t) => { t.objectStore('attempts').put({ code, at }); }),
  del: (code) => tx(['attempts'], 'readwrite', (t) => { t.objectStore('attempts').delete(code); }),
  putMany: (list) => tx(['attempts'], 'readwrite', (t) => { const s = t.objectStore('attempts'); list.forEach((a) => s.put(a)); }),
  saveMeta: (m) => tx(['meta'], 'readwrite', (t) => { t.objectStore('meta').put(m, 'state'); }),
  clear: () => tx(['attempts', 'meta'], 'readwrite', (t) => { t.objectStore('attempts').clear(); t.objectStore('meta').clear(); }),
};

/* ---------------- State ---------------- */
const tried = new Map(); // code -> timestamp
const FRESH = () => ({ current: 0, found: null, foundAt: null, lastBackupAt: null, lastBackupCount: 0 });
let state = FRESH();
const saveMeta = () => store.saveMeta({ ...state }).catch(storageError);

function storageError(e) {
  console.error(e);
  toast('Could not save. Storage may be full or blocked.');
}

/* ---------------- Tracker ---------------- */
const codeEl = $('code');
const digitEls = [...codeEl.querySelectorAll('.digit > span')];
let shown = null;

function renderCode(dir = 0) {
  const s = pad(state.current);
  digitEls.forEach((el, i) => {
    if (shown === null || el.textContent !== s[i]) {
      el.textContent = s[i];
      if (dir) {
        el.classList.remove('roll-up', 'roll-down');
        void el.offsetWidth;
        el.classList.add(dir > 0 ? 'roll-up' : 'roll-down');
      }
    }
  });
  shown = s;

  const at = tried.get(state.current);
  const isTried = at !== undefined;
  codeEl.classList.toggle('is-tried', isTried);
  const status = $('status');
  status.classList.toggle('tried', isTried);
  status.innerHTML = isTried
    ? `<svg class="ic"><use href="#i-check"/></svg>Tried ${fmtTime(at)}`
    : 'Not tried yet';
  $('unmarkBtn').hidden = !isTried;
  $('prevBtn').disabled = state.current === 0;
}

function renderProgress() {
  const n = tried.size;
  const pct = n === 0 ? '0%' : n === TOTAL ? '100%' : `${Math.max(0.1, Math.floor((n / TOTAL) * 1000) / 10)}%`;
  $('triedCount').textContent = n.toLocaleString();
  $('pct').textContent = pct;
  $('bar').style.width = `${(n / TOTAL) * 100}%`;
  $('sTried').textContent = n.toLocaleString();
  $('sLeft').textContent = (TOTAL - n).toLocaleString();
  $('sPct').textContent = pct;
}

function renderSolved() {
  const solved = state.found !== null;
  $('runPanel').hidden = solved;
  $('solvedPanel').hidden = !solved;
  if (solved) {
    $('solvedCode').innerHTML = pad(state.found).split('').map((d) => `<span class="digit"><span>${d}</span></span>`).join('');
    const n = tried.size;
    $('solvedMeta').textContent = `Found ${fmtTime(state.foundAt, true)} after ${n.toLocaleString()} ${n === 1 ? 'attempt' : 'attempts'}.`;
  }
}

function jiggleLock() {
  const el = $('lockIcon');
  el.classList.remove('jiggle');
  void el.getBoundingClientRect();
  el.classList.add('jiggle');
}

function nextUntried(from) {
  for (let i = 1; i <= TOTAL; i++) {
    const n = (from + i) % TOTAL;
    if (!tried.has(n)) return n;
  }
  return null;
}

async function markTried(code) {
  if (tried.has(code)) return false;
  const at = Date.now();
  tried.set(code, at);
  store.put(code, at).catch(storageError);
  return true;
}

async function onNext() {
  if (state.found !== null) return;
  const was = state.current;
  const added = await markTried(was);
  jiggleLock();
  const n = nextUntried(was);
  if (n === null) {
    renderAll();
    toast('All 10,000 codes are marked tried.');
    return;
  }
  state.current = n;
  saveMeta();
  renderCode(1);
  renderProgress();
  historyDirty = true;
  if (added && maybeNudgeBackup()) return;
  if (added) {
    toast(`${pad(was)} marked tried`, 'Undo', async () => {
      tried.delete(was);
      await store.del(was).catch(storageError);
      state.current = was;
      saveMeta();
      renderCode(-1);
      renderProgress();
      historyDirty = true;
    });
  }
}

function onPrev() {
  if (state.current === 0) return;
  state.current -= 1;
  saveMeta();
  renderCode(-1);
}

// Remove one attempt; the toast offers Undo, which restores it with its original date and time.
async function unmarkCode(c) {
  const at = tried.get(c);
  if (at === undefined) return;
  tried.delete(c);
  await store.del(c).catch(storageError);
  refreshAfterChange();
  toast(`${pad(c)} marked untried`, 'Undo', async () => {
    tried.set(c, at);
    await store.put(c, at).catch(storageError);
    refreshAfterChange();
  });
}
function refreshAfterChange() {
  renderCode();
  renderProgress();
  historyDirty = true;
  if ($('view-history').classList.contains('active')) renderHistory();
}
const onUnmark = () => unmarkCode(state.current);

function readCodeInput(input) {
  const v = input.value.trim();
  if (!/^\d{4}$/.test(v)) {
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');
    toast('Enter exactly 4 digits');
    return null;
  }
  return Number(v);
}

function goTo(code) {
  const dir = code === state.current ? 0 : code > state.current ? 1 : -1;
  state.current = code;
  saveMeta();
  renderCode(dir);
}

async function onLog() {
  const input = $('jumpInput');
  const c = readCodeInput(input);
  if (c === null) return;
  const added = await markTried(c);
  input.value = '';
  renderCode();
  renderProgress();
  historyDirty = true;
  toast(added ? `${pad(c)} logged as tried` : `${pad(c)} was already tried`);
}

async function onWorked() {
  const c = state.current;
  await markTried(c);
  state.found = c;
  state.foundAt = Date.now();
  saveMeta();
  renderProgress();
  renderSolved();
  historyDirty = true;
  celebrate();
}

function onKeepGoing() {
  state.found = null;
  state.foundAt = null;
  saveMeta();
  renderSolved();
  renderCode();
}

/* ---------------- History ---------------- */
let historyDirty = true;
let selectedBlock = null;
const PAGE_SIZE = 20;
let page = 0; // 0 = newest

function renderHistory() {
  // Map: 100 blocks of 100 codes
  const counts = new Array(100).fill(0);
  for (const c of tried.keys()) counts[Math.floor(c / 100)]++;
  const map = $('map');
  if (!map.children.length) {
    const frag = document.createDocumentFragment();
    for (let b = 0; b < 100; b++) {
      const cell = document.createElement('button');
      cell.className = 'cell';
      cell.dataset.b = b;
      frag.appendChild(cell);
    }
    map.appendChild(frag);
  }
  [...map.children].forEach((cell, b) => {
    const k = counts[b];
    cell.style.setProperty('--fill', k ? (0.18 + 0.62 * (k / 100)).toFixed(3) : 0);
    cell.classList.toggle('full', k === 100);
    cell.classList.toggle('sel', b === selectedBlock);
    cell.setAttribute('aria-label', `${pad(b * 100)} to ${pad(b * 100 + 99)}: ${k} tried`);
  });
  if (selectedBlock !== null) renderDetail();

  // Tried codes list (newest first), filtered by the search box
  const q = $('searchInput').value;
  let list = [...tried.entries()].sort((a, b) => b[1] - a[1]);
  if (q) list = list.filter(([c]) => pad(c).includes(q));
  const ol = $('recent');
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (page > pages - 1) page = pages - 1;
  const from = page * PAGE_SIZE;
  ol.innerHTML = list.slice(from, from + PAGE_SIZE).map(([c, at]) =>
    `<li><span class="tick"><svg class="ic"><use href="#i-check"/></svg></span><span class="rc">${highlight(pad(c), q)}</span>` +
    `<span class="rt"><span>${fmtDate(at)}</span><span>${fmtClock(at)}</span></span>` +
    `<button class="undo" data-c="${c}" aria-label="Mark ${pad(c)} untried"><svg class="ic"><use href="#i-reset"/></svg></button></li>`
  ).join('');
  const empty = $('emptyRecent');
  empty.hidden = list.length > 0 || q.length === 4;
  empty.textContent = q ? `No tried codes contain ${q}.` : 'No codes tried yet.';
  $('pager').hidden = pages <= 1;
  $('pgLabel').textContent = `${(from + 1).toLocaleString()}–${Math.min(from + PAGE_SIZE, list.length).toLocaleString()} of ${list.length.toLocaleString()} · Page ${page + 1} of ${pages}`;
  $('pgPrev').disabled = page === 0;
  $('pgNext').disabled = page >= pages - 1;
  $('recentCount').textContent = q
    ? `${list.length.toLocaleString()} ${list.length === 1 ? 'match' : 'matches'}`
    : list.length ? `${list.length.toLocaleString()} total` : '';
  $('searchClear').hidden = !q;
  updateCheck();
  renderBackupInfo();
  historyDirty = false;
}

function renderDetail() {
  const b = selectedBlock;
  $('detail').hidden = false;
  $('detailTitle').textContent = `${pad(b * 100)} – ${pad(b * 100 + 99)}`;
  let html = '';
  for (let i = 0; i < 100; i++) {
    const c = b * 100 + i;
    const cls = ['dcode', tried.has(c) ? 't' : '', c === state.current ? 'cur' : ''].join(' ');
    html += `<button class="${cls}" data-c="${c}">${pad(c).slice(2)}</button>`;
  }
  $('detailGrid').innerHTML = html;
}

const highlight = (code, q) => {
  if (!q) return code;
  const i = code.indexOf(q);
  return `${code.slice(0, i)}<mark>${code.slice(i, i + q.length)}</mark>${code.slice(i + q.length)}`;
};

// A full 4-digit search gets a clear answer: tried (with date and time) or not tried, with actions.
function updateCheck() {
  const v = $('searchInput').value;
  const out = $('checkResult');
  if (v.length !== 4) { out.hidden = true; return; }
  const c = Number(v);
  const at = tried.get(c);
  out.hidden = false;
  out.className = 'check-result ' + (at ? 'yes' : 'no');
  out.innerHTML = at
    ? `<div class="cr-text"><svg class="ic"><use href="#i-check"/></svg><span><b>${v} was tried</b><br>${fmtDate(at)} at ${fmtClock(at)}</span></div>`
    : `<div class="cr-text"><svg class="ic"><use href="#i-lock"/></svg><span><b>${v} has not been tried</b></span></div>` +
      `<div class="cr-actions"><button class="btn small ghost" data-act="go" data-c="${c}">Open in tracker</button><button class="btn small primary" data-act="log" data-c="${c}">Log as tried</button></div>`;
}

/* ---------------- Backup ---------------- */
async function onExport() {
  const data = {
    app: 'lock-code-tracker',
    version: 1,
    exportedAt: new Date().toISOString(),
    state,
    attempts: [...tried.entries()].sort((a, b) => a[0] - b[0]).map(([code, at]) => ({ code: pad(code), at })),
  };
  const name = `lock-codes-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Lock Codes backup' });
      markBackedUp();
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  markBackedUp();
  toast('Backup saved');
}

function markBackedUp() {
  state.lastBackupAt = Date.now();
  state.lastBackupCount = tried.size;
  saveMeta();
  renderBackupInfo();
}

function renderBackupInfo() {
  const since = Math.max(0, tried.size - (state.lastBackupCount || 0));
  $('backupInfo').textContent = state.lastBackupAt
    ? `Last backup ${fmtTime(state.lastBackupAt, true)}${since ? `, ${since.toLocaleString()} new ${since === 1 ? 'code' : 'codes'} since` : ''}.`
    : tried.size ? 'No backup yet.' : '';
}

// Gentle reminder every 500 new codes without a backup (once per milestone).
let lastNudge = 0;
function maybeNudgeBackup() {
  const since = tried.size - (state.lastBackupCount || 0);
  const milestone = Math.floor(since / 500);
  if (milestone >= 1 && milestone > lastNudge) {
    lastNudge = milestone;
    toast(`${(milestone * 500).toLocaleString()} codes since last backup`, 'Back up', onExport);
    return true;
  }
  return false;
}

async function onImportFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!data || !Array.isArray(data.attempts)) throw new Error('bad file');
    const add = [];
    for (const a of data.attempts) {
      const code = Number(a.code);
      const at = Number(a.at) || Date.now();
      if (!Number.isInteger(code) || code < 0 || code >= TOTAL) continue;
      const have = tried.get(code);
      if (have === undefined || at < have) { tried.set(code, at); add.push({ code, at }); }
    }
    await store.putMany(add);
    state.lastBackupCount = (state.lastBackupCount || 0) + add.length; // imported codes already live in a file
    const s = data.state || {};
    if (state.found === null && Number.isInteger(s.found)) { state.found = s.found; state.foundAt = s.foundAt || Date.now(); }
    if (tried.size && tried.has(state.current)) {
      const n = nextUntried(state.current - 1 < 0 ? TOTAL - 1 : state.current - 1);
      if (n !== null) state.current = n;
    }
    await store.saveMeta({ ...state });
    renderAll();
    toast(add.length ? `Imported ${add.length.toLocaleString()} codes` : 'Nothing new in that file');
  } catch (err) {
    console.error(err);
    toast('That file is not a Lock Codes backup');
  }
}

async function onReset() {
  const n = tried.size;
  const ok = await confirmSheet(
    'Reset all progress?',
    `This deletes ${n.toLocaleString()} tried ${n === 1 ? 'code' : 'codes'}${state.found !== null ? ' and the found code' : ''} from this phone and starts again at 0000. It can't be undone, so export a backup first if you might need it.`,
    'Reset'
  );
  if (!ok) return;
  await store.clear().catch(storageError);
  tried.clear();
  state = FRESH();
  selectedBlock = null;
  $('detail').hidden = true;
  shown = null;
  renderAll();
  showView('tracker');
  toast('Progress reset');
}

/* ---------------- UI helpers ---------------- */
const fmtDate = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
const fmtClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
function fmtTime(ms, long = false) {
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return long ? `today at ${time}` : `today, ${time}`;
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return long ? `on ${date} at ${time}` : `${date}, ${time}`;
}

let toastTimer;
function toast(text, actionLabel, action) {
  const el = $('toast');
  $('toastText').textContent = text;
  const btn = $('toastAction');
  btn.hidden = !actionLabel;
  btn.textContent = actionLabel || '';
  btn.onclick = action ? () => { hideToast(); action(); } : null;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, actionLabel ? 4000 : 2200);
}
function hideToast() { $('toast').classList.remove('show'); }

function confirmSheet(title, text, okLabel) {
  return new Promise((resolve) => {
    hideToast();
    $('sheetTitle').textContent = title;
    $('sheetText').textContent = text;
    $('sheetOk').textContent = okLabel;
    const sheet = $('sheet');
    sheet.hidden = false;
    const done = (v) => { sheet.hidden = true; sheet.onclick = null; resolve(v); };
    $('sheetOk').onclick = () => done(true);
    $('sheetCancel').onclick = () => done(false);
    sheet.onclick = (e) => { if (e.target === sheet) done(false); };
  });
}

function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  $('title').textContent = name === 'tracker' ? 'Tracker' : 'History';
  document.body.classList.toggle('on-history', name === 'history');
  if (name === 'history') { page = 0; renderHistory(); }
  if (name === 'history' && selectedBlock !== null) renderDetail();
  window.scrollTo({ top: 0 });
}

function renderAll() {
  renderCode();
  renderProgress();
  renderSolved();
  historyDirty = true;
  if ($('view-history').classList.contains('active')) renderHistory();
}

/* ---------------- Celebration ---------------- */
function celebrate() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = $('confetti');
  const ctx = cv.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  ctx.scale(dpr, dpr);
  const colors = ['#0F766E', '#14B8A6', '#99D5CC', '#18181B', '#E8E6E0'];
  const parts = Array.from({ length: 110 }, () => ({
    x: W / 2 + (Math.random() - 0.5) * 60,
    y: H * 0.32,
    vx: (Math.random() - 0.5) * 11,
    vy: -Math.random() * 11 - 4,
    w: 5 + Math.random() * 5,
    h: 8 + Math.random() * 6,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const start = performance.now();
  (function frame(t) {
    const el = t - start;
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = Math.max(0, 1 - Math.max(0, el - 1400) / 600);
    for (const p of parts) {
      p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 1);
      ctx.restore();
    }
    if (el < 2000) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, W, H);
  })(start);
}

/* ---------------- Wire up ---------------- */
function bind() {
  $('nextBtn').addEventListener('click', onNext);
  $('prevBtn').addEventListener('click', onPrev);
  $('unmarkBtn').addEventListener('click', onUnmark);
  $('workedBtn').addEventListener('click', onWorked);
  $('keepGoingBtn').addEventListener('click', onKeepGoing);
  $('startOverBtn').addEventListener('click', onReset);
  $('logBtn').addEventListener('click', onLog);
  $('jumpForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('jumpInput');
    const c = readCodeInput(input);
    if (c === null) return;
    input.value = '';
    input.blur();
    goTo(c);
  });
  for (const id of ['jumpInput', 'searchInput']) {
    $(id).addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
  }
  $('searchInput').addEventListener('input', () => { page = 0; renderHistory(); });
  $('searchClear').addEventListener('click', () => { $('searchInput').value = ''; page = 0; renderHistory(); $('searchInput').focus(); });
  $('checkResult').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const c = Number(b.dataset.c);
    if (b.dataset.act === 'go') { goTo(c); showView('tracker'); return; }
    if (await markTried(c)) {
      refreshAfterChange();
      toast(`${pad(c)} logged as tried`, 'Undo', () => unmarkCode(c));
    }
  });

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

  $('map').addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    const b = Number(cell.dataset.b);
    selectedBlock = selectedBlock === b ? null : b;
    [...$('map').children].forEach((c, i) => c.classList.toggle('sel', i === selectedBlock));
    if (selectedBlock === null) $('detail').hidden = true;
    else renderDetail();
  });
  $('detailClose').addEventListener('click', () => {
    selectedBlock = null;
    $('detail').hidden = true;
    [...$('map').children].forEach((c) => c.classList.remove('sel'));
  });
  $('detailGrid').addEventListener('click', (e) => {
    const b = e.target.closest('.dcode');
    if (!b) return;
    goTo(Number(b.dataset.c));
    showView('tracker');
  });
  $('recent').addEventListener('click', (e) => {
    const b = e.target.closest('.undo');
    if (b) unmarkCode(Number(b.dataset.c));
  });
  const turn = (d) => {
    page += d;
    renderHistory();
    $('recent').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  $('pgPrev').addEventListener('click', () => turn(-1));
  $('pgNext').addEventListener('click', () => turn(1));

  $('exportBtn').addEventListener('click', onExport);
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', onImportFile);
  $('resetBtn').addEventListener('click', onReset);
  $('topResetBtn').addEventListener('click', onReset);

  // Keyboard shortcuts for desktop use
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || !$('sheet').hidden) return;
    if (!$('view-tracker').classList.contains('active') || state.found !== null) return;
    if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); onNext(); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); onPrev(); }
  });
}

async function init() {
  bind();
  try {
    const { attempts, meta } = await store.load();
    for (const a of attempts) tried.set(a.code, a.at);
    if (meta) state = { ...FRESH(), ...meta };
  } catch (e) {
    storageError(e);
  }
  renderAll();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  registerSW();
}

// Keep the installed app up to date: check for a new version on launch and whenever
// the app comes back to the foreground, and reload once when a new version takes over.
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch(() => {});
}

init();
