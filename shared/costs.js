// Trading costs (1.14.0): what each account pays to trade and how much of the gross result it takes. Counted per
// fill, since costs are charged on each account. Paid costs are what the broker booked: commission, swap and fees.
// The spread and the entry slippage are already inside gross P/L, so they are estimated from the spread and the
// requested price when each trade opened (the spread is paid once per round trip: in at the ask, out at the bid).
import { riskOf } from './decisions.js';
import { pipSize } from './symbols.js';
import { mean, sum, bootMeanCI, quantile } from './stats.js';

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const PIP_MARKETS = new Set(['FX', 'Metals']);   // where a pip means the same thing at every broker
const ideaKey = t => t.decision_id ?? `t${t.id}`;
const closedWithGross = trades => trades.filter(t => t.status === 'closed' && num(t.gross_pnl) != null);

// One closed fill's costs in its account's currency, positive = paid (a swap credit is a negative cost).
export function fillCosts(t) {
  const commission = -(num(t.commission) ?? 0), swap = -(num(t.swap) ?? 0), fee = -(num(t.fee) ?? 0);
  const stop = num(t.entry_price) != null && num(t.sl_initial) > 0 ? Math.abs(t.entry_price - t.sl_initial) : 0;
  const perPrice = stop > 0 && t.risk_money > 0 ? t.risk_money / stop : null;   // money per 1.0 of price at this size
  const spreadPrice = num(t.spread_points) != null && t.point > 0 ? t.spread_points * t.point : null;
  const risk = riskOf(t) > 0 ? riskOf(t) : null;
  const pip = PIP_MARKETS.has(t.market) ? pipSize(t.symbol, t.digits, t.point) : null;
  return {
    gross: num(t.gross_pnl), commission, swap, fee, paid: commission + swap + fee,
    spread: perPrice != null && spreadPrice != null ? spreadPrice * perPrice : null,
    slip: num(t.slippage_r) != null && risk ? t.slippage_r * risk : null,
    risk, lots: num(t.volume),
    spreadPips: pip && spreadPrice != null ? spreadPrice / pip : null,
    stopPips: pip && stop > 0 ? stop / pip : null,
  };
}

const ci = (xs, seed) => (xs.length >= 2 ? bootMeanCI(xs, { B: 3000, seed }) : [NaN, NaN]);

// Totals (money, so one account or one currency at a time) and per-fill averages in R for a set of fills.
// shareOfGross: paid costs as a % of gross P/L (when it was a profit); shareOfWinners: as a % of what the winning
// fills made before costs. R figures use the fills that have a risk, so grossR − paidR = netR exactly.
export function costSummary(trades, { seed = 5 } = {}) {
  const fs = closedWithGross(trades).map(t => ({ t, c: fillCosts(t) }));
  const tot = k => sum(fs.map(x => x.c[k] ?? 0));
  const gross = tot('gross'), paid = tot('paid');
  const winners = sum(fs.filter(x => x.c.gross > 0).map(x => x.c.gross));
  const withSpread = fs.filter(x => x.c.spread != null), withSlip = fs.filter(x => x.c.slip != null);
  const R = fs.filter(x => x.c.risk);
  const grossR = R.map(x => x.c.gross / x.c.risk), paidR = R.map(x => x.c.paid / x.c.risk), netR = R.map(x => (x.c.gross - x.c.paid) / x.c.risk);
  const spreadR = withSpread.filter(x => x.c.risk).map(x => x.c.spread / x.c.risk);
  const slipR = withSlip.filter(x => x.c.risk).map(x => x.c.slip / x.c.risk);
  const fx = fs.filter(x => x.t.market === 'FX' && x.c.lots > 0 && num(x.t.commission) != null);
  const fxLots = sum(fx.map(x => x.c.lots));
  const pips = fs.map(x => x.c.spreadPips).filter(v => v != null), stops = fs.map(x => x.c.stopPips).filter(v => v != null);
  const [grossLo, grossHi] = ci(grossR, seed), [netLo, netHi] = ci(netR, seed + 1);
  return {
    n: fs.length, gross, commission: tot('commission'), swap: tot('swap'), fee: tot('fee'), paid, net: gross - paid,
    winnersGross: winners,
    shareOfGross: gross > 0 ? paid / gross * 100 : null, shareOfWinners: winners > 0 ? paid / winners * 100 : null,
    spread: withSpread.length ? sum(withSpread.map(x => x.c.spread)) : null, spreadN: withSpread.length,
    slip: withSlip.length ? sum(withSlip.map(x => x.c.slip)) : null, slipN: withSlip.length,
    lots: tot('lots'), fxLots, fxCommPerLot: fxLots > 0 ? sum(fx.map(x => x.c.commission)) / fxLots : null,
    nR: R.length, grossR: mean(grossR), grossLo, grossHi, paidR: mean(paidR), netR: mean(netR), netLo, netHi,
    spreadR: mean(spreadR), spreadRN: spreadR.length, slipR: mean(slipR), slipRN: slipR.length,
    spreadPips: mean(pips), spreadPipsN: pips.length, stopPips: stops.length ? quantile(stops, 0.5) : NaN,
  };
}

