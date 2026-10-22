import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rng } from '../shared/stats.js';
import { lundbergExponent, ruinEver, riskOfRuin, ruinByRisk, riskTable, replayMaxDD, stopOutsTo, defaultHorizon, horizonPresets } from '../shared/ruin.js';

// 42% winners of about +2.5R, the rest stop-outs just past −1R (commission): a clear positive edge
const edge = (n = 260, seed = 5) => { const r = rng(seed); return Array.from({ length: n }, () => (r() < 0.42 ? 2 + r() : -1 - r() * 0.1)); };
const losing = (n = 200, seed = 6) => { const r = rng(seed); return Array.from({ length: n }, () => (r() < 0.2 ? 1.5 : -1)); };

test('Lundberg exponent solves mean((1 + f·r)^−γ) = 1, and is 0 without positive growth', () => {
  const rs = edge();
  for (const riskPct of [0.25, 1, 3]) {
    const g = lundbergExponent(rs, riskPct);
    const v = rs.reduce((a, r) => a + (1 + riskPct / 100 * r) ** -g, 0) / rs.length;
    assert.ok(g > 0 && Math.abs(v - 1) < 1e-9, `γ at ${riskPct}%`);
  }
  assert.ok(lundbergExponent(rs, 0.5) > lundbergExponent(rs, 2), 'more risk, smaller exponent, more ruin');
  assert.equal(lundbergExponent(losing(), 1), 0);
  assert.equal(lundbergExponent([1, 2, 0.5, 1, 3], 1), Infinity, 'no losing trade');
  assert.equal(lundbergExponent([-1.2, 3, 3, 3, 3], 90), 0, 'one stop-out at this size empties the account');
});

test('long-run bound sits at or just above a long simulation, and is close for small risk', () => {
  const rs = edge();
  for (const riskPct of [1, 2]) {
    const bound = 0.9 ** lundbergExponent(rs, riskPct) * 100;
    const r = rng(9); let hits = 0; const S = 3000;
    for (let s = 0; s < S; s++) {
      let eq = 1;
      for (let k = 0; k < 20000; k++) { eq *= 1 + riskPct / 100 * rs[(r() * rs.length) | 0]; if (eq <= 0.9) { hits++; break; } if (eq > 50) break; }
    }
    const sim = hits / S * 100, se = Math.sqrt(sim * (100 - sim) / S);
    assert.ok(sim <= bound + 3 * se, `${riskPct}%: simulated ${sim.toFixed(2)}% within the bound ${bound.toFixed(2)}%`);
    assert.ok(bound - sim < Math.max(4, 0.2 * bound), `${riskPct}%: bound stays close`);
  }
});

test('ruin ever: certain for a losing edge, small for a strong one, with a range around the point', () => {
  const bad = ruinEver(losing(), { riskPct: 1, ruinPct: 10 });
  assert.ok(bad.p > 99 && bad.shrinking > 99);
  const good = ruinEver(edge(), { riskPct: 0.5, ruinPct: 10 });
  assert.ok(good.p < 5 && good.shrinking === 0);
  assert.ok(good.range[0] <= good.p && good.p <= good.range[1]);
  assert.ok(good.growthRange[0] <= good.growth && good.growth <= good.growthRange[1]);
});

test('risk of ruin: chances fall with depth, ruin is never likelier than the same drawdown, ranges hold the point', () => {
  const rs = edge();
  const res = riskOfRuin(rs, { riskPct: 1, ruinPct: 12, horizon: 200 });
  assert.equal(res.n, 260);
  assert.ok(res.rows.some(x => x.level === 12), 'the ruin level gets its own row');
  for (let i = 0; i < res.rows.length; i++) {
    const x = res.rows[i];
    assert.ok(x.belowStart.p <= x.fromHigh.p + 1e-9, `${x.level}%: the start is a high, so falling below it is a drawdown too`);
    for (const c of [x.fromHigh, x.belowStart]) assert.ok(c.range[0] <= c.p + 1e-9 && c.p <= c.range[1] + 1e-9);
    if (i) assert.ok(x.fromHigh.p <= res.rows[i - 1].fromHigh.p && x.belowStart.p <= res.rows[i - 1].belowStart.p, 'deeper is rarer');
  }
  assert.deepEqual(res.ruin, res.rows.find(x => x.level === 12).belowStart);
  assert.ok(res.ruin.p <= res.ever.p + 2, 'within a horizon is at most the long-run chance (simulation noise aside)');
  const m = res.maxDD;
  assert.ok(m.median.value <= m.p75.value && m.p75.value <= m.p95.value && m.p95.value <= m.p99.value);
  assert.ok(m.median.range[0] <= m.median.value && m.median.value <= m.median.range[1]);
  assert.ok(res.curve.every((c, i) => c.lo <= c.fromHigh + 1e-9 && c.fromHigh <= c.hi + 1e-9 && c.belowStart <= c.fromHigh + 1e-9 && (!i || c.fromHigh <= res.curve[i - 1].fromHigh)));
  assert.deepEqual(riskOfRuin(rs, { riskPct: 1, ruinPct: 12, horizon: 200 }).ruin, res.ruin, 'seeded: same data, same numbers');
});

