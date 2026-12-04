/**
 * Red Line departure board, client side.
 *
 * Data source: data/departures.json only, built from the official MOT GTFS (see scripts/build-data.ts).
 * The page doesn't invent, estimate, or fill in any time. It only compares the times in the
 * file to the clock: which train left, which is next, and how many minutes are left.
 *
 * If the file can't be loaded, the page shows the last copy it saved on this device (marked
 * clearly as saved), or an error state. It never shows an invented schedule.
 */
'use strict';

const TZ = 'Asia/Jerusalem';
const DATA_URL = 'data/departures.json';
const CACHE_KEY = 'lrt:departures:v1';
const WINDOW_PAST_MS = 4 * 3600e3;      // how far back from the reference time to show
const WINDOW_FUTURE_MS = 14 * 3600e3;   // how far ahead to show
const USER_SCROLL_GRACE_MS = 20_000;    // after a manual scroll, don't jump back for 20 seconds
const REFETCH_MS = 5 * 60_000;          // re-fetch the file every 5 minutes
const STALE_MS = 36 * 3600e3;           // a file older than this gets a warning
const WEEKDAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

// ---------- Time formatting (always Israel time, whatever the device's time zone) ----------
const fmtHM = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtHMS = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const fmtParts = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const WD_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function parts(ms) {
  const o = {};
  for (const p of fmtParts.formatToParts(ms)) o[p.type] = p.value;
  return {
    y: +o.year, mo: +o.month, d: +o.day, wd: WD_INDEX[o.weekday],
    h: +o.hour, mi: +o.minute, s: +o.second, dateKey: `${o.year}${o.month}${o.day}`,
  };
}
const hm = (ms) => fmtHM.format(ms);
const dm = (p) => `${String(p.d).padStart(2, '0')}/${String(p.mo).padStart(2, '0')}`;

function fmtDuration(min) {
  if (min < 100) return `${min} דק׳`;
  const h = Math.floor(min / 60);
  return `${h}:${String(min % 60).padStart(2, '0')} ש׳`;
}

// ---------- State ----------
const state = {
  data: null,
  dataStamp: '',
  source: 'none',          // 'network' | 'cache' | 'none'
  fetchedAt: 0,
  error: null,
  loading: false,
  checkMinutes: null,      // check time (minutes since midnight) or null = now
};

const $ = (s, el = document) => el.querySelector(s);
const cols = {};
for (const section of document.querySelectorAll('.col')) {
  const id = section.dataset.corridor;
  const list = $('.list', section);
  cols[id] = { section, list, key: '', userScrollAt: 0, expectedScroll: null };
  list.addEventListener('scroll', () => {
    const c = cols[id];
    if (c.expectedScroll != null && Math.abs(list.scrollTop - c.expectedScroll) < 2) return;
    c.expectedScroll = null;
    c.userScrollAt = Date.now();
  }, { passive: true });
}

// ---------- Check-time pickers: hours 00–23 and minutes 00–59 (always 24-hour) ----------
const checkH = $('#check-h');
const checkM = $('#check-m');
const pad2 = (n) => String(n).padStart(2, '0');
for (let h = 0; h < 24; h++) checkH.add(new Option(pad2(h), pad2(h)));
for (let m = 0; m < 60; m++) checkM.add(new Option(pad2(m), pad2(m)));
/** Shows a time ("HH:MM") in the two lists. */
function setPicker(hhmm) {
  const [h, m] = hhmm.split(':');
  if (checkH.value !== h) checkH.value = h;
  if (checkM.value !== m) checkM.value = m;
}

// ---------- Reference time: now, or the check time chosen today ----------
function refTime() {
  const now = Date.now();
  if (state.checkMinutes == null) return now;
  const p = parts(now);
  const nowMin = p.h * 60 + p.mi;
  return now - p.s * 1000 - (now % 1000) + (state.checkMinutes - nowMin) * 60_000;
}

// ---------- Loading data ----------
/** Strict shape check: every departure must be a number (time) plus a string (destination). Anything else is rejected and not displayed. */
function validData(d) {
  return !!d && d.version === 1 && typeof d.generatedAt === 'string' && Array.isArray(d.corridors) &&
    d.corridors.every((c) => c && typeof c.id === 'string' && typeof c.title === 'string' && typeof c.line === 'string' &&
      Array.isArray(c.departures) &&
      c.departures.every((x) => x && Number.isFinite(x.t) && typeof x.d === 'string'));
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return validData(d) ? d : null;
  } catch { return null; }
}

function writeCache(d) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch { /* storage unavailable: not critical */ }
}

