// Scanner alerts (SmaEngulfScanner's alert logs) as taken or rejected trades, and what a
// rejected one would have made. Pure functions shared by the app, the AI tools and the tests.
//   alert  : one line of <Common>\Files\<scanner>\<server>_alerts.csv, plus Galib's override / reason / note
//   setup  : alerts of one scanner, pair and direction, each within SETUP_GAP of the previous one (the same move seen
//            on neighbouring timeframes), counted once in the statistics, like one idea placed on several accounts
//   track  : what the MT5 bridge saw after the alert with Galib's stop rule (alert_track events): the furthest move in
//            his favour before the stop (mfe, in stop distances), and whether the stop was hit
import { mean, quantile, rng, bootMeanCI, wilson } from './stats.js';
import { reviewIdeas, dayKey } from './decisions.js';
import { normalizeSymbol } from './symbols.js';

export const MATCH_BEFORE_MIN = 2;      // a trade opened up to this long before the alert still answers it
export const MATCH_AFTER_MIN = 30;      // ...and up to this long after it
export const SETUP_GAP = 30 * 60000;    // alerts of one pair and side this close together are one setup

// ---------- the scanners ----------
// Writes its alert log and heartbeat in MT5's Common\Files\SmaEngulfScanner folder.
//   link   : the first version that writes a heartbeat and reads ledger.txt   oldLog : it had the every-signal log
export const SCANNERS = [
  { id: 'ses', name: 'SmaEngulfScanner', short: 'SMA engulf', folder: 'SmaEngulfScanner', prefix: '', link: '1.21', oldLog: true,
    what: 'trend continuations: a pullback to the 20 SMA, then an engulfing back with the trend' },
];
export const scannerOf = id => SCANNERS.find(s => s.id === id) || SCANNERS[0];
export const scannerIdOf = a => a?.scanner || 'ses';
// The id as the scanner itself wrote it (for ledger.txt and the scanner's panel)
export const ownAlertId = a => String(a.alert_id).slice(scannerOf(scannerIdOf(a)).prefix.length);

// ---------- on / off per scanner (Settings → Scanner alerts) ----------
// settings.scannerOff: { [id]: [[from, to], ...] } the times a scanner was turned off, `to` null while it still is.
// Its alerts from those times are left out everywhere (pages, prompts, warnings, the AI tools, the bridge's what-if);
// the ones from before stay. Turned back on, it starts from then.
const offPeriods = (id, settings) => (settings?.scannerOff?.[id] || []).filter(p => Array.isArray(p) && Number.isFinite(p[0]));
export const scannerOn = (id, settings) => { const p = offPeriods(id, settings); return !p.length || p.at(-1)[1] != null; };
// The new settings.scannerOff after turning a scanner on or off. Off and back on within a minute is forgotten.
export function setScannerOn(settings, id, on, now = Date.now()) {
  const p = offPeriods(id, settings).map(x => [...x]);
  const last = p.at(-1), isOff = !!last && last[1] == null;
  if (on && isOff) { if (now - last[0] < 60000) p.pop(); else last[1] = now; }
  if (!on && !isOff) p.push([now, null]);
  return { ...(settings?.scannerOff || {}), [id]: p };
}
export const alertCounted = (a, settings) => scannerIdOf(a) === 'ses' && !offPeriods(scannerIdOf(a), settings).some(([f, t]) => a.alert_utc >= f && (t == null || a.alert_utc < t));
export const countedAlerts = (alerts, settings) => (alerts || []).filter(a => alertCounted(a, settings));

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

// "2026.10.27 08:35:14" (MT5's format) -> [y, mo, d, h, mi, s]
const mtParts = s => {
  const m = /^(\d{4})\.(\d\d)\.(\d\d) (\d\d):(\d\d)(?::(\d\d))?$/.exec(String(s || '').trim());
  return m ? m.slice(1).map(x => Number(x || 0)) : null;
};
const pad2 = n => String(n).padStart(2, '0');
const tfMinutes = tf => { const m = /^([MHDW])(\d+)$/i.exec(tf || ''); return m ? Number(m[2]) * { M: 1, H: 60, D: 1440, W: 10080 }[m[1].toUpperCase()] : NaN; };
const localToUtc = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s).getTime();

