// UI helpers: formatting, filtering, and the shared data model the pages read from.
import { buildDecisions, decisionOutcomes, keepLastDecisions, sizingTrades, sizingFromMs } from '../shared/decisions.js';
import { passesClock } from '../shared/sessions.js';
export { DATE_PRESETS, datePreset, presetOf } from '../shared/sessions.js';
import { sizing } from '../shared/stats.js';
import { countedTrades, isArchived, isTradeArchived } from '../shared/journal-read.js';
import { countedAlerts } from '../shared/alerts.js';
export { isArchived, isTradeArchived };

export const api = window.ledger;

// ---------- formatting ----------
export const isNum = v => typeof v === 'number' && Number.isFinite(v);
export const fR = (v, d = 2) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + 'R' : '—');
export const fPct = (v, d = 1) => (isNum(v) ? v.toFixed(d) + '%' : '—');
export const fNum = (v, d = 2) => (isNum(v) ? v.toFixed(d) : '—');
export const fMoney = (v, ccy = '') => {
  if (!isNum(v)) return '—';
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '−' : v > 0 ? '+' : '') + (ccy === 'USD' || !ccy ? '$' : ccy + ' ') + s;
};
export const fRange = (lo, hi, f = fR) => (isNum(lo) && isNum(hi) ? `${f(lo)} to ${f(hi)}` : 'needs 2+ trades');
export const cls = v => (isNum(v) ? (v > 0 ? 'pos' : v < 0 ? 'neg' : '') : '');
export const fDate = ms => (ms ? new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');
export const fDateTime = ms => (ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const fTime = ms => (ms ? new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—');
export const fDuration = ms => {
  if (!isNum(ms) || ms < 0) return '—';
  const m = Math.round(ms / 60000);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
};
export const fPrice = (v, digits) => (isNum(v) ? v.toFixed(isNum(digits) ? digits : (Math.abs(v) < 20 ? 5 : 2)) : '—');
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const EXIT_LABEL = { stop: 'Stop', target: 'Target', manual: 'Manual', stopout: 'Stop-out' };
// Confidence score chips (1 = low, 10 = high), for the entry prompt and trade review.
export const CONFIDENCE_OPTIONS = Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: String(i + 1) }));

export function accountLabel(a) {
  if (!a) return '—';
  return a.name || `${(a.broker || '').split(' ')[0] || 'Account'} ${a.login}`;
}

// ---------- filters ----------
// sessions / hourFrom / hourTo: when in the day a trade opened (sessions on their markets' clocks, hours on this
// computer's). lastN: only the most recent N decisions that pass the other filters (0 = all).
export const EMPTY_FILTER = { accounts: [], markets: [], symbols: [], setups: [], tags: [], timeframes: [], sessions: [], hourFrom: '', hourTo: '', from: '', to: '', lastN: 0 };

export function filterActive(f) {
  return Object.entries(f).some(([k, v]) => (Array.isArray(v) ? v.length : !!v));
}

export function applyFilter(trades, f) {
  const from = f.from ? new Date(f.from + 'T00:00:00').getTime() : null;
  const to = f.to ? new Date(f.to + 'T23:59:59.999').getTime() : null;
  return keepLastDecisions(trades.filter(t =>
    (!f.accounts.length || f.accounts.includes(t.account_id)) &&
    (!f.markets.length || f.markets.includes(t.market)) &&
    (!f.symbols.length || f.symbols.includes(t.symbol_norm)) &&
    (!f.setups.length || f.setups.includes(t.setup_tag_id)) &&
    (!f.tags.length || f.tags.every(id => t.tag_ids.includes(id))) &&
    (!f.timeframes.length || f.timeframes.includes(t.timeframe)) &&
    (from == null || t.open_time >= from) && (to == null || t.open_time <= to) &&
    passesClock(t.open_time, f)), f.lastN);
}

// sizing() runs a 2,000-resample bootstrap; cache it by its inputs so re-renders stay instant.
const sizingCache = new Map();
function cachedSizing(rs, opts) {
  let h = 0; for (let i = 0; i < rs.length; i++) h = (h * 31 + Math.round(rs[i] * 1e6)) | 0;
  const key = `${rs.length}:${h}:${opts.N}:${opts.testSize}`;
  if (!sizingCache.has(key)) { if (sizingCache.size > 20) sizingCache.clear(); sizingCache.set(key, sizing(rs, opts)); }
  return sizingCache.get(key);
}

// ---------- model ----------
// Everything a page needs, derived once per data/filter change.
export function buildModel(data, filter) {
  const { accounts, tags, settings } = data;
  // archived accounts' trades drop out here when Settings leaves them out of the statistics; allTrades keeps them
  // (an archived account's own history on Accounts, alerts answered by its trades)
  const trades = countedTrades(data.trades, accounts, settings);
  // scanner alerts without those of a scanner while it was turned off (Settings → Scanner alerts)
  const alerts = countedAlerts(data.alerts, settings);
  const tagById = new Map(tags.map(t => [t.id, t]));
  const acctById = new Map(accounts.map(a => [a.id, a]));
  const closedAll = trades.filter(t => t.status === 'closed');
  const filtered = applyFilter(trades, filter);
  const closed = filtered.filter(t => t.status === 'closed');
  const withR = closed.filter(t => t.r_multiple != null);
  const decisions = buildDecisions(withR);
  const rs = decisions.map(d => d.r);
  // sizing uses every closed decision since the sizing date (Sizing page; all when none), whatever the filter: the
  // recommendation is a property of the method, not of a filter
  const sized = sizingTrades(closedAll, settings), sizedDecs = decisionOutcomes(sized);
  const allRs = sizedDecs.map(d => d.r);
  const rec = cachedSizing(allRs, { N: settings.N, testSize: settings.testSize });
  // last month's recommendation, for "change since last month"
  const monthAgo = Date.now() - 30 * 86400000;
  const prevRs = decisionOutcomes(sized.filter(t => (t.close_time || t.open_time) < monthAgo)).map(d => d.r);
  const prevRec = cachedSizing(prevRs, { N: settings.N, testSize: settings.testSize });
  return {
    ...data, trades, allTrades: data.trades, archivedTrades: data.trades.filter(isTradeArchived), alerts, allAlerts: data.alerts || [], coils: data.coils || [],
    events: data.events || [], calendarCoverage: data.calendarCoverage || [], filter, tagById, acctById, filtered,
    liveAccounts: accounts.filter(a => !isArchived(a)), archivedAccounts: accounts.filter(isArchived), closed, withR, decisions, rs, rec, prevRec, allRs, sizedDecs,
    sizedFrom: sizingFromMs(settings), allDecisionCount: sizingFromMs(settings) == null ? sizedDecs.length : decisionOutcomes(closedAll).length,
    open: trades.filter(t => t.status === 'open'),
    noR: closed.filter(t => t.r_multiple == null),
    pending: trades.filter(t => t.context === 'pending'),
    tagName: id => tagById.get(id)?.name ?? '?',
    acctName: id => accountLabel(acctById.get(id)),
  };
}

export function eaStatus(terminals, now = Date.now()) {
  return terminals.map(t => ({ ...t, connected: t.last_seen && now - t.last_seen < 95000 }));
}

// ---------- screenshots ----------
export const shotUrl = file => `ledger://shot/${encodeURIComponent(file)}`;

export async function fileToShot(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const ext = (file.name.split('.').pop() || 'png').toLowerCase();
  return api.saveShot(buf, ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext) ? ext : 'png');
}
