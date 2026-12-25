// Risk of ruin and risk of drawdown at a fixed risk per trade (spec 2.2). Every decision risks the same % of the
// balance at the time, so the account never reaches zero: "ruin" is falling a chosen share below the balance you
// start from, and a drawdown is a fall from the highest balance so far (the start counts as a high).
// Every simulated path first redraws a plausible edge (a bootstrap resample of the decisions), so each chance comes
// with a 90% range across plausible edges, not only the luck of the order. Trades are taken one at a time.
import { rng, mean, quantile } from './stats.js';

export const DD_LEVELS = [5, 10, 15, 20, 25, 30, 40, 50];

// Decisions in `weeks` at the history's pace, to the nearest 10 (10 to 5,000).
const tradesIn = (perWeek, weeks) => Math.min(5000, Math.max(10, Math.round(perWeek * weeks / 10) * 10));

// Default horizon: one year of decisions at the history's pace, or 250 when the pace is unknown.
export const defaultHorizon = perWeek => (perWeek > 0 ? tradesIn(perWeek, 52) : 250);

// Look-ahead choices for the page: 3, 6, 12 and 24 months at the history's pace, or plain trade counts without one.
export const horizonPresets = perWeek => (perWeek > 0
  ? [['3 months', 13], ['6 months', 26], ['1 year', 52], ['2 years', 104]].map(([label, w]) => ({ label, trades: tradesIn(perWeek, w) }))
  : [50, 100, 250, 500].map(t => ({ label: `${t} trades`, trades: t })));

const resample = (r, rs) => { const n = rs.length, out = new Float64Array(n); for (let i = 0; i < n; i++) out[i] = rs[(r() * n) | 0]; return out; };
// 90% range across plausible edges, widened to hold the average when that sits outside it (a rare event whose
// average comes from the few weakest edges, while most give almost nothing)
const range90 = (a, p = NaN) => { const lo = quantile(a, 0.05), hi = quantile(a, 0.95); return Number.isFinite(p) ? [Math.min(lo, p), Math.max(hi, p)] : [lo, hi]; };

// Log growth of each decision at fraction f: ln(1 + f·r). null when one trade at this size would wipe the account out.
function logGrowth(rs, f) {
  const xs = new Float64Array(rs.length);
  for (let i = 0; i < rs.length; i++) { const v = 1 + f * rs[i]; if (v <= 0) return null; xs[i] = Math.log(v); }
  return xs;
}

// Lundberg exponent: the γ > 0 with mean((1 + f·r)^−γ) = 1. By Lundberg's inequality, with independent trades the
// chance of ever falling to (1 − L) × the starting balance is at most (1 − L)^γ, and close to it when each trade is
// small next to L. 0 when the average log growth is not positive (the account drifts down, so every level is
// reached eventually); Infinity when no trade loses.
export function lundbergExponent(rs, riskPct) {
  const xs = logGrowth(rs, riskPct / 100);
  if (!xs || !xs.length) return 0;
  const n = xs.length, m = mean(xs);
  if (!(m > 0)) return 0;
  if (Math.min(...xs) >= 0) return Infinity;
  // log of mean(exp(−γx)): convex, 0 at γ = 0 and at the root, computed with the largest term factored out
  const phi = g => {
    let c = -Infinity; for (let i = 0; i < n; i++) if (-g * xs[i] > c) c = -g * xs[i];
    let s = 0, d = 0;
    for (let i = 0; i < n; i++) { const e = Math.exp(-g * xs[i] - c); s += e; d -= xs[i] * e; }
    return [c + Math.log(s / n), d / s];
  };
  // start from the normal approximation 2·mean/variance, move right of the root, then Newton: on a convex
  // function the steps from the right fall monotonically onto the root
  let v = 0; for (let i = 0; i < n; i++) v += (xs[i] - m) ** 2;
  let g = v > 0 ? 2 * m / (v / n) : 1;
  for (let k = 0; k < 200 && phi(g)[0] <= 0; k++) g *= 2;
  for (let k = 0; k < 100; k++) {
    const [val, slope] = phi(g);
    const next = g - val / slope;
    if (!(next > 0) || !Number.isFinite(next)) break;
    if (Math.abs(next - g) <= 1e-12 * g) { g = next; break; }
    g = next;
  }
  return g;
}

const everFrom = (g, lnKeep) => (g === Infinity ? 0 : g === 0 ? 1 : Math.exp(g * lnKeep));