// Pairs of accounts with ideas closed on both, most shared first: [{ a, b, n }] with a < b.
export function sharedPairs(trades) {
  const accts = new Map();
  for (const t of closedWithGross(trades)) {
    if (!(riskOf(t) > 0)) continue;
    const k = ideaKey(t);
    if (!accts.has(k)) accts.set(k, new Set());
    accts.get(k).add(t.account_id);
  }
  const pairs = new Map();
  for (const s of accts.values()) {
    const ids = [...s].sort((x, y) => x - y);
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const k = `${ids[i]}|${ids[j]}`;
      pairs.set(k, { a: ids[i], b: ids[j], n: (pairs.get(k)?.n || 0) + 1 });
    }
  }
  return [...pairs.values()].sort((x, y) => y.n - x.n || x.a - y.a || x.b - y.b);
}

// One account's side of an idea, its fills combined the way the decision's R combines them (totals over total risk).
function side(fills) {
  const cs = fills.map(fillCosts), risk = sum(cs.map(c => c.risk));
  const s = k => sum(cs.map(c => c[k] ?? 0)) / risk;
  const gross = s('gross'), paid = s('paid'), spread = s('spread'), slip = s('slip');
  return { fills: fills.length, gross, paid, spread, slip, net: gross - paid, before: gross + spread + slip,
    spreadKnown: cs.every(c => c.spread != null), slipKnown: cs.every(c => c.slip != null) };
}

// Ideas taken on both accounts (copied trades, or one idea placed on two accounts): each side's R per idea, and the
// gap (a − b) with its 95% range, split into what the costs explain and the rest. Every figure is in R per idea:
//   before = gross + spread + slippage (the result before any cost, an estimate), then minus spread, slippage and
//   paid costs gives net. The gap in "before" is what costs don't explain: exit fills, copy timing, the price feed.
// A spread or slippage the bridge didn't record counts as 0; spreadN / slipN say on how many ideas both sides had it.
export function sameIdeas(trades, a, b, { seed = 9 } = {}) {
  const ideas = new Map();
  for (const t of closedWithGross(trades)) {
    if (!(riskOf(t) > 0) || (t.account_id !== a && t.account_id !== b)) continue;
    const k = ideaKey(t);
    if (!ideas.has(k)) ideas.set(k, { key: k, symbol: t.symbol_norm, direction: t.direction, open_time: t.open_time, A: [], B: [] });
    const i = ideas.get(k);
    (t.account_id === a ? i.A : i.B).push(t);
    if (t.open_time < i.open_time) i.open_time = t.open_time;
  }
  const rows = [...ideas.values()].filter(i => i.A.length && i.B.length)
    .map(i => ({ ...i, A: side(i.A), B: side(i.B) }))
    .sort((x, y) => (x.open_time - y.open_time) || String(x.key).localeCompare(String(y.key)));
  const avg = (s, k) => mean(rows.map(r => r[s][k]));
  const pick = s => ({ before: avg(s, 'before'), spread: avg(s, 'spread'), slip: avg(s, 'slip'), paid: avg(s, 'paid'), gross: avg(s, 'gross'), net: avg(s, 'net') });
  const A = pick('A'), B = pick('B');
  const gaps = rows.map(r => r.A.net - r.B.net);
  const [lo, hi] = ci(gaps, seed);
  return {
    a, b, n: rows.length, ideas: rows, A, B, diff: mean(gaps), lo, hi,
    // contributions to the gap in net R: a cost that is higher on a counts against a
    parts: { before: A.before - B.before, spread: B.spread - A.spread, slip: B.slip - A.slip, paid: B.paid - A.paid },
    spreadN: rows.filter(r => r.A.spreadKnown && r.B.spreadKnown).length, slipN: rows.filter(r => r.A.slipKnown && r.B.slipKnown).length,
  };
}