// The scanner's alert id: PAIR-TF-<candle open in UTC, yyyymmddhhmm> (SmaEngulfScanner 1.20's LogAlert).
export function alertIdOf(pair, tf, candleOpenUtc) {
  const d = new Date(candleOpenUtc);
  return `${pair}-${tf}-${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`;
}

// Before 1.20 the scanner logged every new signal to <server>.csv, alerted or not, with PC and server times and a
// "fate" column. Its "alert" rows are the alerts, converted to 1.20's fields and ids, so a scanner MT5 hasn't reloaded
// yet loses nothing. logged_pc is this PC's clock (toUtc turns it into UTC); the server's offset from UTC is the
// candle close on the server's clock minus the alert time, to the quarter hour, as the scanner itself rounds it (the
// alert goes out seconds after the close).
function oldLogRows(head, lines, server, toUtc, scanner) {
  const out = [];
  for (const line of lines) {
    const cells = splitCsv(line);
    if (cells.length < head.length) continue;
    const r = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    if (String(r.fate).toLowerCase() !== 'alert') continue;
    const pc = mtParts(r.logged_pc), open = mtParts(r.candle_open_server), mins = tfMinutes(r.tf);
    const side = String(r.side || '').toUpperCase(), pair = String(r.pair || '').toUpperCase();
    if (!pc || !open || !Number.isFinite(mins) || !['BUY', 'SELL'].includes(side) || !pair) continue;
    const t = toUtc(...pc), openNaive = Date.UTC(open[0], open[1] - 1, open[2], open[3], open[4], open[5]);
    const off = Math.round((openNaive + mins * 60000 - t) / 900000) * 900000;
    const candleOpen = openNaive - off;
    out.push({
      alert_id: alertIdOf(pair, r.tf, candleOpen), scanner: scanner.id, server, alert_utc: t, candle_open_utc: candleOpen,
      pair, symbol: r.symbol || pair, tf: r.tf, side,
      trigger: r.trigger || '', close: num(r.close), high: num(r.high), low: num(r.low), close_pct: num(r.close_pct),
      sma: num(r.sma), ema: num(r.ema), stoch: num(r.stoch), pp: num(r.pp), band: null, width_x: null,
      csm: num(r.csm), fmm: num(r.fmm), list_mode: r.list_mode || '', pdh_room_r: null,
    });
  }
  return out;
}

// Every complete line of an alert log (<server>_alerts.csv, or SmaEngulfScanner's every-signal <server>.csv before
// 1.20). A line still being written (fewer columns than the header) is left for the next read; lines without a valid
// id or time are skipped.
export function parseAlertsCsv(text, server = '', { toUtc = localToUtc, scanner: id = 'ses' } = {}) {
  const scanner = scannerOf(id);
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const head = splitCsv(lines[0]).map(h => h.toLowerCase());
  if (head.includes('logged_pc') && head.includes('candle_open_server') && head.includes('fate'))
    return scanner.oldLog ? oldLogRows(head, lines.slice(1), server, toUtc, scanner) : [];
  if (!head.includes('alert_id') || !head.includes('alert_utc')) return [];
  const out = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line);
    if (cells.length < head.length) continue;
    const r = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    const t = utcMs(r.alert_utc), side = String(r.side || '').toUpperCase();
    if (!r.alert_id || !Number.isFinite(t) || !['BUY', 'SELL'].includes(side)) continue;
    out.push({
      alert_id: scanner.prefix + r.alert_id, scanner: scanner.id, server, alert_utc: t, candle_open_utc: utcMs(r.candle_open_utc) || null,
      pair: String(r.pair || '').toUpperCase(), symbol: r.symbol || r.pair, tf: r.tf || '', side,
      trigger: r.trigger || '', close: num(r.close), high: num(r.high), low: num(r.low), close_pct: num(r.close_pct),
      sma: num(r.sma), ema: num(r.ema), stoch: num(r.stoch), pp: num(r.pp), band: num(r.band), width_x: num(r.width_x),
      csm: num(r.csm), fmm: num(r.fmm), list_mode: r.list_mode || '',
      pdh_room_r: head.includes('pdh_room_r') ? num(r.pdh_room_r) : (scanner.id === 'ses' && head.length === 20 && cells.length >= 21 ? num(cells[20]) : null),
    });
  }
  return out;
}