// Long-run risk of ruin: the chance of ever falling ruinPct below the starting balance if this risk per trade were kept
// indefinitely. Each of B resampled edges gives its own bound; the point is their average, so an edge that might be
// zero or negative (ruin certain, eventually) counts in proportion to how plausible it is. Also returns the mean log
// growth per decision of each resample, for the time a recovery takes.
export function ruinEver(rs, { riskPct, ruinPct = 10, B = 1000, seed = 103 } = {}) {
  if (rs.length < 5 || !(riskPct > 0)) return null;
  const lnKeep = Math.log(1 - Math.min(ruinPct, 99.9) / 100), r = rng(seed), f = riskPct / 100;
  const ps = new Float64Array(B), gs = new Float64Array(B);
  let shrinking = 0;
  for (let b = 0; b < B; b++) {
    const s = resample(r, rs), xs = logGrowth(s, f);
    gs[b] = xs ? mean(xs) : -Infinity;
    if (!(gs[b] > 0)) shrinking++;
    ps[b] = everFrom(lundbergExponent(s, riskPct), lnKeep);
  }
  const xs = logGrowth(rs, f), p = mean(ps), growth = xs ? mean(xs) : -Infinity;
  return { p: p * 100, range: range90(ps, p).map(v => v * 100), history: everFrom(lundbergExponent(rs, riskPct), lnKeep) * 100,
    shrinking: shrinking / B * 100, growth, growthRange: range90(Array.from(gs).map(v => (Number.isFinite(v) ? v : -1)), Number.isFinite(growth) ? growth : -1) };
}

// count of values ≥ v in a sorted array
function atLeast(s, v) { let lo = 0, hi = s.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (s[mid] < v) lo = mid + 1; else hi = mid; } return s.length - lo; }

// Chance (in %) that a path reaches `v`: the average over plausible edges and its 90% range across them.
function chance(segs, v) {
  const per = segs.map(s => atLeast(s, v - 1e-12) / s.length), p = mean(per);
  return { p: p * 100, range: range90(per, p).map(x => x * 100) };
}

// `edges` plausible edges × `paths` paths of `horizon` trades each. A path records its deepest fall from a high and its
// lowest point below the start, both as fractions; the arrays come back sorted per edge.
function simulate(rs, { f, horizon, edges, paths, seed }) {
  const r = rng(seed), n = rs.length, dd = [], low = [];
  for (let e = 0; e < edges; e++) {
    const pool = resample(r, rs), d = new Float64Array(paths), l = new Float64Array(paths);
    for (let p = 0; p < paths; p++) {
      let eq = 1, peak = 1, maxDD = 0, minEq = 1;
      for (let t = 0; t < horizon; t++) {
        eq *= 1 + f * pool[(r() * n) | 0];
        if (eq <= 0) { maxDD = 1; minEq = 0; break; }
        if (eq > peak) peak = eq;
        else { const x = 1 - eq / peak; if (x > maxDD) maxDD = x; if (eq < minEq) minEq = eq; }
      }
      d[p] = maxDD; l[p] = 1 - minEq;
    }
    dd.push(d.sort()); low.push(l.sort());
  }
  return { dd, low };
}

// Deepest fall from a high when the actual decisions are replayed in order at riskPct, as a fraction.
export function replayMaxDD(rs, riskPct) {
  const f = riskPct / 100;
  let eq = 1, peak = 1, dd = 0;
  for (const x of rs) { eq = Math.max(0, eq * (1 + f * x)); if (eq > peak) peak = eq; else dd = Math.max(dd, 1 - eq / peak); }
  return dd;
}

// Full stop-outs (−1R each) in a row that take the account `levelPct` below where the run of losses began.
export const stopOutsTo = (levelPct, riskPct) => (riskPct >= 100 ? 1 : Math.ceil(Math.log(1 - levelPct / 100) / Math.log(1 - riskPct / 100) - 1e-9));

