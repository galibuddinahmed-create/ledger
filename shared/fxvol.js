// FX volatility at entry (1.18): FXVolIndex's weekly and monthly figures as they stood when each trade opened.
// FXVolIndex (mt5-indicators, 1.06+) works its daily figures out once per server day from completed D1 bars and
// writes them, one row per day, to Common\Files\FXVolIndex\<server>_daily.csv:
//   date      server date of the newest completed D1 bar the figures include
//   vol_5d    5-day FX volatility, % a year (mean of 28 pairs' Rogers-Satchell volatility)   the weekly figure
//   vol_20d   20-day FX volatility, % a year                                                 the monthly figure
//   ratio     vol_5d / vol_20d, with the panel's "This week" word (e.g. "Busier than the month · rising")
//   year_pct  vol_20d's rank among the 250 days before it (0-100), with the panel's "This year" word
// A trade gets the row the panel showed when it opened: the latest date before the trade's server day. Pure
// functions shared by the app, the AI tools and the tests; the words come from the file, so no rule is copied here.
import { offsetMin } from './sessions.js';

const DAY = 86400000;
const MAX_AGE_DAYS = 7;   // a row older than this before the trade's day is a gap in the history, not its figure

// ---------- the file ----------
function splitCsv(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}
const num = s => (s === '' || s == null || !Number.isFinite(Number(s)) ? null : Number(s));

// <server>_daily.csv -> rows. Columns are read by name; a line still being written (too few columns) and lines without
// a date or the two volatility figures are skipped.
export function parseVolCsv(text, server = '') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const head = splitCsv(lines[0]).map(h => h.toLowerCase());
  if (!head.includes('date') || !head.includes('vol_5d') || !head.includes('vol_20d')) return [];
  const out = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line);
    if (cells.length < head.length) continue;
    const r = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    const day = /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null;
    const v5 = num(r.vol_5d), v20 = num(r.vol_20d);
    if (!day || v5 == null || v20 == null) continue;
    out.push({ server, day, vol_5d: v5, vol_20d: v20, ratio: num(r.ratio) ?? (v20 > 0 ? v5 / v20 : null), week: r.week || '',
      year_pct: num(r.year_pct), year: r.year || '', pairs: num(r.pairs) });
  }
  return out;
}

// <server>_daily.csv -> server
export const volFileServer = name => /^(.+)_daily\.csv$/i.exec(name)?.[1] ?? null;
// A server name as the indicator writes it into a file name (SmaEngulfScanner's LogServer rule)
export const fileSafeServer = s => String(s || '').replace(/[\\/:*?"<>|]/g, '_');

// ---------- which day a trade belongs to ----------
// Fusion's and FTMO's server day starts at 17:00 New York (their D1 bars close then), so a moment's server date is the
// New York date 7 hours later. New York's daylight saving is followed.
export function serverDay(ms) {
  const d = new Date(ms + (offsetMin(ms, 'America/New_York') + 7 * 60) * 60000);
  return d.toISOString().slice(0, 10);
}
const dayMs = day => Date.parse(day + 'T00:00:00Z');

// Rows -> lookup: per server, its days in order.
export function volIndex(rows) {
  const by = new Map();
  for (const r of rows || []) {
    if (!by.has(r.server)) by.set(r.server, []);
    by.get(r.server).push(r);
  }
  for (const list of by.values()) list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  // the fallback order: the server with the most days first
  const servers = [...by.keys()].sort((a, b) => by.get(b).length - by.get(a).length || a.localeCompare(b));
  return { by, servers };
}

// The latest row strictly before `day` in one server's list, or null when there is none within MAX_AGE_DAYS.
function before(list, day) {
  let lo = 0, hi = list.length - 1, best = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].day < day) { best = m; lo = m + 1; } else hi = m - 1; }
  if (best < 0) return null;
  const r = list[best];
  return dayMs(day) - dayMs(r.day) <= MAX_AGE_DAYS * DAY ? r : null;
}

// FXVolIndex's figures as the panel showed them at `ms`: the trade's own server's history first, else the server with
// the most history (the figures are for the whole FX market, so brokers differ only slightly). null without one.
export function volAt(ms, server, index) {
  if (!index?.servers.length || !Number.isFinite(ms)) return null;
  const day = serverDay(ms), own = fileSafeServer(server);
  for (const s of [own, ...index.servers.filter(x => x !== own)]) {
    const list = index.by.get(s);
    const r = list && before(list, day);
    if (r) return { vol_5d: r.vol_5d, vol_20d: r.vol_20d, ratio: r.ratio, busier: r.ratio != null ? r.ratio >= 1 : null, week: r.week,
      year_pct: r.year_pct, year: r.year, as_of: r.day, server: r.server };
  }
  return null;
}

// Every trade gets `vol` (or null): its account's server is `account_server`.
export function applyVolatility(trades, rows) {
  const index = volIndex(rows);
  for (const t of trades) t.vol = volAt(t.open_time, t.account_server, index);
  return trades;
}

// ---------- groups for the Compare page, the filter and the AI tools ----------
export const WEEK_GROUPS = [['busier', 'Busier than the month'], ['quieter', 'Quieter than the month']];
export const weekKey = v => (v?.busier == null ? null : v.busier ? 'busier' : 'quieter');
export const yearKey = v => (v?.year ? v.year : null);
// The year words in rank order, as they appear in the history (lowest rank first); no rule copied from the indicator.
export function yearOrder(rows) {
  const lo = new Map();
  for (const r of rows || []) if (r.year && r.year_pct != null) lo.set(r.year, Math.min(lo.get(r.year) ?? 101, r.year_pct));
  return [...lo.entries()].sort((a, b) => a[1] - b[1]).map(([w]) => w);
}

// The filter (filter bar and AI tools): volWeek 'busier' / 'quieter', volYears a list of year words. A trade without
// a figure passes only when neither is set.
export const passesVol = (v, f) => (!f?.volWeek || weekKey(v) === f.volWeek) && (!(f?.volYears || []).length || f.volYears.includes(yearKey(v)));
export const volFilterText = f => [f?.volWeek ? Object.fromEntries(WEEK_GROUPS)[f.volWeek] : '', ...(f?.volYears || [])].filter(Boolean).join(' · ');

// What the history holds, for Settings: per server, how many days and the newest.
export function volSummary(rows) {
  const { by, servers } = volIndex(rows);
  return servers.map(s => { const list = by.get(s); return { server: s, days: list.length, first: list[0].day, last: list.at(-1).day }; });
}

// 71 -> "71st"
export const ordinal = n => { const v = Math.round(n), t = v % 100, u = v % 10; return v + (t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'); };

// The figures in a line, e.g. "5 days 6.8% · 20 days 6.1% a year (ratio 1.11)"
export const volFigures = v => (v ? `5 days ${v.vol_5d.toFixed(1)}% · 20 days ${v.vol_20d.toFixed(1)}% a year${v.ratio != null ? ` (ratio ${v.ratio.toFixed(2)})` : ''}` : '');