// What a file in a scanner's folder is, and for which trade server:
//   <server>_alerts.csv -> alert log   <server>_scanner.json -> the scanner's heartbeat
//   SmaEngulfScanner only: <server>.csv, <server>_all_signals*.csv -> the every-signal log before 1.20 (and archived
//   copies of it)
export function scannerFileKind(name, scannerId = 'ses') {
  let m = /^(.+)_alerts\.csv$/i.exec(name);
  if (m) return { kind: 'alerts', server: m[1] };
  m = /^(.+)_coils\.csv$/i.exec(name);
  if (m && scannerId === 'ses') return { kind: 'coils', server: m[1] };
  m = /^(.+)_scanner\.json$/i.exec(name);
  if (m) return { kind: 'status', server: m[1] };
  if (!scannerOf(scannerId).oldLog) return null;
  m = /^(.+?)(_all_signals[^.]*)?\.csv$/i.exec(name);
  if (m && !m[1].includes('_')) return { kind: 'oldlog', server: m[1] };
  if (m && m[2]) return { kind: 'oldlog', server: m[1] };
  return null;
}

// ---------- the link between the scanner and Ledger ----------
// "1.21" vs "1.3": compares dotted numbers part by part. >0 when a is newer.
export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map(Number), pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

export const SCANNER_LINK_VERSION = SCANNERS[0].link;   // SmaEngulfScanner's; each scanner has its own (`link`)
export const SCANNER_STALE_MS = 2 * 60000;    // it writes its heartbeat every 10 s
const RECENT_WRITE_MS = 10 * 60000;
const FORGET_MS = 14 * 86400000;              // heartbeats this old are old logins or retired terminals

// The scanner's heartbeat file (<server>_scanner.json). null when it isn't one.
export function parseScannerStatus(text) {
  try {
    const j = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
    if (!j || j.v !== 1 || !j.scanner || !Number.isFinite(j.sent)) return null;
    return j;
  } catch { return null; }
}

// ledger.txt in the scanner's folder: what Ledger has received, read by the scanner every 10 s (key=value lines, as
// MQL5 has no JSON parser). Per server: the newest alert Ledger holds, when it read it, and today's count.
export function ledgerTxt({ version, now, installed, servers }) {
  const lines = ['v=1', `ledger=${version}`, `sent=${now}`, `scanner_installed=${installed || ''}`];
  for (const s of servers)
    lines.push(`${s.server}.last_alert=${s.last_alert || ''}`, `${s.server}.last_alert_utc=${s.last_alert_utc || 0}`,
      `${s.server}.received=${s.received || 0}`, `${s.server}.alerts_today=${s.alerts_today || 0}`);
  return lines.join('\r\n') + '\r\n';
}

// The newest alert and today's count per server, for ledger.txt (one scanner's alerts; ids as the scanner wrote them).
// dayStart: this PC's midnight (the scanner counts its alerts_today on the PC's clock too).
export function ledgerServers(alerts, dayStart) {
  const by = new Map();
  for (const a of alerts) {
    const s = by.get(a.server) || { server: a.server, last_alert: '', last_alert_utc: 0, alerts_today: 0 };
    const id = ownAlertId(a);
    if (a.alert_utc > s.last_alert_utc || (a.alert_utc === s.last_alert_utc && id > s.last_alert)) { s.last_alert = id; s.last_alert_utc = a.alert_utc; }
    if (a.alert_utc >= dayStart) s.alerts_today++;
    by.set(a.server, s);
  }
  return [...by.values()].sort((a, b) => a.server.localeCompare(b.server));
}

