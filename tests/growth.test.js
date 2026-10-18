import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rng } from '../shared/stats.js';
import { periodStart, periodKey, periodReturns, periodSummary, tradeFrequency, growthRates, projectGrowth, accountPeriodReturns } from '../shared/growth.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();   // local time, like the app
const edge = (n, seed = 5, win = 0.5, rr = 2) => { const r = rng(seed); return Array.from({ length: n }, () => (r() < win ? rr : -1)); };

test('periods: weeks start on Monday, months and years at their first day (local time)', () => {
  assert.equal(periodKey(at(2026, 10, 18), 'week'), '2026-10-12', 'a Sunday belongs to the week that began on Monday');
  assert.equal(periodKey(at(2026, 10, 12, 0), 'week'), '2026-10-12');
  assert.equal(periodKey(at(2026, 10, 11, 23), 'week'), '2026-10-05');
  assert.equal(periodKey(at(2026, 10, 31, 23), 'month'), '2026-10');
  assert.equal(periodKey(at(2026, 11, 1, 0), 'month'), '2026-11');
  assert.equal(periodKey(at(2026, 12, 31), 'year'), '2026');
  assert.equal(new Date(periodStart(at(2026, 3, 18), 'month')).getDate(), 1);
});

test('period returns compound each period at the chosen risk and keep empty periods', () => {
  const decs = [
    { r: 2, close_time: at(2026, 8, 3) }, { r: -1, close_time: at(2026, 8, 20) },
    { r: 1, close_time: at(2026, 10, 2) },                       // September has no trades
    { r: null, close_time: at(2026, 10, 3) },                    // no R: left out
  ];
  const rows = periodReturns(decs, { riskPct: 1, period: 'month' });
  assert.deepEqual(rows.map(r => [r.key, r.n]), [['2026-08', 2], ['2026-09', 0], ['2026-10', 1]]);
  assert.ok(Math.abs(rows[0].pct - ((1.02 * 0.99 - 1) * 100)) < 1e-9);
  assert.equal(rows[1].pct, 0);
  assert.equal(rows[0].sumR, 1);
  assert.deepEqual([rows[0].best, rows[0].worst], [2, -1]);
});

test('period summary: averages need enough periods', () => {
  const rows = [1, -2, 3, 0.5].map((pct, i) => ({ key: String(i), pct }));
  const s = periodSummary(rows, { minN: 30 });
  assert.equal(s.insufficient, true);
  assert.equal(s.up, 3);
  assert.equal(s.best.pct, 3);
  assert.equal(s.worst.pct, -2);
  assert.ok(s.meanRange[0] <= s.mean && s.mean <= s.meanRange[1]);
  assert.equal(periodSummary(Array.from({ length: 30 }, () => ({ pct: 1 })), { minN: 30 }).insufficient, false);
});

test('trade frequency: decisions per week since the first one, with a range around it', () => {
  const t0 = at(2026, 9, 1);
  const decs = Array.from({ length: 40 }, (_, i) => ({ open_time: t0 + i * 3600000 * 24 }));
  const f = tradeFrequency(decs, { now: t0 + 28 * 86400000 * 1.0 + 12 * 86400000 });
  assert.ok(Math.abs(f.weeks - 40 / 7) < 1e-9);
  assert.ok(Math.abs(f.perWeek - 7) < 1e-9);
  assert.ok(f.range[0] < 7 && f.range[1] > 7);
  assert.equal(tradeFrequency([{ open_time: t0 }], { now: t0 }).weeks, 1, 'at least one week');
});

test('growth rates: a real edge compounds, doubling time follows the log growth', () => {
  const rs = edge(400);                                         // ~+0.5R a trade
  const g = growthRates(rs, { riskPct: 1, perWeek: 10 });
  assert.ok(g.year > 0 && g.ranges.year[0] < g.year && g.year < g.ranges.year[1]);
  assert.ok(Math.abs(g.doubleWeeks - Math.LN2 / (g.g * 10)) < 1e-9);
  assert.ok(Math.abs(g.month - (Math.expm1(g.g * 10 * 52 / 12) * 100)) < 1e-9);
  const lose = growthRates(rs.map(r => -Math.abs(r)), { riskPct: 1, perWeek: 10 });
  assert.equal(lose.doubleWeeks, Infinity, 'a losing edge never doubles');
  assert.ok(lose.year < 0);
  const withRate = growthRates(rs, { riskPct: 1, perWeek: 10, rateWeeks: 4 });
  assert.ok(withRate.ranges.year[1] - withRate.ranges.year[0] > g.ranges.year[1] - g.ranges.year[0], 'an uncertain rate widens the range');
});

test('projection: repeatable, tracks the growth rate, and wider when the edge itself is uncertain', () => {
  const rs = edge(60);
  const p = projectGrowth(rs, { riskPct: 0.5, perWeek: 10, sims: 800, seed: 3 });
  const again = projectGrowth(rs, { riskPct: 0.5, perWeek: 10, sims: 800, seed: 3 });
  assert.deepEqual(p.horizons, again.horizons, 'same seed, same result');
  assert.equal(p.fan.length, 12);
  const year = p.horizons.find(h => h.key === 'year');
  assert.ok(year.p5 < year.p50 && year.p50 < year.p95);
  const g = growthRates(rs, { riskPct: 0.5, perWeek: 10 });
  assert.ok(Math.abs(year.p50 - g.year) < Math.max(10, Math.abs(g.year) * 0.35), `median ${year.p50} vs growth ${g.year}`);
  const fixed = projectGrowth(rs, { riskPct: 0.5, perWeek: 10, sims: 800, seed: 3, edgeUncertainty: false });
  const fy = fixed.horizons.find(h => h.key === 'year');
  assert.ok(year.p95 - year.p5 > fy.p95 - fy.p5, 'edge uncertainty widens the 90% range');
  assert.ok(p.pDouble >= 0 && p.pDouble <= 100 && p.pDown10 >= 0 && p.pDown10 <= 100);
});

test('each account: real % from the balance at entry, so a deposit does not count as a gain', () => {
  const fills = [
    { account_id: 1, status: 'closed', net_pnl: 100, balance_at_entry: 10000, close_time: at(2026, 10, 2) },
    { account_id: 1, status: 'closed', net_pnl: -50, balance_at_entry: 20000, close_time: at(2026, 10, 9) },   // after a $10k deposit
    { account_id: 2, status: 'closed', net_pnl: 30, balance_at_entry: null, close_time: at(2026, 10, 9) },
    { account_id: 1, status: 'open', net_pnl: null, close_time: null },
  ];
  const [oct] = accountPeriodReturns(fills, { period: 'month' });
  assert.equal(oct.key, '2026-10');
  assert.equal(oct.byAccount[1].pnl, 50);
  assert.ok(Math.abs(oct.byAccount[1].pct - ((1.01 * 0.9975 - 1) * 100)) < 1e-9);
  assert.equal(oct.byAccount[2].pct, null, 'no balance recorded: no %');
});
