// Returns over time and how fast the account compounds: actual results per week / month / year, the growth rate
// per period, and a forward projection that also redraws the edge itself, so thin data gives wide ranges.
// Decisions are combined in R (risk-% returns at a chosen risk); dollar figures only per account.
import { rng, mean, quantile, bootMeanCI, wilson, growthPerTrade } from './stats.js';

const DAY = 86400000, WEEK = 7 * DAY;

// ---------- calendar periods (local time; weeks start on Monday) ----------
export function periodStart(ms, period) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  if (period === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  else if (period === 'month') d.setDate(1);
  else d.setMonth(0, 1);
  return d.getTime();
}

function nextStart(start, period) {
  const d = new Date(start);
  if (period === 'week') d.setDate(d.getDate() + 7);
  else if (period === 'month') d.setMonth(d.getMonth() + 1);
  else d.setFullYear(d.getFullYear() + 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function periodKey(ms, period) {
  const d = new Date(periodStart(ms, period));
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return period === 'year' ? `${y}` : period === 'month' ? `${y}-${m}` : `${y}-${m}-${day}`;
}

const compound = (rs, f) => rs.reduce((eq, r) => eq * Math.max(0, 1 + f * r), 1);

// One row per period from the first to the last closed decision, empty periods included (0%).
// pct = the decisions of the period compounded at riskPct per trade.
export function periodReturns(decisions, { riskPct, period = 'month' } = {}) {
  const f = riskPct / 100;
  const done = decisions
    .map(d => ({ r: d.r, t: d.close_time ?? d.open_time }))
    .filter(d => Number.isFinite(d.r) && Number.isFinite(d.t))
    .sort((a, b) => a.t - b.t);
  if (!done.length) return [];
  const by = new Map();
  for (const d of done) {
    const s = periodStart(d.t, period);
    if (!by.has(s)) by.set(s, []);
    by.get(s).push(d.r);
  }
  const rows = [], end = periodStart(done[done.length - 1].t, period);
  for (let s = periodStart(done[0].t, period); s <= end; s = nextStart(s, period)) {
    const rs = by.get(s) || [];
    rows.push({ start: s, key: periodKey(s, period), n: rs.length, sumR: rs.reduce((a, b) => a + b, 0),
      pct: (compound(rs, f) - 1) * 100, best: rs.length ? Math.max(...rs) : null, worst: rs.length ? Math.min(...rs) : null });
  }
  return rows;
}

// Averages over periods, with ranges; flagged insufficient below minN periods.
export function periodSummary(rows, { minN = 30, seed = 91 } = {}) {
  const n = rows.length, pcts = rows.map(r => r.pct), up = pcts.filter(p => p > 0).length;
  const pick = better => (n ? rows.reduce((a, b) => (better(b.pct, a.pct) ? b : a)) : null);
  return {
    n, insufficient: n < minN, up, upPct: n ? up / n * 100 : NaN, upRange: wilson(up, n),
    mean: n ? mean(pcts) : NaN, meanRange: n >= 2 ? bootMeanCI(pcts, { B: 3000, seed }) : [NaN, NaN],
    best: pick((x, y) => x > y), worst: pick((x, y) => x < y),
  };
}

// ---------- how often decisions come ----------
// Decisions per week from the first decision until now (at least one week), with an approximate 95% Poisson range.
// `until`: the end of a date filter, so a past period is measured over its own length, not up to today.
export function tradeFrequency(decisions, { now = Date.now(), until = null } = {}) {
  const ts = decisions.map(d => d.open_time).filter(Number.isFinite).sort((a, b) => a - b);
  const n = ts.length;
  if (!n) return { n: 0, weeks: 0, perWeek: NaN, range: [NaN, NaN] };
  const end = Number.isFinite(until) ? Math.min(now, until) : now;
  const weeks = Math.max(1, (Math.max(end, ts[n - 1]) - ts[0]) / WEEK);
  const lo = Math.max(0, Math.sqrt(n) - 0.98) ** 2, hi = (Math.sqrt(n + 1) + 0.98) ** 2;
  return { n, weeks, perWeek: n / weeks, range: [lo / weeks, hi / weeks] };
}

// ---------- random draws ----------
function gauss(r) { return Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r()); }
function poisson(r, lam) {
  if (!(lam > 0)) return 0;
  if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * gauss(r)));
  const L = Math.exp(-lam);
  let k = 0, p = 1;
  do { k++; p *= r(); } while (p > L);
  return k - 1;
}
const resample = (r, rs) => { const n = rs.length, out = new Array(n); for (let i = 0; i < n; i++) out[i] = rs[(r() * n) | 0]; return out; };

