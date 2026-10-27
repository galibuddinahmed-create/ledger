// Scanner alerts (SmaEngulfScanner's alert log) as taken or rejected trades, and what a rejected one would have made.
// Pure functions shared by the app, the AI tools and the tests.
//   alert  : one line of <Common>\Files\SmaEngulfScanner\<server>_alerts.csv, plus Galib's override / reason / note
//   setup  : alerts of the same pair and direction, each within SETUP_GAP of the previous one (the same move seen on
//            neighbouring timeframes), counted once in the statistics, like one idea placed on several accounts
//   track  : what the MT5 bridge saw after the alert with Galib's stop rule (alert_track events): the furthest move in
//            his favour before the stop (mfe, in stop distances), and whether the stop was hit
import { mean, quantile, rng, bootMeanCI, wilson } from './stats.js';
import { reviewIdeas, dayKey } from './decisions.js';

export const MATCH_BEFORE_MIN = 2;      // a trade opened up to this long before the alert still answers it
export const MATCH_AFTER_MIN = 30;      // ...and up to this long after it
export const SETUP_GAP = 30 * 60000;    // alerts of one pair and side this close together are one setup

// ---------- the CSV ----------
// "2026-10-26 04:00:00" (UTC) -> ms
const utcMs = s => {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(s || '').trim());
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : NaN;
};
const num = s => (s === '' || s == null ? null : Number.isFinite(Number(s)) ? Number(s) : null);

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

// Every complete line of an alert log. A line still being written (fewer columns than the header) is left for the
// next read; lines without a valid id or time are skipped.
export function parseAlertsCsv(text, server = '') {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const head = splitCsv(lines[0]).map(h => h.toLowerCase());
  if (!head.includes('alert_id') || !head.includes('alert_utc')) return [];
  const out = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line);
    if (cells.length < head.length) continue;
    const r = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    const t = utcMs(r.alert_utc), side = String(r.side || '').toUpperCase();
    if (!r.alert_id || !Number.isFinite(t) || !['BUY', 'SELL'].includes(side)) continue;
    out.push({
      alert_id: r.alert_id, server, alert_utc: t, candle_open_utc: utcMs(r.candle_open_utc) || null,
      pair: String(r.pair || '').toUpperCase(), symbol: r.symbol || r.pair, tf: r.tf || '', side,
      trigger: r.trigger || '', close: num(r.close), high: num(r.high), low: num(r.low), close_pct: num(r.close_pct),
      sma: num(r.sma), ema: num(r.ema), stoch: num(r.stoch), pp: num(r.pp), csm: num(r.csm), fmm: num(r.fmm), list_mode: r.list_mode || '',
    });
  }
  return out;
}

// ---------- taken or rejected ----------
const dirOf = side => (side === 'BUY' ? 'long' : 'short');