// Is one scanner linked, and if not, what to do. One row per trade server it was seen on, worst first.
//   scanner   : which one ('ses'); its `link` version is the first with the heartbeat
//   files     : [{ kind: 'alerts' | 'oldlog', server, mtime }] in the scanner's folder
//   statuses  : parsed heartbeats ({ server, scanner, terminal, sent, ... })
//   installed : the newest version of it on disk (MQL5\Indicators of the terminals), or null
//   mt5       : the open terminals ({ known, terminals: [{ id, name, started }] }), as checkTerminals() finds them
// state: live | restart (a newer version is installed) | old (a copy without the link writes the logs) | nolink (no
// heartbeat yet, though the installed version has the link) | stopped | starting | closed | quiet
export function scannerHealth({ scanner = 'ses', files = [], statuses = [], installed = null, today = {}, mt5 = { known: false, terminals: [] }, now = Date.now(), graceMs = 3 * 60000 }) {
  const servers = new Set([...statuses.filter(s => now - s.sent < FORGET_MS).map(s => s.server), ...files.filter(f => now - f.mtime < FORGET_MS).map(f => f.server)]);
  const linkInstalled = installed && compareVersions(installed, scannerOf(scanner).link) >= 0;
  const open = mt5.known ? mt5.terminals : [];
  const settled = open.filter(t => t.started == null || now - t.started >= graceMs);
  const rows = [...servers].map(server => {
    const hb = statuses.filter(s => s.server === server).sort((a, b) => b.sent - a.sent)[0] || null;
    const wrote = Math.max(0, ...files.filter(f => f.server === server).map(f => f.mtime));
    const term = hb?.terminal ? open.find(t => String(t.id || '').toUpperCase() === String(hb.terminal).toUpperCase()) : null;
    const base = { scanner, server, version: hb?.scanner || null, installed, lastSent: hb?.sent || null, alertsToday: today[server] ?? hb?.alerts_today ?? null,
      terminal: term?.name ? term.name.replace(/\s*(MetaTrader 5|MT5 Terminal|MT5)$/i, '') : null, lastWrite: wrote || null };
    if (hb && now - hb.sent < SCANNER_STALE_MS)
      return { ...base, state: hb.alert_log === false ? 'nolog' : installed && compareVersions(installed, hb.scanner) > 0 ? 'restart' : 'live' };
    // a copy without the link is writing the logs: MT5 hasn't reloaded the scanner since the update
    if (wrote && now - wrote < RECENT_WRITE_MS && (!hb || wrote > hb.sent)) return { ...base, state: linkInstalled ? 'old' : 'quiet' };
    if (!mt5.known) return { ...base, state: 'quiet' };                       // can't tell whether MT5 is open
    if (hb) {
      if (hb.terminal && !term) return { ...base, state: 'closed' };
      if (term && term.started != null && now - term.started < graceMs) return { ...base, state: 'starting' };
      return { ...base, state: 'stopped' };
    }
    if (linkInstalled && settled.length) return { ...base, state: 'nolink' };
    return { ...base, state: open.length ? 'quiet' : 'closed' };
  });
  const rank = { old: 0, nolink: 1, nolog: 2, stopped: 3, restart: 4, starting: 5, live: 6, quiet: 7, closed: 8 };
  return rows.sort((a, b) => rank[a.state] - rank[b.state] || a.server.localeCompare(b.server));
}

