// The Monte Carlo path metrics explained one by one: what each measures, rule-of-thumb zones, and how the
// simulated runs spread across them. The zones are conventions for reading the numbers, not statistical tests.
import { quantile } from './stats.js';

const f2 = v => (Number.isFinite(v) ? v.toFixed(2) : v > 0 ? '∞' : '−∞');
const f1 = v => (Number.isFinite(v) ? v.toFixed(1) : v > 0 ? '∞' : '−∞');
const pct1 = v => (Number.isFinite(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '%' : '∞');
const fall1 = v => (Number.isFinite(v) ? (v > 0 ? '−' : '') + v.toFixed(1) + '%' : '∞');
const trades0 = v => Math.round(v) + '';

// zones: ascending upper bounds; zone i covers [previous `to`, `to`). tone: pos | mid | warn | neg | none.
export const MC_METRICS = [
  { key: 'stability', label: 'Stability', sub: 'R² of the log equity curve', fmt: f2, floor: -1, ceil: 1,
    what: 'How close the equity curve is to a straight rising line. 1 = a steady climb, 0 = no direction (just noise), negative = a steady decline.',
    zones: [{ to: 0, label: 'Falling', tone: 'neg' }, { to: 0.5, label: 'Choppy', tone: 'warn' }, { to: 0.8, label: 'Moderate', tone: 'mid' }, { to: Infinity, label: 'Smooth', tone: 'pos' }] },
  { key: 'retDD', label: 'Return ÷ max drawdown', sub: 'recovery factor of the run', fmt: f2,
    what: 'What the run made for each unit of its deepest fall. Above 1, it earned more than its worst dip cost; below 0, it ended at a loss.',
    zones: [{ to: 0, label: 'Losing', tone: 'neg' }, { to: 1, label: 'Weak', tone: 'warn' }, { to: 3, label: 'Decent', tone: 'mid' }, { to: Infinity, label: 'Strong', tone: 'pos' }] },
  { key: 'maxDD', label: 'Max drawdown', sub: 'deepest fall from a high', fmt: fall1, scale: 100, percent: true, floor: 0, lowerIsBetter: true,
    what: 'The biggest fall from a high point to a later low, as a % of the account at that high.',
    zones: [{ to: 5, label: 'Mild', tone: 'pos' }, { to: 10, label: 'Moderate', tone: 'mid' }, { to: 20, label: 'Deep', tone: 'warn' }, { to: Infinity, label: 'Severe', tone: 'neg' }] },
  { key: 'ulcer', label: 'Ulcer index', sub: 'depth × length of drawdowns', fmt: f1, floor: 0, lowerIsBetter: true,
    what: 'How far below its last high the account sits, on average across the run (root-mean-square %). Long, deep drawdowns score high; short, shallow dips score low.',
    zones: [{ to: 2, label: 'Mild', tone: 'pos' }, { to: 5, label: 'Moderate', tone: 'mid' }, { to: 10, label: 'Painful', tone: 'warn' }, { to: Infinity, label: 'Severe', tone: 'neg' }] },
  { key: 'sharpe', label: 'Sharpe per trade', sub: 'average result ÷ its spread', fmt: f2,
    what: 'The average trade result divided by how much results vary from trade to trade. Per trade, not per year, so the numbers are small.',
    zones: [{ to: 0, label: 'Negative', tone: 'neg' }, { to: 0.1, label: 'Weak', tone: 'warn' }, { to: 0.2, label: 'Decent', tone: 'mid' }, { to: Infinity, label: 'Strong', tone: 'pos' }] },
  { key: 'sortino', label: 'Sortino per trade', sub: 'only losses count as risk', fmt: f2,
    what: 'Like Sharpe, but only losing trades count as risk, so big winners are not penalised.',
    zones: [{ to: 0, label: 'Negative', tone: 'neg' }, { to: 0.15, label: 'Weak', tone: 'warn' }, { to: 0.3, label: 'Decent', tone: 'mid' }, { to: Infinity, label: 'Strong', tone: 'pos' }] },
  { key: 'totalRet', label: 'Total return', sub: 'over the whole run, compounded', fmt: pct1, percent: true,
    what: 'Where the account ends after all the trades in the run, with each trade sized as a % of the account at the time.',
    zones: [{ to: 0, label: 'Loss', tone: 'neg' }, { to: Infinity, label: 'Gain', tone: 'pos' }] },
  { key: 'maxLossRun', label: 'Longest losing streak', sub: 'losses in a row', fmt: trades0, floor: 0, unit: 'trades',
    what: 'The most losing trades in a row in the run. Not good or bad in itself: it is the streak your rules and nerves have to survive.',
    zones: [{ to: Infinity, label: '', tone: 'none' }] },
  { key: 'maxUnder', label: 'Longest time underwater', sub: 'trades without a new high', fmt: trades0, floor: 0, ceilIsTrades: true, unit: 'trades',
    what: 'The longest stretch of trades the account spends below its previous high before setting a new one.',
    zones: trades => [{ to: trades * 0.25, label: 'Short', tone: 'pos' }, { to: trades * 0.5, label: 'Long', tone: 'warn' }, { to: Infinity, label: 'Very long', tone: 'neg' }] },
];

// Spread of one metric across the simulated runs: percentiles (finite values only) and the share of runs in each zone.
export function summarizeMetric(values, spec, { trades } = {}) {
  const v = values.map(x => (spec.scale ? x * spec.scale : x)).filter(x => !Number.isNaN(x));
  const fin = v.filter(Number.isFinite);
  const q = p => (fin.length ? quantile(fin, p) : NaN);
  const zoneDefs = typeof spec.zones === 'function' ? spec.zones(trades) : spec.zones;
  let from = -Infinity;
  const zones = zoneDefs.map(z => {
    const share = v.length ? v.filter(x => x >= from && (x < z.to || z.to === Infinity)).length / v.length * 100 : NaN;
    const out = { ...z, from, share };
    from = z.to;
    return out;
  });
  const p50 = q(0.5);
  return {
    n: v.length, p5: q(0.05), p25: q(0.25), p50, p75: q(0.75), p95: q(0.95),
    min: fin.length ? Math.min(...fin) : NaN, max: fin.length ? Math.max(...fin) : NaN,
    zones, medianZone: zones.find(z => p50 >= z.from && p50 < z.to) || null,
  };
}

// Scale for drawing the metric: the runs' full spread and every finite zone boundary, with a little room at the
// ends, inside the metric's natural limits (R² within ±1, counts and falls from 0, time underwater up to the run).
export function metricDomain(s, spec, { trades } = {}) {
  const bounds = s.zones.map(z => z.to).filter(Number.isFinite);
  const pts = [s.min, s.max, ...bounds].filter(Number.isFinite);
  let lo = pts.length ? Math.min(...pts) : 0, hi = pts.length ? Math.max(...pts) : 1;
  if (!(hi > lo)) hi = lo + 1;
  const pad = (hi - lo) * 0.04;
  lo -= pad; hi += pad;
  const ceil = spec.ceilIsTrades && trades ? trades : spec.ceil;
  if (spec.floor != null) lo = Math.max(spec.floor, lo);
  if (spec.floor === 0) lo = 0;
  if (ceil != null) hi = Math.min(ceil, hi);
  return [lo, hi];
}
