// One decision, one data point: fills of the same idea collapse into one outcome.
// Fills on one account (scaling in) combine as total P/L over total risk, so each fill counts by the risk it
// carried. Accounts are then averaged (risk is a % of each account, so accounts should agree closely).

import { isFlip, bandAt } from './flip.js';

const accountKey = t => t.account_id ?? `t${t.id}`;

// Risk behind one R: the loss at the stop including commission (risk_total); older rows may only have risk_money.
export const riskOf = t => (t.risk_total > 0 ? t.risk_total : t.risk_money);

// MAE / MFE are in stop distances; this converts one to the R of the result (which includes commission), so the
// best point reached can be compared with what the trade closed at.
export const stopsToR = (t, v) => {
  if (v == null) return null;
  const k = t.risk_money > 0 && t.risk_total > 0 ? t.risk_money / t.risk_total : 1;
  return v * k - (1 - k);
};

// Sizing (the recommended risk per trade, Kelly) uses the closed decisions from settings.sizingFrom, a local date
// (YYYY-MM-DD; empty = all), so trades from before the method settled can be left out. The same window applies
// wherever the recommendation is worked out: the app, the planned risk stamped on new trades, the AI tools.
export const sizingFromMs = settings => (/^\d{4}-\d{2}-\d{2}$/.test(settings?.sizingFrom || '') ? new Date(settings.sizingFrom + 'T00:00:00').getTime() : null);
export function sizingTrades(closed, settings) {
  const from = sizingFromMs(settings);
  return from == null ? closed : closed.filter(t => t.open_time >= from);
}

// An account's plan when a trade opened: the latest entry of its dated plan on or before that time, or null when it had
// none yet (the recommendation applies). history: rows { account_id, from_time, risk_pct | risk_money }.
export function planAt(history, accountId, time) {
  let best = null;
  for (const h of history) if (h.account_id === accountId && h.from_time <= time && (!best || h.from_time > best.from_time)) best = h;
  return best;
}

// Puts each account's plan on its trades. planned_risk_pct becomes the plan in force at open; a fixed amount
// (planned_risk_money, commission included like risk_total) is turned into a % of that trade's balance at entry, so every
// check compares like with like. planned_risk_source says where it came from ('account' or 'recommended'), and
// planned_risk_rec keeps the recommendation stored at open. A flip plan (shared/flip.js) gives the band the balance at
// entry falls in (planned_risk_band { index, of, from }); without a balance at entry it gives none, so it isn't checked.
export function applyAccountRisk(trades, history) {
  for (const t of trades) {
    if (t.planned_risk_rec === undefined) t.planned_risk_rec = t.planned_risk_pct;
    const p = history.length && t.open_time != null ? planAt(history, t.account_id, t.open_time) : null;
    const band = isFlip(p) ? bandAt(p, t.balance_at_entry > 0 ? t.balance_at_entry : NaN) : null;
    const r = isFlip(p) ? (band ? { risk_money: band.risk_money, risk_pct: band.risk_pct } : { risk_money: null, risk_pct: null }) : p;
    t.planned_risk_money = r?.risk_money ?? null;
    t.planned_risk_pct = !p ? t.planned_risk_rec : r.risk_money != null ? (t.balance_at_entry > 0 ? r.risk_money / t.balance_at_entry * 100 : null) : r.risk_pct;
    t.planned_risk_source = p ? 'account' : 'recommended';
    t.planned_risk_band = band ? { index: band.index, of: band.of, from: band.from } : null;
  }
  return trades;
}

// The target in R, net of commission like every R in the journal, against the initial stop (which defines 1R).
// now: the latest target (follows TP moves; null once the target is removed), first: the target at entry.
export function targetR(t) {
  const dist = t.entry_price && t.sl_initial ? Math.abs(t.entry_price - t.sl_initial) : 0;
  if (!dist) return null;
  const stopR = t.risk_money > 0 && t.risk_total > 0 ? t.risk_money / t.risk_total : 1;
  const r = tp => (tp ? (t.direction === 'short' ? t.entry_price - tp : tp - t.entry_price) / dist * stopR - (1 - stopR) : null);
  const cur = t.tp_current == null ? t.tp_initial : t.tp_current;
  const moved = !!t.tp_initial && Math.abs((cur || 0) - t.tp_initial) > 0.5 * 10 ** -(t.digits ?? 5);
  if (!cur && !t.tp_initial) return null;
  return { now: r(cur), first: r(t.tp_initial), moved, removed: !cur };
}

