// Frozen COIL definition (owner, 2026-12-23 — do not change after January sample starts):
//   logged   (certain)   : written directly by SmaEngulfScanner 2.07+ to <server>_coils.csv when 3+ distinct pairs
//                          sharing a currency & direction bias are simultaneously in CELL_TOUCH.
//                          A logged COIL trade is entered at coil_utc <= open_time < deadline, where deadline is the
//                          first candle close boundary of the matched alert's signal timeframe strictly after coil_utc
//                          (aligned via candle_open_utc + tf length; no -2m pre-alert allowance).
//   inferred (inference) : retroactive fallback when 3+ distinct SES alerts sharing the same currency & direction bias
//                          fired within a 30-minute window around the trade's entry (for history before 2.07).
//                          Logged and inferred are kept distinct via match.kind.
import { normalizeSymbol } from './symbols.js';
import { MATCH_BEFORE_MIN, MATCH_AFTER_MIN } from './alerts.js';

export const COIL_DEFINITION_FROZEN = '2026-12-23';
export const COIL_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'SGD', 'XAU', 'XAG', 'MXN'];
const COIL_CCY_SET = new Set(COIL_CURRENCIES);
export const COIL_MIN_COUNT = 3;
export const COIL_DAY_MIN_TRADES = 2;
export const COIL_DAY_MIN_SHARE = 0.5;
export const COIL_LOGGED_FALLBACK_MS = 30 * 60000;   // used only when no signal timeframe is known

const TF_UNIT_MS = { M: 60000, H: 3600000, D: 86400000, W: 7 * 86400000 };
export function tfLengthMs(tf) {
  const m = /^([MHDW])(\d+)$/i.exec(String(tf || '').trim());
  if (!m) return NaN;
  const n = Number(m[2]);
  return n > 0 ? n * TF_UNIT_MS[m[1].toUpperCase()] : NaN;
}

// First candle close boundary of `tf` strictly after `coilUtc`.
// When `anchorOpenUtc` (the alert's candle_open_utc) is given, boundaries stay aligned to the server's candle grid.
export function coilDeadlineUtc(coilUtc, tf, anchorOpenUtc = null) {
  const len = tfLengthMs(tf);
  if (!Number.isFinite(coilUtc) || !Number.isFinite(len)) return NaN;
  const base = Number.isFinite(anchorOpenUtc) && anchorOpenUtc > 0 ? anchorOpenUtc : 0;
  const k = Math.floor((coilUtc - base) / len) + 1;
  return base + k * len;
}

const utcMs = s => {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(s || '').trim());
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : NaN;
};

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

const normSide = s => {
  const v = String(s || '').trim();
  if (v === '+' || v === '+1' || v === '1' || v.toLowerCase() === 'strong') return '+';
  if (v === '-' || v === '-1' || v.toLowerCase() === 'weak') return '-';
  return null;
};

const normDir = d => {
  const v = String(d || '').trim().toLowerCase();
  if (v === 'long' || v === 'buy') return 1;
  if (v === 'short' || v === 'sell') return -1;
  return 0;
};

const splitPairs = raw => {
  const seen = new Set(), out = [];
  for (const part of String(raw || '').split(/[|,\s;]+/)) {
    const p = normalizeSymbol(part);
    if (p && !seen.has(p)) { seen.add(p); out.push(p); }
  }
  return out;
};

// Currency biases implied by trading a 6-char FX/metals pair in `direction`:
// BUY EURUSD -> EUR+ and USD-. SELL GBPJPY -> GBP- and JPY+.
// Both base and quote must be in COIL_CCY_SET so crypto pairs (BTCUSD, ETHUSD) never pollute FX/metals clusters.
export function currencyBiasesFor(symbol, direction) {
  const sym = normalizeSymbol(symbol);
  const dir = normDir(direction);
  if (sym.length !== 6 || !dir) return [];
  const base = sym.slice(0, 3), quote = sym.slice(3, 6);
  if (!COIL_CCY_SET.has(base) || !COIL_CCY_SET.has(quote)) return [];
  return [
    { ccy: base, side: dir > 0 ? '+' : '-' },
    { ccy: quote, side: dir > 0 ? '-' : '+' },
  ];
}