// ---------- growth rate ----------
// Compounded growth per trade, week, month and year at riskPct, from the mean log growth per trade.
// 95% ranges redraw the decisions and, when rateWeeks is given (the rate came from that many weeks of history), the rate.
export function growthRates(rs, { riskPct, perWeek, rateWeeks = null, B = 2000, seed = 93 } = {}) {
  if (rs.length < 2 || !(perWeek > 0)) return null;
  const at = (g, rate) => {
    if (g === -Infinity) return { perTrade: -100, week: -100, month: -100, year: -100, doubleWeeks: Infinity };
    const gw = g * rate;
    return { perTrade: Math.expm1(g) * 100, week: Math.expm1(gw) * 100, month: Math.expm1(gw * 52 / 12) * 100,
      year: Math.expm1(gw * 52) * 100, doubleWeeks: gw > 0 ? Math.LN2 / gw : Infinity };
  };
  const g = growthPerTrade(rs, riskPct);
  const point = at(g, perWeek);
  const r = rng(seed), keys = ['perTrade', 'week', 'month', 'year'], draws = Object.fromEntries(keys.map(k => [k, []])), dbl = [];
  for (let b = 0; b < B; b++) {
    const gb = growthPerTrade(resample(r, rs), riskPct);
    const rate = rateWeeks > 0 ? poisson(r, perWeek * rateWeeks) / rateWeeks : perWeek;
    const x = at(gb, rate);
    keys.forEach(k => draws[k].push(x[k]));
    dbl.push(x.doubleWeeks);
  }
  const range = a => [quantile(a, 0.025), quantile(a, 0.975)];
  const ranges = Object.fromEntries(keys.map(k => [k, range(draws[k])]));
  ranges.doubleWeeks = range(dbl);
  return { g, ...point, ranges, pGrowth: draws.year.filter(v => v > 0).length / B * 100 };
}

// ---------- forward projection ----------
export const HORIZONS = [
  { key: 'week', label: '1 week', days: 7 }, { key: 'month', label: '1 month', days: 30 }, { key: 'quarter', label: '3 months', days: 91 },
  { key: 'half', label: '6 months', days: 182 }, { key: 'year', label: '1 year', days: 365 },
];

// Day-by-day simulation over `days` (weekends have no trades). Each weekday draws Poisson(rate / 5) trades, each
// multiplying the account by (1 + f·r) with r drawn from the decisions. With edgeUncertainty every run first redraws
// a plausible edge (a bootstrap resample of the decisions) and, when rateWeeks is given, a plausible rate, so the
// spread includes not knowing the edge, not only the luck of the order.
export function projectGrowth(rs, { riskPct, perWeek, rateWeeks = null, days = 365, sims = 2000, edgeUncertainty = true, seed = 95 } = {}) {
  if (rs.length < 5 || !(perWeek > 0)) return null;
  const f = riskPct / 100, r = rng(seed);
  const monthEnds = Array.from({ length: 12 }, (_, i) => Math.round((i + 1) * days / 12));
  const marks = [...new Set([...HORIZONS.map(h => h.days), ...monthEnds])].filter(d => d <= days).sort((a, b) => a - b);
  const at = new Map(marks.map(d => [d, new Float64Array(sims)]));
  const doubleDay = new Float64Array(sims).fill(Infinity);
  for (let s = 0; s < sims; s++) {
    const pool = edgeUncertainty ? resample(r, rs) : rs;
    const rate = edgeUncertainty && rateWeeks > 0 ? poisson(r, perWeek * rateWeeks) / rateWeeks : perWeek;
    const lam = rate / 5, n = pool.length;
    let eq = 1, mi = 0;
    for (let day = 1; day <= days; day++) {
      if ((day - 1) % 7 < 5) {
        for (let k = poisson(r, lam); k > 0; k--) eq *= Math.max(0, 1 + f * pool[(r() * n) | 0]);
        if (eq >= 2 && doubleDay[s] === Infinity) doubleDay[s] = day;
      }
      if (day === marks[mi]) { at.get(day)[s] = eq; mi++; }
    }
  }
  const qs = a => ({ p5: quantile(a, 0.05), p25: quantile(a, 0.25), p50: quantile(a, 0.5), p75: quantile(a, 0.75), p95: quantile(a, 0.95) });
  const asPct = q => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, (v - 1) * 100]));
  const year = at.get(days);
  const dbl = Array.from(doubleDay);
  return {
    sims, days, perWeek, edgeUncertainty, n: rs.length,
    fan: monthEnds.map((d, i) => ({ month: i + 1, ...qs(at.get(d)) })),
    horizons: HORIZONS.filter(h => h.days <= days).map(h => {
      const a = at.get(h.days);
      return { ...h, ...asPct(qs(a)), up: Array.from(a).filter(v => v > 1).length / sims * 100 };
    }),
    pDouble: dbl.filter(Number.isFinite).length / sims * 100,
    medianDoubleDays: quantile(dbl, 0.5),
    pDown10: Array.from(year).filter(v => v < 0.9).length / sims * 100,
  };
}

// ---------- each account's real money ----------
// Closed fills per account and period: dollar P/L, and % = each fill's P/L against the balance when it was entered,
// compounded, so deposits and withdrawals don't distort it. Newest period first.
export function accountPeriodReturns(fills, { period = 'month' } = {}) {
  const rows = new Map();
  for (const t of fills) {
    if (t.status !== 'closed' || !Number.isFinite(t.net_pnl) || !Number.isFinite(t.close_time)) continue;
    const s = periodStart(t.close_time, period);
    if (!rows.has(s)) rows.set(s, { start: s, key: periodKey(s, period), byAccount: {} });
    const cell = rows.get(s).byAccount[t.account_id] ||= { n: 0, pnl: 0, eq: 1, noBalance: 0 };
    cell.n++;
    cell.pnl += t.net_pnl;
    if (t.balance_at_entry > 0) cell.eq *= Math.max(0, 1 + t.net_pnl / t.balance_at_entry);
    else cell.noBalance++;
  }
  return [...rows.values()].sort((a, b) => b.start - a.start).map(row => ({ ...row,
    byAccount: Object.fromEntries(Object.entries(row.byAccount).map(([id, c]) => [id, { n: c.n, pnl: c.pnl, pct: c.noBalance === c.n ? null : (c.eq - 1) * 100 }])) }));
}