// R of one account's fills in a decision. Falls back to the plain average when money figures are missing.
export function accountR(fills) {
  if (fills.length === 1) return fills[0].r_multiple;
  if (fills.every(f => f.net_pnl != null && riskOf(f) > 0)) {
    return fills.reduce((a, f) => a + f.net_pnl, 0) / fills.reduce((a, f) => a + riskOf(f), 0);
  }
  return fills.reduce((a, f) => a + f.r_multiple, 0) / fills.length;
}

export function decisionOutcomes(trades) {
  const groups = new Map();
  for (const t of trades) {
    if (t.r_multiple == null) continue;
    const key = t.decision_id ?? `t${t.id}`;
    let g = groups.get(key);
    if (!g) { g = { key, open_time: t.open_time, fills: [] }; groups.set(key, g); }
    g.fills.push(t);
    if (t.open_time < g.open_time) g.open_time = t.open_time;
  }
  return [...groups.values()]
    .map(g => {
      const rs = [...groupFills(g.fills).values()].map(accountR);
      return { key: g.key, r: rs.reduce((a, b) => a + b, 0) / rs.length, open_time: g.open_time, fills: g.fills };
    })
    .sort((a, b) => (a.open_time - b.open_time) || String(a.key).localeCompare(String(b.key)));
}

// The most recent n closed decisions (with R) and every trade that is not closed; closed trades of older
// decisions drop out. Used by the "last 50 / 100" filter and the AI tools' last_n_decisions.
export function keepLastDecisions(trades, n) {
  if (!(n > 0)) return trades;
  const keep = new Set(decisionOutcomes(trades.filter(t => t.status === 'closed')).slice(-n).map(d => d.key));
  return trades.filter(t => t.status !== 'closed' || keep.has(t.decision_id ?? `t${t.id}`));
}

function groupFills(fills) {
  const m = new Map();
  for (const f of fills) { const k = accountKey(f); if (!m.has(k)) m.set(k, []); m.get(k).push(f); }
  return m;
}

// One trade idea on one account: its fills, total risk, and the planned risk when the idea was opened.
export function ideasByAccount(trades) {
  const m = new Map();
  for (const t of trades) {
    const k = `${t.decision_id ?? 't' + t.id}|${accountKey(t)}`;
    if (!m.has(k)) m.set(k, { decision: t.decision_id ?? `t${t.id}`, account_id: t.account_id, fills: [] });
    m.get(k).fills.push(t);
  }
  return [...m.values()].map(g => {
    const first = g.fills.reduce((a, b) => ((b.open_time ?? Infinity) < (a.open_time ?? Infinity) ? b : a));
    const risks = g.fills.filter(f => f.risk_pct != null);
    const money = g.fills.filter(f => riskOf(f) > 0);
    return { ...g, risk_pct: risks.length ? risks.reduce((a, f) => a + f.risk_pct, 0) : null,
      risk_total: money.length ? money.reduce((a, f) => a + riskOf(f), 0) : null,
      planned_risk_pct: first.planned_risk_pct, planned_risk_money: first.planned_risk_money ?? null, planned_risk_source: first.planned_risk_source, planned_risk_band: first.planned_risk_band ?? null };
  });
}

// Per account: how many trade ideas were open when each fill opened (scaled-in fills of one idea count once),
// and the summed risk % open at that moment. Returns Map(trade id -> { count, risk }).
export function concurrency(trades) {
  const out = new Map(), byAcct = new Map();
  for (const t of trades) {
    if (t.open_time == null) continue;
    if (!byAcct.has(t.account_id)) byAcct.set(t.account_id, []);
    byAcct.get(t.account_id).push(t);
  }
  for (const list of byAcct.values()) {
    list.sort((a, b) => a.open_time - b.open_time);
    let active = [];
    for (const t of list) {
      active = active.filter(o => (o.close_time ?? Infinity) > t.open_time);
      active.push(t);
      out.set(t.id, { count: new Set(active.map(o => o.decision_id ?? `t${o.id}`)).size, risk: active.reduce((a, o) => a + (o.risk_pct || 0), 0) });
    }
  }
  return out;
}