// Parse SmaEngulfScanner's <server>_coils.csv. Half-written trailing lines are skipped until the next poll.
export function parseCoilsCsv(text, server = '') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const head = splitCsv(lines[0]).map(h => h.toLowerCase());
  if (!head.includes('coil_utc') || !head.includes('ccy') || !head.includes('side')) return [];
  const out = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line);
    if (cells.length < head.length) continue;
    const r = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    const coil_utc = utcMs(r.coil_utc);
    const ccy = String(r.ccy || '').trim().toUpperCase();
    const side = normSide(r.side);
    const pairs = splitPairs(r.pairs);
    const rawCount = Number(r.count);
    const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.min(Math.round(rawCount), pairs.length) : pairs.length;
    if (!Number.isFinite(coil_utc) || !COIL_CCY_SET.has(ccy) || !side || count < COIL_MIN_COUNT) continue;
    const srv = String(server || '').trim();
    const coil_key = `${srv}:${coil_utc}:${ccy}:${side}`;
    out.push({ coil_key, server: srv, coil_utc, ccy, side, count, pairs });
  }
  return out;
}

const coilPairsOf = c => (Array.isArray(c?.pairs) ? [...new Set(c.pairs.map(normalizeSymbol).filter(Boolean))] : splitPairs(c?.pairs));
const formatLabel = (ccy, side, count) => `${ccy}${side} (${count})`;

// Find the closest SES alert answering this trade idea (same normalised symbol & direction within match window).
export function matchedSesAlertForIdea(idea, alerts = [], { beforeMin = MATCH_BEFORE_MIN, afterMin = MATCH_AFTER_MIN } = {}) {
  const sym = normalizeSymbol(idea?.symbol_norm || idea?.symbol || '');
  const dir = normDir(idea?.direction);
  const open = idea?.open_time;
  if (!sym || !dir || !Number.isFinite(open)) return null;
  const beforeMs = beforeMin * 60000;
  const afterMs = afterMin * 60000;
  let best = null, bestDist = Infinity;
  for (const a of alerts || []) {
    if (a?.scanner && a.scanner !== 'ses') continue;
    if (!Number.isFinite(a?.alert_utc)) continue;
    if (normalizeSymbol(a.pair || a.symbol || '') !== sym) continue;
    if (normDir(a.side) !== dir) continue;
    if (open < a.alert_utc - beforeMs || open > a.alert_utc + afterMs) continue;
    const dist = Math.abs(open - a.alert_utc);
    if (dist < bestDist || (dist === bestDist && a.alert_utc > best.alert_utc)) {
      best = a;
      bestDist = dist;
    }
  }
  return best;
}

