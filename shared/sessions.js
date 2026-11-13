// Market sessions and the filter bar's time filters (sessions, hours, quick date ranges), shared by the filter bar, the Compare page, the pattern scan and the AI tools.
// Each session follows its own city's clock, so London and New York move with their own daylight saving and the
// hours stay right all year. A moment belongs to one session: the London–New York overlap first, then London,
// New York, Asia (Tokyo), and the late hours after New York closes.

export const SESSION_IDS = ['asia', 'london', 'overlap', 'newyork', 'late'];
export const SESSION_LABEL = { asia: 'Asia', london: 'London', overlap: 'London–NY overlap', newyork: 'New York', late: 'Late (after NY)' };
export const SESSION_HELP = {
  asia: 'Tokyo 09:00 until London opens',
  london: 'London 08:00–17:00 before New York opens',
  overlap: 'London and New York both open',
  newyork: 'New York 08:00–17:00 after London closes',
  late: 'New York close until Tokyo opens',
};
const MARKET_HOURS = { london: ['Europe/London', 8, 17], newyork: ['America/New_York', 8, 17], asia: ['Asia/Tokyo', 9, 18] };

// Offset of a time zone from UTC in minutes. Offsets only change on the hour, so they are cached per UTC hour.
const fmts = new Map(), offsets = new Map();
export function offsetMin(ms, tz) {
  const key = tz + Math.floor(ms / 3600000);
  let v = offsets.get(key);
  if (v == null) {
    let f = fmts.get(tz);
    if (!f) fmts.set(tz, f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    v = Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(ms / 60000) * 60000) / 60000);
    if (offsets.size > 20000) offsets.clear();
    offsets.set(key, v);
  }
  return v;
}

// Minutes after midnight on a city's clock.
export const clockMinutes = (ms, tz) => (((Math.floor(ms / 60000) + offsetMin(ms, tz)) % 1440) + 1440) % 1440;

const isOpen = (ms, id) => { const [tz, a, b] = MARKET_HOURS[id]; const m = clockMinutes(ms, tz); return m >= a * 60 && m < b * 60; };

export function sessionOf(ms) {
  const lon = isOpen(ms, 'london'), ny = isOpen(ms, 'newyork');
  return lon && ny ? 'overlap' : lon ? 'london' : ny ? 'newyork' : isOpen(ms, 'asia') ? 'asia' : 'late';
}

// Accepts a session id or its label (any case), for the AI tools.
export function sessionId(s) {
  const v = String(s ?? '').trim().toLowerCase();
  return SESSION_IDS.find(id => id === v || SESSION_LABEL[id].toLowerCase() === v || (id === 'newyork' && /^(ny|new york)$/.test(v))
    || (id === 'overlap' && /overlap/.test(v)) || (id === 'late' && /^late/.test(v))) ?? null;
}

const hhmm = min => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// When each session runs on this computer's clock on a given day: [{ id, label, from: 'HH:MM', to: 'HH:MM' }].
// Walks the day in 15-minute steps, so daylight saving in London, New York or here is handled by itself.
export function sessionTimes(day = Date.now()) {
  const d = new Date(day), start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const runs = [];
  for (let i = 0; i < 96; i++) {
    const id = sessionOf(start + i * 900000);
    if (runs.length && runs[runs.length - 1].id === id) runs[runs.length - 1].to = (i + 1) * 15;
    else runs.push({ id, from: i * 15, to: (i + 1) * 15 });
  }
  // a session running through midnight is one stretch, not two
  if (runs.length > 1 && runs[0].id === runs[runs.length - 1].id) { runs[runs.length - 1].to = runs[0].to; runs.shift(); }
  return SESSION_IDS.map(id => runs.find(r => r.id === id)).filter(Boolean)
    .map(r => ({ id: r.id, label: SESSION_LABEL[r.id], from: hhmm(r.from), to: hhmm(r.to) }));
}

// Opened between two hours of this computer's clock: from inclusive, to exclusive, wrapping past midnight
// (22 to 2 = 22:00–01:59). Either end may be left open (null).
export function inHours(ms, from, to) {
  if (from == null && to == null) return true;
  const h = new Date(ms).getHours(), a = from ?? 0, b = to ?? 24;
  if (a === b) return true;
  return a < b ? h >= a && h < b : h >= a || h < b;
}

const hourOf = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// Does a trade's open time pass the session and hour filters? f: { sessions: [], hourFrom: '', hourTo: '' }.
export function passesClock(ms, f) {
  if (f.sessions?.length && !f.sessions.includes(sessionOf(ms))) return false;
  return inHours(ms, hourOf(f.hourFrom), hourOf(f.hourTo));
}

// Short text for the filter button: "London", "London +1", "09:00–13:00", "London · 09:00–13:00".
export function clockFilterText(f) {
  const parts = [];
  if (f.sessions?.length) parts.push(SESSION_LABEL[f.sessions[0]] + (f.sessions.length > 1 ? ` +${f.sessions.length - 1}` : ''));
  const a = hourOf(f.hourFrom), b = hourOf(f.hourTo);
  if (a != null || b != null) parts.push(`${hhmm((a ?? 0) * 60)}–${b == null ? '24:00' : hhmm(b * 60).replace(/^00:00$/, '24:00')}`);
  return parts.join(' · ');
}

// Quick date ranges for the filter bar. Ranges up to today leave "to" open, so trades taken later today still count.
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const DATE_PRESETS = [['', 'All dates'], ['today', 'Today'], ['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'],
  ['lastmonth', 'Last month'], ['3m', 'Last 3 months'], ['year', 'This year'], ['lastyear', 'Last year']].map(([value, label]) => ({ value, label }));
export function datePreset(id, now = Date.now()) {
  const d = new Date(now), y = d.getFullYear(), mo = d.getMonth(), day = d.getDate();
  const monday = day - (d.getDay() + 6) % 7, at = (yy, mm, dd) => ymd(new Date(yy, mm, dd));
  switch (id) {
    case 'today': return { from: ymd(d), to: ymd(d) };
    case 'week': return { from: at(y, mo, monday), to: '' };
    case 'lastweek': return { from: at(y, mo, monday - 7), to: at(y, mo, monday - 1) };
    case 'month': return { from: at(y, mo, 1), to: '' };
    case 'lastmonth': return { from: at(y, mo - 1, 1), to: at(y, mo, 0) };
    case '3m': return { from: at(y, mo - 3, day), to: '' };
    case 'year': return { from: at(y, 0, 1), to: '' };
    case 'lastyear': return { from: at(y - 1, 0, 1), to: at(y - 1, 11, 31) };
    default: return { from: '', to: '' };
  }
}
// The preset the From / To dates match today, or '' (all dates or a hand-picked range).
export const presetOf = (from, to, now = Date.now()) =>
  DATE_PRESETS.find(p => p.value && datePreset(p.value, now).from === from && datePreset(p.value, now).to === to)?.value ?? '';