// What each state means for Galib: the sidebar line (text, led by the scanner's short name), the notification title
// (title, led by its full name), whether it is a problem, and the fix.
export const SCANNER_WARN = new Set(['old', 'nolink', 'nolog', 'stopped', 'restart']);
export function scannerHealthText(h) {
  const { name, short } = scannerOf(h.scanner);
  const v = h.version ? ` ${h.version}` : '';
  const where = h.terminal ? ` in ${h.terminal}` : '';
  // text: "SMA engulf 1.38 · live", title: "SmaEngulfScanner: live" (sep ': ' for "SMA engulf: MT5 closed")
  const say = (label, fix, sep = ' · ') => ({ text: short + v + sep + label, title: `${name}: ${label}`, ...(fix ? { fix } : {}) });
  const plain = (label, fix) => ({ text: `${short}: ${label}`, title: `${name}: ${label}`, ...(fix ? { fix } : {}) });
  switch (h.state) {
    // short enough for the sidebar; the version is in the hover
    case 'live': return { ...say(`live${h.alertsToday != null ? ` · ${h.alertsToday} today` : ''}`), text: `${short} · live${h.alertsToday != null ? ` · ${h.alertsToday} today` : ''}` };
    case 'restart': return say(`${h.installed} installed`, `MT5 is still running the old copy${where}. Close and reopen MT5 to load ${h.installed}.`, ' running · ');
    case 'old': return plain('old version running', `An older ${name} without the Ledger link is still running. Ledger reads its log, but close and reopen MT5 to load ${h.installed}.`);
    case 'nolog': return say('alert log off', `${name} is running with its "Alert log" input off, so no alerts reach Ledger. Turn it on in the scanner's inputs (right-click the chart → Indicators list → ${name} → Inputs).`);
    case 'nolink': return plain('not linked yet', `${name} ${h.installed} is installed but hasn't reported. If it's on a chart, close and reopen MT5; otherwise add it to a chart.`);
    case 'stopped': return plain(`stopped${where}`, `No word from ${name} since ${hhmm(h.lastSent)}. Check it is still on a chart${where}, or close and reopen MT5.`);
    case 'starting': return plain('MT5 starting');
    case 'closed': return plain('MT5 closed');
    default: return plain(h.lastSent ? `last heard ${hhmm(h.lastSent)}` : 'reading its log');
  }
}
const hhmm = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Setups that just went from waiting to rejected with no reason yet: Ledger asks why. prev: the states seen last time
// (null on the first pass after start, which only records them, so old or imported alerts never cause a burst).
export function newlyRejected(prev, setups) {
  const next = new Map(setups.map(s => [s.key, s.status]));
  const due = prev ? setups.filter(s => s.status === 'rejected' && prev.get(s.key) === 'waiting' && reasonIdsOf(s).length === 0 && !s.overridden) : [];
  return { next, due };
}

// ---------- taken or rejected ----------
const dirOf = side => (side === 'BUY' ? 'long' : 'short');