// Match one trade idea against logged COIL 3+ events (certain), falling back to a 3+ distinct-pair SES alert cluster
// in the same 30-min window (inference) so historical trades before v2.07 are still labeled.
// Logged rule (section 3): coil_utc <= open_time < next candle close on the signal timeframe strictly after coil_utc.
export function tradeCoilMatch(idea, coils = [], alerts = [], {
  beforeMin = MATCH_BEFORE_MIN,
  afterMin = MATCH_AFTER_MIN,
  minCount = COIL_MIN_COUNT,
  matchedAlert = undefined,
} = {}) {
  const sym = normalizeSymbol(idea?.symbol_norm || idea?.symbol || '');
  const open = idea?.open_time;
  const biases = currencyBiasesFor(sym, idea?.direction);
  if (!sym || !Number.isFinite(open) || !biases.length) return null;

  const biasKey = new Set(biases.map(b => `${b.ccy}:${b.side}`));
  const beforeMs = beforeMin * 60000;
  const afterMs = afterMin * 60000;
  const alert = matchedAlert === undefined ? matchedSesAlertForIdea(idea, alerts, { beforeMin, afterMin }) : matchedAlert;
  const tf = alert?.tf || idea?.timeframe || '';
  const anchor = alert?.tf && Number.isFinite(alert?.candle_open_utc) && alert.candle_open_utc > 0 ? alert.candle_open_utc : null;

  // 1. Exact logged COIL 3+ event from SmaEngulfScanner 2.07+
  // Entry must satisfy coil_utc <= open_time < deadline (no -2m pre-alert allowance).
  let best = null;
  for (const c of coils || []) {
    if (!Number.isFinite(c?.coil_utc)) continue;
    if (open < c.coil_utc) continue;
    const dl = coilDeadlineUtc(c.coil_utc, tf, anchor);
    const deadline = Number.isFinite(dl) ? dl : c.coil_utc + COIL_LOGGED_FALLBACK_MS;
    if (open >= deadline) continue;
    const side = normSide(c.side);
    const ccy = String(c.ccy || '').toUpperCase();
    if (!side || !biasKey.has(`${ccy}:${side}`)) continue;
    const pairs = coilPairsOf(c);
    if (!pairs.includes(sym)) continue;
    const rawCount = Number(c.count);
    const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.min(Math.round(rawCount), pairs.length) : pairs.length;
    if (count < minCount) continue;
    if (!best || count > best.count || (count === best.count && c.coil_utc > best.coil_utc)) {
      best = {
        kind: 'logged', ccy, side, count, pairs, coil_utc: c.coil_utc, deadline_utc: deadline, tf: tf || null,
        deadline_source: Number.isFinite(dl) ? (anchor != null ? 'alert' : 'tf') : 'fallback_30m',
        label: formatLabel(ccy, side, count),
      };
    }
  }
  if (best) return best;

  // 2. Retroactive fallback: 3+ distinct 6-char pairs with SES alerts sharing this currency & bias within [open-30m, open+2m]
  const byBias = new Map();
  for (const a of alerts || []) {
    if (a?.scanner && a.scanner !== 'ses') continue;
    if (!Number.isFinite(a?.alert_utc)) continue;
    if (a.alert_utc < open - afterMs || a.alert_utc > open + beforeMs) continue;
    const aSym = normalizeSymbol(a.pair || a.symbol || '');
    if (aSym.length !== 6) continue;
    for (const b of currencyBiasesFor(aSym, a.side)) {
      const k = `${b.ccy}:${b.side}`;
      if (!biasKey.has(k)) continue;
      let entry = byBias.get(k);
      if (!entry) { entry = { ccy: b.ccy, side: b.side, pairs: new Set(), firstUtc: a.alert_utc }; byBias.set(k, entry); }
      entry.pairs.add(aSym);
      if (a.alert_utc < entry.firstUtc) entry.firstUtc = a.alert_utc;
    }
  }
  for (const entry of byBias.values()) {
    const count = entry.pairs.size;
    if (count < minCount || !entry.pairs.has(sym)) continue;
    if (!best || count > best.count || (count === best.count && entry.firstUtc > best.coil_utc)) {
      best = {
        kind: 'inferred',
        ccy: entry.ccy,
        side: entry.side,
        count,
        pairs: [...entry.pairs],
        coil_utc: entry.firstUtc,
        label: formatLabel(entry.ccy, entry.side, count),
      };
    }
  }
  return best;
}

export function coilMatchesForIdeas(ideas = [], coils = [], alerts = [], opts) {
  const out = new Map();
  for (const idea of ideas) {
    const m = tradeCoilMatch(idea, coils, alerts, opts);
    if (m) out.set(idea.key, m);
  }
  return out;
}

// Per-day COIL trade counts and "COIL day" flag (at least 2 COIL trades and at least 50% of the day's trades).
export function coilSummaryByDay(ideas = [], coilByKey = new Map(), {
  minTrades = COIL_DAY_MIN_TRADES,
  minShare = COIL_DAY_MIN_SHARE,
} = {}) {
  const groups = new Map();
  for (const idea of ideas) {
    if (!idea?.day) continue;
    let g = groups.get(idea.day);
    if (!g) {
      g = { day: idea.day, coilTrades: 0, totalTrades: 0, loggedCount: 0, inferredCount: 0, biasCounts: new Map() };
      groups.set(idea.day, g);
    }
    g.totalTrades++;
    const match = coilByKey.get(idea.key);
    if (!match) continue;
    g.coilTrades++;
    if (match.kind === 'logged') g.loggedCount++;
    else g.inferredCount++;
    const bk = `${match.ccy}${match.side}`;
    g.biasCounts.set(bk, (g.biasCounts.get(bk) || 0) + 1);
  }
  const out = new Map();
  for (const [day, g] of groups) {
    const coilShare = g.totalTrades ? g.coilTrades / g.totalTrades : 0;
    const isCoilDay = g.coilTrades >= minTrades && coilShare >= minShare;
    let topBias = null, topBiasN = 0;
    for (const [bk, n] of g.biasCounts) {
      if (n > topBiasN) { topBias = bk; topBiasN = n; }
    }
    out.set(day, {
      day,
      coilTrades: g.coilTrades,
      totalTrades: g.totalTrades,
      coilShare,
      isCoilDay,
      loggedCount: g.loggedCount,
      inferredCount: g.inferredCount,
      topBias,
      topLabel: topBias ? `${topBias} (${topBiasN})` : null,
    });
  }
  return out;
}