// Open risk of one decision: the largest per-account total across its accounts.
export function decisionRisk(fills) {
  return Math.max(0, ...ideasByAccount(fills).map(i => i.risk_pct || 0));
}

// ---------- trade review: one row per idea, grouped by day ----------
const pad = n => String(n).padStart(2, '0');
// Local calendar day of a time as YYYY-MM-DD, the key the diary uses.
export const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// Every trade idea (fills of one decision together, open ones included), oldest first. R is the decision's R once
// all its fills are closed (accounts averaged, as in decisionOutcomes), so one idea on three accounts counts once.
export function reviewIdeas(trades) {
  const groups = new Map();
  for (const t of trades) { const k = t.decision_id ?? `t${t.id}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
  return [...groups.entries()].map(([key, fills]) => {
    fills.sort((a, b) => (a.open_time - b.open_time) || (a.id - b.id));
    const f = fills[0], open = fills.some(x => x.status === 'open');
    const done = fills.filter(x => x.status === 'closed' && x.r_multiple != null);
    return {
      key, fills, first: f, open_time: f.open_time, day: dayKey(f.open_time), status: open ? 'open' : 'closed',
      r: !open && done.length ? decisionOutcomes(done)[0].r : null,
      accounts: new Set(fills.map(x => x.account_id)).size,
      incomplete: fills.some(x => x.context === 'pending'), noContext: fills.every(x => x.context === 'none'),
      symbol: f.symbol_norm, direction: f.direction, timeframe: f.timeframe, setup: f.setup, exit_type: f.exit_type,
    };
  }).sort((a, b) => (a.open_time - b.open_time) || String(a.key).localeCompare(String(b.key)));
}

// Ideas by local day (the day the idea opened): day -> { day, ideas, r: net R of its closed ideas, closed }.
export function ideasByDay(ideas) {
  const days = new Map();
  for (const idea of ideas) {
    let d = days.get(idea.day);
    if (!d) days.set(idea.day, (d = { day: idea.day, ideas: [], r: 0, closed: 0 }));
    d.ideas.push(idea);
    if (idea.r != null) { d.r += idea.r; d.closed++; }
  }
  return days;
}

// Richer decision objects for slicing: labels come from the first fill, tags are the union.
export function buildDecisions(trades) {
  return decisionOutcomes(trades).map(d => {
    const f = d.fills[0];
    const tagIds = new Set(); d.fills.forEach(x => (x.tag_ids || []).forEach(id => tagIds.add(id)));
    const accounts = [...new Set(d.fills.map(x => x.account_id))];
    const markets = [...new Set(d.fills.map(x => x.market))];
    const closes = d.fills.map(x => x.close_time).filter(Boolean);
    return {
      key: d.key, r: d.r, open_time: d.open_time, close_time: closes.length ? Math.max(...closes) : null,
      symbol: f.symbol_norm, direction: f.direction, setup: f.setup, setup_tag_id: f.setup_tag_id, timeframe: f.timeframe,
      market: markets[0], accounts, tag_ids: [...tagIds], fills: d.fills,
      exit_type: f.exit_type, fundamental: f.fundamental, confidence: d.fills.find(x => x.confidence != null)?.confidence ?? null,
      hr: d.fills.find(x => x.hr != null)?.hr ?? null, hrv: d.fills.find(x => x.hrv != null)?.hrv ?? null,
      context: d.fills.some(x => x.context === 'complete') ? 'complete' : d.fills.every(x => x.context === 'none') ? 'none' : 'pending',
      rules_followed: d.fills.some(x => x.rules_followed === 0) ? 0 : d.fills.every(x => x.rules_followed === 1) ? 1 : null,
    };
  });
}