test('risk of ruin grows with risk per trade and with the horizon', () => {
  const rs = edge();
  const at = (riskPct, horizon) => riskOfRuin(rs, { riskPct, ruinPct: 10, horizon }).ruin.p;
  assert.ok(at(0.5, 250) < at(1, 250) && at(1, 250) < at(2, 250));
  assert.ok(at(1, 50) < at(1, 500));
  const curve = ruinByRisk(rs, { risks: [0.25, 1, 2, 4], ruinPct: 10, horizon: 250 });
  assert.ok(curve[0].within < curve[1].within && curve[1].within < curve[3].within);
  assert.ok(curve.every((x, i) => !i || x.ever >= curve[i - 1].ever));
  assert.equal(riskOfRuin(rs.slice(0, 4), { riskPct: 1 }), null, 'needs 5 decisions');
});

test('certain arithmetic: stop-outs in a row, gain to recover, and the replayed history', () => {
  assert.equal(stopOutsTo(10, 1), 11, '0.99^10 is still above 0.9, 0.99^11 is below');
  assert.equal(stopOutsTo(19, 10), 2, 'two 10% losses are exactly 19%');
  assert.equal(stopOutsTo(10, 0.25), 43);
  const res = riskOfRuin(edge(), { riskPct: 1, ruinPct: 10, horizon: 100 });
  const r50 = res.rows.find(x => x.level === 50), r20 = res.rows.find(x => x.level === 20);
  assert.ok(Math.abs(r50.gainToRecover - 100) < 1e-9 && Math.abs(r20.gainToRecover - 25) < 1e-9);
  assert.ok(r20.recoverDecisions > 0 && r20.recoverRange[0] <= r20.recoverDecisions && r20.recoverDecisions <= r20.recoverRange[1]);
  assert.ok(Math.abs(replayMaxDD([-1, -1, 2, -1], 1) - (1 - 0.99 * 0.99)) < 1e-12);
  assert.ok(Math.abs(replayMaxDD([2, -1, -1, 3], 1) - (1 - 0.99 * 0.99)) < 1e-12, 'measured from the high, not the start');
});

test('risk table: rows in risk order, ruin rising with risk, the chosen row is the full result', () => {
  const rs = edge();
  const chosen = riskOfRuin(rs, { riskPct: 0.75, ruinPct: 10, horizon: 220 });
  const rows = riskTable(rs, { risks: [0.25, 0.5, 0.75, 1, 1.5, 2, 3], ruinPct: 10, horizon: 220, chosen });
  assert.deepEqual(rows.map(x => x.riskPct), [0.25, 0.5, 0.75, 1, 1.5, 2, 3]);
  assert.deepEqual(rows[2].ruin, chosen.ruin, 'the chosen risk matches the short answer exactly');
  const light = rows.filter((_, i) => i !== 2);
  assert.ok(light.every((x, i) => !i || (x.ruin.p >= light[i - 1].ruin.p && x.badDD.value >= light[i - 1].badDD.value)), 'shared draws keep the rows in order');
  assert.ok(rows.every(x => x.ruin.range[0] <= x.ruin.p && x.ruin.p <= x.ruin.range[1] && x.typicalDD.value <= x.badDD.value));
  assert.equal(rows[0].stopOuts, stopOutsTo(10, 0.25));
});

test('look-ahead presets follow the pace, and one year is the default horizon', () => {
  const p = horizonPresets(4.2);
  assert.deepEqual(p.map(x => x.label), ['3 months', '6 months', '1 year', '2 years']);
  assert.deepEqual(p.map(x => x.trades), [50, 110, 220, 440]);
  assert.equal(p[2].trades, defaultHorizon(4.2));
  assert.deepEqual(horizonPresets(NaN).map(x => x.trades), [50, 100, 250, 500]);
  assert.equal(defaultHorizon(NaN), 250);
  assert.equal(horizonPresets(0.2)[0].trades, 10, 'never fewer than 10 trades');
});