// Costs against the stop distance, FX and metals only (a pip means the same everywhere there). Paid costs are a fixed
// amount per lot, so a tighter stop makes the same costs a bigger share of 1R.
export const STOP_BUCKETS = [[0, 5, 'under 5 pips'], [5, 10, '5–10 pips'], [10, 20, '10–20 pips'], [20, 40, '20–40 pips'], [40, Infinity, '40 pips or more']];
export function byStopSize(trades) {
  const fs = closedWithGross(trades).map(fillCosts).filter(c => c.risk && c.stopPips != null);
  return STOP_BUCKETS.map(([lo, hi, label]) => {
    const g = fs.filter(c => c.stopPips >= lo && c.stopPips < hi);
    const sp = g.filter(c => c.spread != null), sl = g.filter(c => c.slip != null);
    return { key: label, label, n: g.length, stopPips: g.length ? quantile(g.map(c => c.stopPips), 0.5) : NaN,
      paidR: mean(g.map(c => c.paid / c.risk)), spreadR: mean(sp.map(c => c.spread / c.risk)), slipR: mean(sl.map(c => c.slip / c.risk)) };
  });
}

// Per instrument, most paid first: fills, lots, paid costs (money), commission per lot, spread in pips (FX and
// metals) and per-fill averages in R.
export function bySymbol(trades) {
  const groups = new Map();
  for (const t of closedWithGross(trades)) {
    const k = t.symbol_norm || t.symbol;
    if (!groups.has(k)) groups.set(k, { symbol: k, market: t.market, list: [] });
    groups.get(k).list.push(fillCosts(t));
  }
  return [...groups.values()].map(({ symbol, market, list }) => {
    const R = list.filter(c => c.risk), sp = R.filter(c => c.spread != null), pips = list.map(c => c.spreadPips).filter(v => v != null);
    const lots = sum(list.map(c => c.lots || 0));
    return { key: symbol, symbol, market, n: list.length, lots, gross: sum(list.map(c => c.gross)), paid: sum(list.map(c => c.paid)),
      commPerLot: lots > 0 ? sum(list.map(c => c.commission)) / lots : null, spreadPips: mean(pips),
      paidR: mean(R.map(c => c.paid / c.risk)), spreadR: mean(sp.map(c => c.spread / c.risk)), netR: mean(R.map(c => (c.gross - c.paid) / c.risk)) };
  }).sort((x, y) => (y.paid - x.paid) || (y.n - x.n) || x.symbol.localeCompare(y.symbol));
}

// Running totals in close order, for the "gross vs net" chart: [{ time, gross, net, paid }].
export function costCurve(trades) {
  let g = 0, p = 0;
  return closedWithGross(trades).sort((x, y) => (x.close_time ?? 0) - (y.close_time ?? 0) || x.id - y.id).map(t => {
    const c = fillCosts(t);
    g += c.gross; p += c.paid;
    return { time: t.close_time, gross: g, net: g - p, paid: p };
  });
}