async function load() {
  if (state.loading) return;
  state.loading = true;
  $('#refresh').classList.add('loading');
  renderStatus();
  try {
    const res = await fetch(`${DATA_URL}?ts=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`השרת החזיר HTTP ${res.status}`);
    const d = await res.json();
    if (!validData(d)) throw new Error('מבנה קובץ הנתונים לא תקין');
    setData(d, 'network');
    state.error = null;
    writeCache(d);
  } catch (e) {
    state.error = e instanceof Error ? e.message : String(e);
    console.error('[data] load failed:', e);
    if (!state.data) {
      const cached = readCache();
      if (cached) setData(cached, 'cache');
    }
  } finally {
    state.loading = false;
    state.fetchedAt = Date.now();
    $('#refresh').classList.remove('loading');
    renderAll(true);
  }
}

function setData(d, source) {
  state.data = d;
  state.source = source;
  state.dataStamp = d.generatedAt;
  for (const c of Object.values(cols)) c.key = '';
}

// ---------- Status line ----------
function renderStatus() {
  const box = $('#status');
  const text = $('#status-text');
  box.classList.remove('warn', 'err');
  const d = state.data;
  if (!d) {
    if (state.loading) text.textContent = 'טוען לוח זמנים…';
    else { box.classList.add('err'); text.textContent = `אין נתונים זמינים כרגע${state.error ? ` (${state.error})` : ''}`; }
    return;
  }
  const gen = new Date(d.generatedAt).getTime();
  const genLabel = `${dm(parts(gen))} ${hm(gen)}`;
  if (state.source === 'cache') {
    box.classList.add('warn');
    text.textContent = `אין חיבור לשרת – מוצג לוח שמור מ-${genLabel}`;
  } else if (Date.now() - gen > STALE_MS) {
    box.classList.add('warn');
    text.textContent = `הלוח לא עודכן מאז ${genLabel}`;
  } else {
    text.textContent = `עודכן ${genLabel}`;
  }
}

// ---------- Rendering a column ----------
function rowClass(tMs, ref) {
  if (tMs + 60_000 <= ref) return 'past';
  return 'future';
}

function relLabel(kind, tMs, ref) {
  if (kind === 'past') {
    const m = Math.floor((ref - tMs) / 60_000);
    if (m < 1) return 'יצאה עכשיו';
    return m < 100 ? `יצאה לפני ${m}׳` : `יצאה לפני ${fmtDuration(m)}`;
  }
  const diff = tMs - ref;
  if (diff <= 60_000) return kind === 'next' ? 'יוצאת עכשיו!' : 'עכשיו';
  const m = Math.ceil(diff / 60_000);
  return kind === 'next' ? `הבאה • בעוד ${fmtDuration(m)}` : `בעוד ${fmtDuration(m)}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function emptyBox(title, body, isErr) {
  return `<div class="empty${isErr ? ' err' : ''}"><strong>${escapeHtml(title)}</strong>${escapeHtml(body)}</div>`;
}

function renderColumn(id, ref, forceScroll) {
  const col = cols[id];
  const d = state.data;
  const cor = d?.corridors.find((c) => c.id === id);

  if (cor) {
    $('.col-head h2', col.section).textContent = cor.title;
    $('.badge-line', col.section).textContent = `קו ${cor.line}`;
  }

  if (!d || !cor) {
    const key = `none|${state.loading}|${state.error}`;
    if (key === col.key) return;
    col.key = key;
    col.list.innerHTML = state.loading
      ? emptyBox('טוען…', 'מושך את לוח הזמנים הרשמי', false)
      : emptyBox('אין נתונים זמינים כרגע', state.error ? `הטעינה נכשלה: ${state.error}` : 'לא נמצאו נתונים עבור הציר הזה', true);
    return;
  }

  // The window always includes the two most recent departed trains, even if they left more than 4 hours ago (for example, at night)
  const pastAll = cor.departures.filter((x) => rowClass(x.t * 1000, ref) === 'past');
  const secondLastPast = pastAll.length >= 2 ? pastAll[pastAll.length - 2].t * 1000 : -Infinity;
  const fromMs = Math.min(ref - WINDOW_PAST_MS, secondLastPast);
  const deps = cor.departures.filter((x) => x.t * 1000 >= fromMs && x.t * 1000 <= ref + WINDOW_FUTURE_MS);
  const nextIdx = deps.findIndex((x) => rowClass(x.t * 1000, ref) !== 'past');
  const key = `${state.dataStamp}|${deps.length ? deps[0].t : 0}|${deps.length}|${nextIdx}|${state.checkMinutes}`;

  if (key === col.key && !forceScroll) {
    updateLabels(col, ref);
    return;
  }
  const prevKey = col.key;
  const nextChanged = prevKey.split('|')[3] !== String(nextIdx);
  col.key = key;
  const savedScroll = col.list.scrollTop;

  if (!deps.length) {
    const refKey = parts(ref).dateKey;
    const covered = Array.isArray(d.dates) && d.dates.includes(refKey);
    col.list.innerHTML = covered
      ? emptyBox('אין יציאות מתוכננות בשעות האלה', 'לפי הלוח הרשמי של משרד התחבורה אין נסיעות סביב השעה הזו (למשל בשבת).', false)
      : emptyBox('הלוח לא כולל את התאריך הזה', 'קובץ הנתונים לא מכסה את היום. נסו לרענן.', true);
    return;
  }

  const refDay = parts(ref).dateKey;
  let lastDay = null;
  let html = '';
  deps.forEach((x, i) => {
    const tMs = x.t * 1000;
    const p = parts(tMs);
    if (p.dateKey !== lastDay) {
      if (lastDay !== null || p.dateKey !== refDay) {
        const label = p.dateKey === refDay ? 'היום' : `יום ${WEEKDAYS[p.wd]} ${dm(p)}`;
        html += `<div class="day-divider">${label}</div>`;
      }
      lastDay = p.dateKey;
    }
    const kind = i === nextIdx ? 'next' : rowClass(tMs, ref);
    html += `<div class="row ${kind}" data-t="${Number(x.t)}">
      <span class="time">${hm(tMs)}</span>
      <span class="chip">${escapeHtml(cor.line)}</span>
      <span class="info"><span class="rel">${relLabel(kind, tMs, ref)}</span><span class="dest">${escapeHtml(x.d)}</span></span>
    </div>`;
  });
  if (nextIdx === -1) html += `<div class="end-note">אין יציאות נוספות בחלון הזמן המוצג</div>`;
  col.list.innerHTML = html;

  const userBusy = Date.now() - col.userScrollAt < USER_SCROLL_GRACE_MS;
  if (forceScroll || (nextChanged && !userBusy) || !prevKey) scrollToNext(col);
  else setScroll(col, savedScroll);
}

function updateLabels(col, ref) {
  for (const row of col.list.querySelectorAll('.row')) {
    const kind = row.classList.contains('next') ? 'next' : row.classList.contains('past') ? 'past' : 'future';
    const label = relLabel(kind, Number(row.dataset.t) * 1000, ref);
    const rel = $('.rel', row);
    if (rel.textContent !== label) rel.textContent = label;
  }
}

/** Sets the scroll position within the allowed range so the list never scrolls into blank space. */
function setScroll(col, top) {
  const max = Math.max(0, col.list.scrollHeight - col.list.clientHeight);
  const target = Math.min(max, Math.max(0, Math.round(top)));
  col.expectedScroll = target;
  col.list.scrollTop = target;
}

/**
 * Puts the two departed trains at the top of the visible area, with the next train right below them.
 * Measured on the actual DOM after rendering (two frames), so heights and day dividers are taken into account.
 */
function scrollToNext(col) {
  const apply = () => {
    const rows = [...col.list.querySelectorAll('.row')];
    if (!rows.length) return setScroll(col, 0);
    const nextIdx = rows.findIndex((r) => r.classList.contains('next'));
    const anchor = nextIdx === -1 ? rows[rows.length - 1] : rows[Math.max(0, nextIdx - 2)];
    const listTop = col.list.getBoundingClientRect().top;
    let top = col.list.scrollTop + anchor.getBoundingClientRect().top - listTop;
    // If there's a day divider above the anchor, it sticks to the top of the list. Leave room for it so it doesn't cover the row.
    const dividers = [...col.list.querySelectorAll('.day-divider')].filter((el) => el.offsetTop <= anchor.offsetTop);
    if (dividers.length) top -= dividers[dividers.length - 1].offsetHeight;
    // A phone ignores scrollTop while the list is still coasting after a swipe. Turning scrolling off for a moment stops the coasting.
    col.list.style.overflowY = 'hidden';
    setScroll(col, top);
    col.list.style.overflowY = '';
  };
  // Right away (reading getBoundingClientRect forces layout, so the new rows are measured), then again after the
  // next frame and after a short delay, in case fonts or the layout changed, or a phone was still coasting.
  apply();
  requestAnimationFrame(() => requestAnimationFrame(apply));
  setTimeout(apply, 300);
}

function renderAll(forceScroll) {
  renderStatus();
  const ref = refTime();
  for (const id of Object.keys(cols)) renderColumn(id, ref, forceScroll);
}

// ---------- Clock ----------
function tickClock() {
  const ref = refTime();
  const p = parts(ref);
  $('#clock').textContent = fmtHMS.format(ref);
  $('#weekday').textContent = `יום ${WEEKDAYS[p.wd]}`;
  // The time field always shows the time the board is set to: the current time in "now" mode.
  // It isn't touched while the user is editing it, so typing isn't overwritten.
  if (document.activeElement !== checkH && document.activeElement !== checkM) setPicker(fmtHM.format(ref));
}

// ---------- Details / diagnostics ----------
function openDetails() {
  const d = state.data;
  const rows = [];
  const add = (k, v, ltr) => rows.push(`<dt>${escapeHtml(k)}</dt><dd${ltr ? ' class="ltr"' : ''}>${escapeHtml(v)}</dd>`);
  add('מצב טעינה', state.loading ? 'טוען…' : state.source === 'network' ? 'נטען מהשרת' : state.source === 'cache' ? 'עותק שמור במכשיר' : 'אין נתונים');
  if (state.error) add('שגיאה אחרונה', state.error);
  if (state.fetchedAt) add('ניסיון טעינה אחרון', `${hm(state.fetchedAt)}`);
  let html = '';
  if (d) {
    add('הקובץ נבנה', new Date(d.generatedAt).toLocaleString('he-IL', { timeZone: TZ }));
    add('קובץ GTFS (Last-Modified)', d.source.lastModified, true);
    add('כיסוי לוח הזמנים', `${d.source.coverage.from} – ${d.source.coverage.to}`, true);
    html += `<dl>${rows.join('')}</dl>`;
    // A link only to an https address, so a damaged data file can't inject a javascript: link
    const srcUrl = /^https:\/\//.test(d.source.url) ? d.source.url : null;
    const srcName = escapeHtml(d.source.name);
    html += `<p>מקור: ${srcUrl ? `<a href="${escapeHtml(srcUrl)}" target="_blank" rel="noopener noreferrer">${srcName}</a>` : srcName}. השעות הן לוח הזמנים המתוכנן הרשמי, לא זמן אמת.</p>`;
    const today = parts(Date.now()).dateKey;
    for (const c of d.corridors) {
      const todayCount = c.departures.filter((x) => parts(x.t * 1000).dateKey === today).length;
      html += `<h3>${escapeHtml(c.title)}</h3><dl>
        <dt>קו</dt><dd>${escapeHtml(c.line)}</dd>
        <dt>תחנה</dt><dd>${escapeHtml(c.stop.name)} (קוד ${escapeHtml(c.stop.codes.join(', '))})</dd>
        <dt>יציאות היום</dt><dd>${todayCount}</dd>
        <dt>יציאות בקובץ</dt><dd>${c.departures.length}</dd>
        <dt>יעדים</dt><dd>${escapeHtml([...new Set(c.departures.map((x) => x.d))].join(', '))}</dd>
      </dl>`;
    }
  } else {
    html = `<dl>${rows.join('')}</dl>`;
  }
  $('#details-body').innerHTML = html;
  $('#details').showModal();
}

// ---------- Events ----------
$('#refresh').addEventListener('click', () => load());
$('#status-text').addEventListener('click', openDetails);
$('#details-close').addEventListener('click', () => $('#details').close());
$('#details').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// Choosing an hour or a minute sets the check time right away. It stays until "עכשיו" or until the app is closed.
const onPick = () => {
  state.checkMinutes = Number(checkH.value) * 60 + Number(checkM.value);
  tickClock();
  renderAll(true);
};
checkH.addEventListener('change', onPick);
checkM.addEventListener('change', onPick);
$('#now-btn').addEventListener('click', () => {
  state.checkMinutes = null;
  // A list that still has focus isn't updated by the clock, so take the focus off it first
  if (document.activeElement === checkH || document.activeElement === checkM) document.activeElement.blur();
  tickClock();
  renderAll(true);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') load();
});

// ---------- Start ----------
// ?at=HH:MM in the address opens directly at a check time (handy for testing and sharing)
const atParam = new URLSearchParams(location.search).get('at');
if (atParam && /^\d{2}:\d{2}$/.test(atParam)) {
  const [h, m] = atParam.split(':').map(Number);
  state.checkMinutes = h * 60 + m;
}
tickClock();
renderAll(false);
load();
setInterval(() => { tickClock(); renderAll(false); }, 1000);
setInterval(load, REFETCH_MS);
