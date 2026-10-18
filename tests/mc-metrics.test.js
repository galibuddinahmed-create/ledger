import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monteCarlo, rng } from '../shared/stats.js';
import { MC_METRICS, summarizeMetric, metricDomain } from '../shared/mc-metrics.js';

const spec = key => MC_METRICS.find(m => m.key === key);

test('every path metric comes back for every run', () => {
  const r = rng(3), rs = [];
  for (let i = 0; i < 60; i++) rs.push(r() < 0.45 ? 2 : -1);
  const mc = monteCarlo(rs, { riskPct: 0.5, trades: 100, sims: 300 });
  for (const m of MC_METRICS) {
    assert.equal(mc.values[m.key].length, 300, m.key);
    const s = summarizeMetric(mc.values[m.key], m, { trades: 100 });
    assert.ok(s.p5 <= s.p25 && s.p25 <= s.p50 && s.p50 <= s.p75 && s.p75 <= s.p95, m.key + ' percentiles in order');
    assert.ok(Math.abs(s.zones.reduce((a, z) => a + z.share, 0) - 100) < 1e-9, m.key + ' zone shares add up to 100%');
    const [lo, hi] = metricDomain(s, m);
    assert.ok(lo <= s.min && hi >= s.max, m.key + ' the scale holds every run');
  }
});

test('zones, scaling and the median zone', () => {
  const s = summarizeMetric([-0.5, 0.2, 0.3, 0.6, 0.9], spec('stability'));
  assert.deepEqual(s.zones.map(z => Math.round(z.share)), [20, 40, 20, 20]);
  assert.equal(s.medianZone.label, 'Choppy');

  const dd = summarizeMetric([0.03, 0.04, 0.12, 0.25], spec('maxDD'));
  assert.ok(Math.abs(dd.p50 - 8) < 1e-9, 'drawdowns are shown in %');
  assert.deepEqual(dd.zones.map(z => z.share), [50, 0, 25, 25]);
  assert.equal(metricDomain(dd, spec('maxDD'))[0], 0, 'a fall starts at 0%');
});

test('a run with no drawdown counts in the top zone but not in the percentiles', () => {
  const s = summarizeMetric([0.5, 2, 4, Infinity], spec('retDD'));
  assert.equal(s.zones.at(-1).share, 50);
  assert.equal(s.max, 4);
  assert.ok(Number.isFinite(s.p95));
});

test('time underwater is judged against the run length', () => {
  const s = summarizeMetric([10, 30, 60, 80], spec('maxUnder'), { trades: 100 });
  assert.deepEqual(s.zones.map(z => [z.label, z.share]), [['Short', 25], ['Long', 25], ['Very long', 50]]);
});
