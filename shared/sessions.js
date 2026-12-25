// Time-of-day and date-range filters on your computer's local clock, shared by the filter bar,
// Best times & days, Pattern scan, and AI tools.

const hhmm = min => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export const HOUR_PRESETS = [
  { label: 'Morning (06–12)', hourFrom: '6', hourTo: '12' },
  { label: 'Midday (10–16)', hourFrom: '10', hourTo: '16' },
  { label: 'Afternoon (12–18)', hourFrom: '12', hourTo: '18' },
  { label: 'Evening (16–22)', hourFrom: '16', hourTo: '22' },
];

// Opened between two hours of this computer's clock: from inclusive, to exclusive, wrapping past midnight
// (22 to 2 = 22:00–01:59). Either end may be left open (null).
export function inHours(ms, from, to) {
  if (from == null && to == null) return true;
  const h = new Date(ms).getHours(), a = from ?? 0, b = to ?? 24;
  if (a === b) return true;
  return a < b ? h >= a && h < b : h >= a || h < b;
}

const hourOf = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// Does a trade's open time pass the hour filter? f: { hourFrom: '', hourTo: '' }.
export function passesClock(ms, f) {
  return inHours(ms, hourOf(f?.hourFrom), hourOf(f?.hourTo));
}

// Short text for the filter button: "09:00–13:00".
export function clockFilterText(f) {
  const a = hourOf(f?.hourFrom), b = hourOf(f?.hourTo);
  if (a == null && b == null) return '';
  return `${hhmm((a ?? 0) * 60)}–${b == null ? '24:00' : hhmm(b * 60).replace(/^00:00$/, '24:00')}`;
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