// Everything the Risk of ruin & drawdown page and the AI tool show, for one risk per trade, ruin level and horizon.
// `budget`: simulated trades in all (8 million by default, so long horizons stay quick; at least 40 paths per edge).
export function riskOfRuin(rs, { riskPct, ruinPct = 10, horizon = 250, levels = DD_LEVELS, edges = 200, budget = 8e6, everB = 1000, seed = 101 } = {}) {
  if (rs.length < 5 || !(riskPct > 0) || !(horizon >= 1)) return null;
  const paths = Math.max(40, Math.min(250, Math.round(budget / (edges * horizon))));
  const sim = simulate(rs, { f: riskPct / 100, horizon, edges, paths, seed });
  const ever = ruinEver(rs, { riskPct, ruinPct, B: everB, seed: seed + 2 });
  const toRecover = l => { const need = -Math.log(1 - l / 100); return g => (g > 0 ? need / g : Infinity); };
  const rows = [...new Set([...levels, ruinPct])].sort((a, b) => a - b).map(level => {
    const rec = toRecover(level);
    return {
      level, fromHigh: chance(sim.dd, level / 100), belowStart: chance(sim.low, level / 100),
      stopOuts: stopOutsTo(level, riskPct), gainToRecover: (1 / (1 - level / 100) - 1) * 100,
      recoverDecisions: rec(ever.growth), recoverRange: [rec(ever.growthRange[1]), rec(ever.growthRange[0])],
    };
  });
  // deepest fall within the horizon: quantiles over all paths, each with its 90% range across plausible edges
  const all = Float64Array.from(sim.dd.flatMap(a => Array.from(a))).sort();
  const q = p => { const v = quantile(all, p); return { value: v * 100, range: range90(sim.dd.map(s => quantile(s, p)), v).map(x => x * 100) }; };
  const maxDepth = Math.min(60, Math.max(10, ruinPct * 1.5, Math.ceil(quantile(all, 0.995) * 100)));
  const curve = Array.from({ length: Math.ceil(maxDepth) }, (_, i) => {
    const d = i + 1, h = chance(sim.dd, d / 100);
    return { depth: d, fromHigh: h.p, lo: h.range[0], hi: h.range[1], belowStart: chance(sim.low, d / 100).p };
  });
  return {
    n: rs.length, riskPct, ruinPct, horizon, edges, paths,
    ruin: chance(sim.low, ruinPct / 100), ruinFromHigh: chance(sim.dd, ruinPct / 100), ever,
    stopOuts: stopOutsTo(ruinPct, riskPct), rows, curve,
    maxDD: { median: q(0.5), p75: q(0.75), p95: q(0.95), p99: q(0.99) },
    historyMaxDD: replayMaxDD(rs, riskPct) * 100,
  };
}

// "What if I risk more or less?": a lighter riskOfRuin per risk level. Every row uses the same seed, so the rows
// share their random draws and stay in order; the row at `chosen.riskPct` reuses that full result unchanged.
export function riskTable(rs, { risks, ruinPct = 10, horizon = 250, chosen = null } = {}) {
  if (rs.length < 5 || !risks?.length) return null;
  return risks.map(riskPct => {
    const res = chosen && Math.abs(chosen.riskPct - riskPct) < 1e-9 ? chosen
      : riskOfRuin(rs, { riskPct, ruinPct, horizon, levels: [], edges: 100, budget: 1.5e6, everB: 200 });
    return { riskPct, ruin: res.ruin, typicalDD: res.maxDD.median, badDD: res.maxDD.p95, stopOuts: res.stopOuts };
  });
}

// Risk of ruin across risk-per-trade values, for the chart: within the horizon (simulated, the same draws for every
// risk level so the curve is smooth) and in the long run (average Lundberg bound over plausible edges).
export function ruinByRisk(rs, { risks, ruinPct = 10, horizon = 250, edges = 100, paths = 30, B = 150, seed = 105 } = {}) {
  if (rs.length < 5 || !risks?.length) return null;
  const F = risks.length, fs = risks.map(x => x / 100), keep = 1 - Math.min(ruinPct, 99.9) / 100, n = rs.length;
  const r = rng(seed), hits = new Float64Array(F), eq = new Float64Array(F), dead = new Uint8Array(F);
  for (let e = 0; e < edges; e++) {
    const pool = resample(r, rs);
    for (let p = 0; p < paths; p++) {
      eq.fill(1); dead.fill(0);
      let alive = F;
      for (let t = 0; t < horizon && alive; t++) {
        const x = pool[(r() * n) | 0];
        for (let k = 0; k < F; k++) if (!dead[k]) { eq[k] *= 1 + fs[k] * x; if (eq[k] <= keep) { dead[k] = 1; hits[k]++; alive--; } }
      }
    }
  }
  const lnKeep = Math.log(keep), r2 = rng(seed + 1), pools = Array.from({ length: B }, () => resample(r2, rs));
  return risks.map((riskPct, k) => ({
    riskPct, within: hits[k] / (edges * paths) * 100,
    ever: mean(pools.map(s => everFrom(lundbergExponent(s, riskPct), lnKeep))) * 100,
  }));
}