// Each alert with the trade ideas that answer it: same pair and direction, opened from `before` minutes before the alert
// to `after` minutes after it, on any timeframe. Status: Galib's override, else taken / waiting (still inside the
// window) / rejected.
export function matchAlerts(alerts, trades, { before = MATCH_BEFORE_MIN, after = MATCH_AFTER_MIN, now = Date.now() } = {}) {
  const byKey = new Map();
  for (const i of reviewIdeas(trades)) {
    const k = `${i.symbol}|${i.direction}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(i);
  }
  return alerts.map(a => {
    const lo = a.alert_utc - before * 60000, hi = a.alert_utc + after * 60000;
    const ideas = (byKey.get(`${a.pair}|${dirOf(a.side)}`) || []).filter(i => i.open_time >= lo && i.open_time <= hi);
    const auto = ideas.length ? 'taken' : now <= hi ? 'waiting' : 'rejected';
    return { ...a, dir: dirOf(a.side), ideas, auto, status: a.override || auto };
  });
}

// Reasons whose name starts with "Missed" mean Galib wasn't there to decide; they are kept apart from deliberate rejections.
export const isMissedReason = tag => /^missed\b/i.test(tag?.name || '');

// Matched alerts grouped into setups, oldest first. A setup is taken if any of its alerts is; its reason and note are
// the first ones given; its what-if comes from its first alert.
export function setupsOf(matched, { gap = SETUP_GAP } = {}) {
  const sorted = [...matched].sort((a, b) => a.alert_utc - b.alert_utc || String(a.alert_id).localeCompare(String(b.alert_id)));
  const open = new Map(), setups = [];
  for (const a of sorted) {
    const k = `${a.pair}|${a.side}`, cur = open.get(k);
    if (cur && a.alert_utc - cur.last <= gap) { cur.alerts.push(a); cur.last = a.alert_utc; continue; }
    const s = { key: a.alert_id, pair: a.pair, side: a.side, dir: a.dir, first: a, alerts: [a], start: a.alert_utc, last: a.alert_utc, day: dayKey(a.alert_utc) };
    open.set(k, s); setups.push(s);
  }
  for (const s of setups) {
    const st = s.alerts.map(a => a.status);
    s.status = st.includes('taken') ? 'taken' : st.includes('waiting') ? 'waiting' : 'rejected';
    s.tfs = [...new Set(s.alerts.map(a => a.tf))];
    const ideas = new Map(); for (const a of s.alerts) for (const i of a.ideas || []) ideas.set(i.key, i);
    s.ideas = [...ideas.values()];
    s.reason_tag_id = s.alerts.find(a => a.reason_tag_id != null)?.reason_tag_id ?? null;
    s.note = s.alerts.find(a => a.note)?.note || '';
    s.overridden = s.alerts.some(a => a.override);
    s.track = s.first.track || null;
    s.ids = s.alerts.map(a => a.alert_id);
  }
  return setups;
}

// ---------- what a setup would have made ----------
// Result in stop distances at a target of T stop distances: +T once the move reached it before the stop, −1 when the
// stop came first, the last distance when tracking ended at the time limit; null while it is still open below T.
export function whatIfStops(track, T) {
  if (!track || track.status === 'invalid' || !Number.isFinite(track.mfe)) return null;
  if (track.mfe >= T) return T;
  if (track.status === 'stop') return -1;
  if (track.status === 'timeout') return Number.isFinite(track.last) ? track.last : null;
  return null;
}

// Stop distances -> R including commission. k = stop loss ÷ (stop loss + commission) of a typical trade on the symbol,
// so a stop-out is exactly −1R, as every R in the journal (see Review's planned R).
export const stopsToCommR = (v, k = 1) => (v == null ? null : v * k - (1 - k));

// k per symbol from Galib's own closed trades (median), with the median of all trades as the fallback.
export function commissionRatios(trades) {
  const by = new Map(), all = [];
  for (const t of trades) {
    if (!(t.risk_money > 0 && t.risk_total > 0)) continue;
    const k = Math.min(1, t.risk_money / t.risk_total);
    all.push(k);
    if (!by.has(t.symbol_norm)) by.set(t.symbol_norm, []);
    by.get(t.symbol_norm).push(k);
  }
  const fallback = all.length ? quantile(all, 0.5) : 1;
  const med = new Map([...by].map(([s, ks]) => [s, quantile(ks, 0.5)]));
  return sym => med.get(sym) ?? fallback;
}

// Galib's typical target in stop distances: the median of |target − entry| ÷ |entry − stop| set at entry on his trades.
export function typicalTarget(trades, fallback = 2) {
  const v = trades.filter(t => t.entry_price && t.sl_initial && t.tp_initial && t.entry_price !== t.sl_initial)
    .map(t => Math.abs(t.tp_initial - t.entry_price) / Math.abs(t.entry_price - t.sl_initial)).filter(x => x > 0 && x < 20);
  return v.length ? Math.round(quantile(v, 0.5) * 10) / 10 : fallback;
}

// The actual R of a taken setup: its trade ideas added up, once they are all closed.
export const takenR = s => (s.ideas.length && s.ideas.every(i => i.r != null) ? s.ideas.reduce((a, i) => a + i.r, 0) : null);

// ---------- statistics ----------
// Difference of two means with a bootstrap range (resampling each group on its own).
function diffCI(a, b, { B = 4000, seed = 131 } = {}) {
  if (a.length < 2 || b.length < 2) return [NaN, NaN];
  const r = rng(seed), d = new Float64Array(B);
  const draw = x => { let s = 0; for (let i = 0; i < x.length; i++) s += x[(r() * x.length) | 0]; return s / x.length; };
  for (let k = 0; k < B; k++) d[k] = draw(a) - draw(b);
  d.sort();
  return [quantile(d, 0.025), quantile(d, 0.975)];
}

const group = (vals, minN, seed) => ({
  n: vals.length, mean: vals.length ? mean(vals) : NaN,
  range: vals.length >= 2 ? bootMeanCI(vals, { B: 3000, seed }) : [NaN, NaN], insufficient: vals.length < minN,
});

// Everything the Rejected trades page and the AI tool report. T: target in stop distances. kOf(symbol): commission ratio.
// Selection is judged like for like: taken and rejected setups both by the same rule (what-if), so the comparison is
// about which setups Galib picks, not how he managed them; taken setups' actual R is shown beside it.
export function alertStats(setups, { T = 2, kOf = () => 1, minN = 30, tags = [] } = {}) {
  const tagById = new Map(tags.map(t => [t.id, t]));
  const done = setups.filter(s => s.status !== 'waiting');
  const taken = done.filter(s => s.status === 'taken'), rejected = done.filter(s => s.status === 'rejected');
  const missed = rejected.filter(s => isMissedReason(tagById.get(s.reason_tag_id)));
  const deliberate = rejected.filter(s => !missed.includes(s));
  const wi = list => list.map(s => stopsToCommR(whatIfStops(s.track, T), kOf(s.pair))).filter(v => v != null);
  const takenWhatIf = wi(taken), deliberateWhatIf = wi(deliberate), missedWhatIf = wi(missed);
  const takenActual = taken.map(takenR).filter(v => v != null);
  const diff = takenWhatIf.length && deliberateWhatIf.length ? mean(takenWhatIf) - mean(deliberateWhatIf) : NaN;
  const diffRange = diffCI(takenWhatIf, deliberateWhatIf);
  const enough = takenWhatIf.length >= minN && deliberateWhatIf.length >= minN;
  const byReason = new Map();
  for (const s of rejected) {
    const k = s.reason_tag_id ?? 'none';
    if (!byReason.has(k)) byReason.set(k, []);
    byReason.get(k).push(s);
  }
  return {
    setups: setups.length, alerts: setups.reduce((a, s) => a + s.alerts.length, 0), waiting: setups.length - done.length,
    decided: done.length, taken: taken.length, rejected: rejected.length, missed: missed.length, deliberate: deliberate.length,
    takeRate: done.length ? taken.length / done.length * 100 : NaN, takeRange: wilson(taken.length, done.length),
    unreasoned: rejected.filter(s => s.reason_tag_id == null).length,
    T, minN,
    takenActual: group(takenActual, minN, 141), takenWhatIf: group(takenWhatIf, minN, 142),
    deliberateWhatIf: group(deliberateWhatIf, minN, 143), missedWhatIf: group(missedWhatIf, minN, 144),
    diff, diffRange, enough,
    verdict: !enough ? 'insufficient' : diffRange[0] > 0 ? 'saving' : diffRange[1] < 0 ? 'costing' : 'unclear',
    byReason: [...byReason.entries()].map(([k, list], i) => ({
      tag_id: k === 'none' ? null : k, name: k === 'none' ? 'No reason given' : tagById.get(k)?.name ?? '?',
      missed: k !== 'none' && isMissedReason(tagById.get(k)), ...group(wi(list), minN, 150 + i), count: list.length,
    })).sort((a, b) => b.count - a.count),
  };
}