// Each alert with the trade ideas that answer it: same pair and direction, opened from `before` minutes before the alert
// to `after` minutes after it, on any timeframe. Status: Galib's override, else taken / waiting (still inside the
// window) / rejected. The pair is compared by its normalised name, as trades are stored (1.20.1: SmaEngulfScanner's
// oil rows are XTIUSD / XBRUSD, trades on them USOIL / UKOIL).
export function matchAlerts(alerts, trades, { before = MATCH_BEFORE_MIN, after = MATCH_AFTER_MIN, now = Date.now() } = {}) {
  const byKey = new Map();
  for (const i of reviewIdeas(trades)) {
    const k = `${i.symbol}|${i.direction}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(i);
  }
  return alerts.map(a => {
    const lo = a.alert_utc - before * 60000, hi = a.alert_utc + after * 60000;
    const ideas = (byKey.get(`${normalizeSymbol(a.pair)}|${dirOf(a.side)}`) || []).filter(i => i.open_time >= lo && i.open_time <= hi);
    const auto = ideas.length ? 'taken' : now <= hi ? 'waiting' : 'rejected';
    return { ...a, dir: dirOf(a.side), ideas, auto, status: a.override || auto };
  });
}

// Normalise an alert or setup's rejection reason tag IDs (multi-reason array or legacy single reason_tag_id).
export function reasonIdsOf(x) {
  if (Array.isArray(x?.reason_tag_ids)) return x.reason_tag_ids.filter(id => id != null);
  return x?.reason_tag_id != null ? [x.reason_tag_id] : [];
}

// Reasons whose name starts with "Missed" mean Galib wasn't there to decide; they are kept apart from deliberate rejections.
export const isMissedReason = tag => /^missed\b/i.test(tag?.name || '');
export const hasMissedReason = (x, tagById) => reasonIdsOf(x).some(id => isMissedReason(tagById?.get(id)));

// Matched alerts grouped into setups (one scanner, pair and side), oldest first. A setup is taken if any of its alerts is; its reasons are
// the union of its alerts' reasons, its note is the first one given, and its what-if comes from its first alert.
export function setupsOf(matched, { gap = SETUP_GAP } = {}) {
  const sorted = [...matched].sort((a, b) => a.alert_utc - b.alert_utc || String(a.alert_id).localeCompare(String(b.alert_id)));
  const open = new Map(), setups = [];
  for (const a of sorted) {
    const k = `${scannerIdOf(a)}|${normalizeSymbol(a.pair)}|${a.side}`, cur = open.get(k);
    if (cur && a.alert_utc - cur.last <= gap) { cur.alerts.push(a); cur.last = a.alert_utc; continue; }
    const s = { key: a.alert_id, scanner: scannerIdOf(a), pair: a.pair, side: a.side, dir: a.dir, first: a, alerts: [a], start: a.alert_utc, last: a.alert_utc, day: dayKey(a.alert_utc) };
    open.set(k, s); setups.push(s);
  }
  for (const s of setups) {
    const st = s.alerts.map(a => a.status);
    s.status = st.includes('taken') ? 'taken' : st.includes('waiting') ? 'waiting' : 'rejected';
    s.tfs = [...new Set(s.alerts.map(a => a.tf))];
    const ideas = new Map(); for (const a of s.alerts) for (const i of a.ideas || []) ideas.set(i.key, i);
    s.ideas = [...ideas.values()];
    const reasonIds = [];
    for (const a of s.alerts) for (const id of reasonIdsOf(a)) if (!reasonIds.includes(id)) reasonIds.push(id);
    s.reason_tag_ids = reasonIds;
    s.reason_tag_id = reasonIds[0] ?? null;
    s.note = s.alerts.find(a => a.note)?.note || '';
    s.overridden = s.alerts.some(a => a.override);
    s.track = s.first.track || null;
    s.ids = s.alerts.map(a => a.alert_id);
    s.screenshots = s.alerts.flatMap(a => a.screenshots || []).sort((a, b) => a.created_at - b.created_at);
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

// k per symbol from Galib's own closed trades (median), with the median of all trades as the fallback. Asked with an
// alert's pair or a trade's normalised symbol; both are normalised first (1.20.1: XTIUSD alerts use USOIL trades' k).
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
  return sym => med.get(normalizeSymbol(sym)) ?? fallback;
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
  const missed = rejected.filter(s => hasMissedReason(s, tagById));
  const missedSet = new Set(missed);
  const deliberate = rejected.filter(s => !missedSet.has(s));
  const wi = list => list.map(s => stopsToCommR(whatIfStops(s.track, T), kOf(s.pair))).filter(v => v != null);
  const takenWhatIf = wi(taken), deliberateWhatIf = wi(deliberate), missedWhatIf = wi(missed);
  const takenActual = taken.map(takenR).filter(v => v != null);
  const diff = takenWhatIf.length && deliberateWhatIf.length ? mean(takenWhatIf) - mean(deliberateWhatIf) : NaN;
  const diffRange = diffCI(takenWhatIf, deliberateWhatIf);
  const enough = takenWhatIf.length >= minN && deliberateWhatIf.length >= minN;
  const byReason = new Map();
  for (const s of rejected) {
    const ids = reasonIdsOf(s);
    const keys = ids.length ? ids : ['none'];
    for (const k of keys) {
      if (!byReason.has(k)) byReason.set(k, []);
      byReason.get(k).push(s);
    }
  }
  return {
    setups: setups.length, alerts: setups.reduce((a, s) => a + s.alerts.length, 0), waiting: setups.length - done.length,
    decided: done.length, taken: taken.length, rejected: rejected.length, missed: missed.length, deliberate: deliberate.length,
    takeRate: done.length ? taken.length / done.length * 100 : NaN, takeRange: wilson(taken.length, done.length),
    unreasoned: rejected.filter(s => reasonIdsOf(s).length === 0).length,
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
