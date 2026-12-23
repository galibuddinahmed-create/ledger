// Statistics engine. Pure functions, no I/O, used by both the UI and the main process.
// Every resampling routine takes a seed so the same data always gives the same numbers
// (figures don't jitter when the screen re-renders).

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const sum = a => { let s = 0; for (const v of a) s += v; return s; };
export const mean = a => (a.length ? sum(a) / a.length : NaN);
export function sd(a) {
  if (a.length < 2) return NaN;
  const m = mean(a);
  let s = 0; for (const v of a) s += (v - m) ** 2;
  const res = Math.sqrt(s / (a.length - 1));
  return res <= Math.abs(m) * 1e-12 ? 0 : res;
}
export function quantile(arr, p) {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  const pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi || s[lo] === s[hi]) return s[lo];
  if (!Number.isFinite(s[lo]) || !Number.isFinite(s[hi])) return s[lo] === -Infinity ? -Infinity : Infinity;
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const sortedQ = (s, p) => { const pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos); return s[lo] + (s[hi] - s[lo]) * (pos - lo); };
export const percentRank = (arr, v) => (arr.length ? arr.filter(x => x <= v).length / arr.length * 100 : NaN);

// Bootstrap confidence interval for the mean.
export function bootMeanCI(rs, { B = 5000, level = 0.95, seed = 7 } = {}) {
  const n = rs.length;
  if (n < 2) return [NaN, NaN];
  const r = rng(seed), ms = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    let t = 0;
    for (let i = 0; i < n; i++) t += rs[(r() * n) | 0];
    ms[b] = t / n;
  }
  ms.sort();
  const a = (1 - level) / 2;
  return [sortedQ(ms, a), sortedQ(ms, 1 - a)];
}

// Wilson score interval for a proportion, in percent.
export function wilson(k, n, z = 1.96) {
  if (!n) return [NaN, NaN];
  const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [(c - h) * 100, (c + h) * 100];
}

// Growth-optimal fraction of the account to risk per 1R: maximises mean(log(1 + f·r)).
// Returns percent. 0 when the edge is not positive.
export function kelly(rs) {
  if (rs.length < 2) return 0;
  if (mean(rs) <= 0) return 0;
  const minR = Math.min(...rs);
  if (minR >= 0) return 100;
  const fMax = -1 / minR * 0.999;
  let f = Math.min(fMax / 2, 0.05);
  for (let it = 0; it < 60; it++) {
    let g1 = 0, g2 = 0;
    for (const r of rs) { const x = 1 + f * r; g1 += r / x; g2 -= (r * r) / (x * x); }
    if (g2 === 0) break;
    let step = g1 / g2, nf = f - step;
    if (nf <= 0) nf = f / 2;
    if (nf >= fMax) nf = (f + fMax) / 2;
    if (Math.abs(nf - f) < 1e-10) { f = nf; break; }
    f = nf;
  }
  return Math.max(0, f * 100);
}

export function kellyRange(rs, { B = 2000, seed = 11 } = {}) {
  const n = rs.length;
  if (n < 5) return { point: kelly(rs), lo: 0, hi: 0 };
  const r = rng(seed), ks = new Float64Array(B), s = new Array(n);
  for (let b = 0; b < B; b++) { for (let i = 0; i < n; i++) s[i] = rs[(r() * n) | 0]; ks[b] = kelly(s); }
  ks.sort();
  return { point: kelly(rs), lo: Math.max(0, sortedQ(ks, 0.05)), hi: sortedQ(ks, 0.95) };
}

export function equityR(rs) {
  let e = 0, pk = 0, maxDD = 0; const curve = [];
  for (const r of rs) { e += r; pk = Math.max(pk, e); maxDD = Math.max(maxDD, pk - e); curve.push(e); }
  return { curve, maxDD, curDD: pk - e, total: e };
}
export function maxDDofR(rs) { let e = 0, pk = 0, dd = 0; for (const r of rs) { e += r; if (e > pk) pk = e; if (pk - e > dd) dd = pk - e; } return dd; }
export function streaks(rs) {
  let w = 0, l = 0, mw = 0, ml = 0;
  for (const r of rs) { if (r > 0) { w++; l = 0; if (w > mw) mw = w; } else { l++; w = 0; if (l > ml) ml = l; } }
  return { maxWin: mw, maxLoss: ml };
}

// Core summary in R for a list of outcomes (ordered by time).
export function summarize(rs, { seed = 7, B = 5000 } = {}) {
  const n = rs.length;
  const wins = rs.filter(r => r > 0), losses = rs.filter(r => r <= 0);
  const exp = mean(rs), s = sd(rs);
  const gw = sum(wins), gl = Math.abs(sum(losses));
  const eq = equityR(rs);
  const [eLo, eHi] = n >= 2 ? bootMeanCI(rs, { seed, B }) : [NaN, NaN];
  const [wLo, wHi] = wilson(wins.length, n);
  const avgWin = mean(wins), avgLoss = Math.abs(mean(losses));
  const needed = exp > 0 && s > 0 ? Math.ceil((1.96 * s / exp) ** 2) : Infinity;
  return {
    n, wins: wins.length, losses: losses.length,
    winRate: n ? wins.length / n * 100 : NaN, winLo: wLo, winHi: wHi,
    exp, expLo: eLo, expHi: eHi, sd: s,
    avgWin, avgLoss, payoff: avgWin / avgLoss,
    pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : NaN),
    netR: eq.total, maxDD: eq.maxDD, curDD: eq.curDD, curve: eq.curve,
    sqn: s > 0 ? exp / s * Math.sqrt(Math.min(n, 100)) : NaN,
    sqnFull: s > 0 ? exp / s * Math.sqrt(n) : NaN,
    ...streaks(rs),
    needed, more: Math.max(0, needed - n),
    verdict: !(n >= 2) ? 'none' : eLo > 0 ? 'confirmed' : eHi < 0 ? 'negative' : 'unclear',
  };
}

// Expectancy per group, each with n and a bootstrap 95% range.
export function slices(items, keyFn, rFn = x => x.r, { minN = 30, seed = 21 } = {}) {
  const groups = new Map();
  for (const it of items) {
    const keys = [].concat(keyFn(it)).filter(k => k != null && k !== '');
    for (const k of keys) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(rFn(it)); }
  }
  return [...groups.entries()].map(([k, rs], i) => {
    const m = mean(rs);
    const [lo, hi] = rs.length >= 2 ? bootMeanCI(rs, { B: 1500, seed: seed + i }) : [NaN, NaN];
    return { key: k, n: rs.length, exp: m, lo, hi, enough: rs.length >= minN };
  }).sort((a, b) => b.n - a.n);
}

export function rolling(rs, windows = [30, 50, 100], seed = 31) {
  return windows.map((w, i) => {
    if (rs.length < w) return { w, n: rs.length, exp: NaN, lo: NaN, hi: NaN, available: false };
    const sl = rs.slice(-w);
    const [lo, hi] = bootMeanCI(sl, { B: 2000, seed: seed + i });
    return { w, n: w, exp: mean(sl), lo, hi, available: true };
  });
}

export function rollingSeries(rs, w) {
  const out = [];
  let s = 0;
  for (let i = 0; i < rs.length; i++) { s += rs[i]; if (i >= w) s -= rs[i - w]; out.push(i >= w - 1 ? s / w : null); }
  return out;
}

// ---------- sizing ----------
export function sizing(rs, { N = 5, testSize = 0.25, seed = 11 } = {}) {
  const k = kellyRange(rs, { seed });
  const confirmed = k.lo > 0;
  const halfK = confirmed ? k.lo / 2 : 0;
  const perTrade = confirmed ? halfK / N : testSize;
  return { kPoint: k.point, kLo: k.lo, kHi: k.hi, confirmed, halfK, perTrade, budget: confirmed ? halfK : testSize * N, N };
}

export function growthPerTrade(rs, fPct) {
  let g = 0;
  for (const r of rs) { const x = 1 + fPct / 100 * r; if (x <= 0) return -Infinity; g += Math.log(x); }
  return g / rs.length;
}

export function medianDD(rs, fPct, { sims = 400, n = 100, seed = 41 } = {}) {
  const r = rng(seed), dds = new Float64Array(sims), L = rs.length;
  for (let s = 0; s < sims; s++) {
    let c = 1, p = 1, d = 0;
    for (let t = 0; t < n; t++) { c *= Math.max(0, 1 + fPct / 100 * rs[(r() * L) | 0]); if (c > p) p = c; const dd = (p - c) / p; if (dd > d) d = dd; }
    dds[s] = d * 100;
  }
  dds.sort();
  return sortedQ(dds, 0.5);
}

// ---------- equity-curve normality ----------
// Out-of-sample: the expected range for the last K is built only from the trades before them.
export function recentVsExpected(rs, K = 30, { S = 2000, seed = 51 } = {}) {
  if (rs.length < K + 20) return null;
  const base = rs.slice(0, rs.length - K), recent = rs.slice(rs.length - K), L = base.length;
  const r = rng(seed);
  const cols = Array.from({ length: K + 1 }, () => new Float64Array(S));
  for (let s = 0; s < S; s++) { let c = 0; for (let t = 1; t <= K; t++) { c += base[(r() * L) | 0]; cols[t][s] = c; } }
  for (const c of cols) c.sort();
  const band = q => cols.map(c => sortedQ(c, q));
  let c = 0; const actual = [0, ...recent.map(v => (c += v))];
  const finals = cols[K];
  let below = 0; for (const v of finals) if (v <= actual[K]) below++;
  const pct = below / S * 100;
  return { K, baseN: L, p5: band(0.05), p25: band(0.25), p50: band(0.5), p75: band(0.75), p95: band(0.95), actual, pct,
    verdict: pct < 5 ? 'below' : pct > 95 ? 'above' : 'normal' };
}

// Order-based tests: reshuffle (bootstrap) the full history and compare drawdown and streaks.
export function orderTests(rs, { S = 2000, seed = 61 } = {}) {
  if (rs.length < 20) return null;
  const n = rs.length, r = rng(seed), dd = new Float64Array(S), st = new Float64Array(S), s = new Array(n);
  for (let k = 0; k < S; k++) { for (let i = 0; i < n; i++) s[i] = rs[(r() * n) | 0]; dd[k] = maxDDofR(s); st[k] = streaks(s).maxLoss; }
  const eq = equityR(rs), ml = streaks(rs).maxLoss;
  const ddArr = Array.from(dd), stArr = Array.from(st);
  return {
    maxDD: eq.maxDD, curDD: eq.curDD, maxLoss: ml,
    ddPct: percentRank(ddArr, eq.maxDD), curPct: percentRank(ddArr, eq.curDD), stPct: percentRank(stArr, ml),
    dd5: quantile(ddArr, 0.05), dd95: quantile(ddArr, 0.95), st5: quantile(stArr, 0.05), st95: quantile(stArr, 0.95),
  };
}

// ---------- Monte Carlo ----------
function pathMetrics(path, rets, maxDD, ddSq, maxLossRun, maxUnder) {
  const n = rets.length, m = mean(rets), s = sd(rets);
  const down = Math.sqrt(rets.reduce((a, b) => a + Math.min(0, b) ** 2, 0) / n);
  const totalRet = (path[path.length - 1] / path[0] - 1) * 100;
  let mx = (path.length - 1) / 2, my = 0;
  const ys = path.map(v => Math.log(Math.max(v, 1e-9))); my = mean(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < ys.length; i++) { sxy += (i - mx) * (ys[i] - my); sxx += (i - mx) ** 2; syy += (ys[i] - my) ** 2; }
  const r2 = sxx && syy ? (sxy * sxy) / (sxx * syy) : 0;
  return { totalRet, retDD: maxDD > 0 ? totalRet / (maxDD * 100) : Infinity,
    sharpe: s > 0 ? m / s : NaN, sortino: down > 0 ? m / down : (m > 0 ? Infinity : NaN),
    ulcer: Math.sqrt(ddSq / n), stability: sxy > 0 ? r2 : -r2, maxLossRun, maxUnder };
}

export function monteCarlo(rs, { capital = 100000, riskPct = 0.5, trades = 150, sims = 1000, seed = 71, keepPaths = 40 } = {}) {
  if (rs.length < 5) return null;
  const r = rng(seed), L = rs.length, f = riskPct / 100, runs = [];
  for (let s = 0; s < sims; s++) {
    let cap = capital, peak = capital, maxDD = 0, lossRun = 0, maxLossRun = 0, under = 0, maxUnder = 0, ddSq = 0;
    const path = [capital], rets = [];
    for (let t = 0; t < trades; t++) {
      const x = rs[(r() * L) | 0], ret = f * x;
      cap = Math.max(0, cap * (1 + ret)); rets.push(ret);
      if (cap > peak) peak = cap;
      const dd = peak > 0 ? (peak - cap) / peak : 0;
      if (dd > maxDD) maxDD = dd; ddSq += (dd * 100) ** 2;
      if (x <= 0) { lossRun++; if (lossRun > maxLossRun) maxLossRun = lossRun; } else lossRun = 0;
      if (dd > 0) { under++; if (under > maxUnder) maxUnder = under; } else under = 0;
      path.push(cap);
    }
    runs.push({ id: s, final: cap, maxDD, path, ...pathMetrics(path, rets, maxDD, ddSq, maxLossRun, maxUnder) });
  }
  const finals = runs.map(x => x.final), dds = runs.map(x => x.maxDD);
  const ranked = [...runs].sort((a, b) => a.final - b.final);
  const at = p => ranked[Math.min(ranked.length - 1, Math.floor(p * (ranked.length - 1)))];
  const dist = key => { const v = runs.map(x => x[key]).filter(Number.isFinite); return [quantile(v, 0.05), quantile(v, 0.5), quantile(v, 0.95)]; };
  const out = {
    capital, riskPct, trades, sims,
    probProfit: finals.filter(v => v > capital).length / sims * 100,
    median: quantile(finals, 0.5), p5: quantile(finals, 0.05), p95: quantile(finals, 0.95),
    best: ranked[ranked.length - 1], worst: ranked[0], medianRun: at(0.5),
    cols: [ranked[0], at(0.05), at(0.5), at(0.95), ranked[ranked.length - 1]],
    ddMedian: quantile(dds, 0.5), dd95: quantile(dds, 0.95), ddWorst: Math.max(...dds),
    retDD: dist('retDD'), stability: dist('stability'), sharpe: dist('sharpe'),
    pLoss: runs.filter(x => x.totalRet <= 0).length / sims * 100,
    // every run's value of each path metric, for the per-metric breakdown (shared/mc-metrics.js)
    values: Object.fromEntries(['totalRet', 'maxDD', 'retDD', 'stability', 'sharpe', 'sortino', 'ulcer', 'maxLossRun', 'maxUnder']
      .map(k => [k, runs.map(x => x[k])])),
    samplePaths: runs.slice(0, keepPaths).map(x => x.path),
    finals,
  };
  // drop full paths we no longer need to keep memory small
  const keep = new Set(out.cols);
  for (const x of runs) if (!keep.has(x)) delete x.path;
  return out;
}

// ---------- risk-adjusted returns (per trade decision, in R) ----------
// Sharpe = mean / sd; Sortino = mean / downside deviation (target 0); SQN = Sharpe × √min(n, 100) (Van Tharp);
// Annualised Sharpe/Sortino use the standard daily method: R is summed per trading day (by close date, local time;
// weekdays without trades count as 0, weekend days only when traded), then daily Sharpe/Sortino × √252.
// Same-day trades are treated as one day's result, so clustered or correlated trades don't inflate the figure.
// Needs 30+ days of history and 20+ decisions.
// Calmar = R per year / max drawdown in R, only when the history spans at least ~3 months.
// Each comes with a 95% bootstrap range (resampling decisions; Calmar's drawdown is recomputed on every resampled path).
export const SQN_BANDS = [[7, 'holy grail (check for errors)'], [5, 'superb'], [3, 'excellent'], [2.5, 'good'], [2, 'average'], [1.6, 'below average'], [-Infinity, 'poor']];
export const sqnRating = v => (Number.isFinite(v) ? SQN_BANDS.find(([t]) => v >= t)[1] : null);

function downsideDev(rs) { let s = 0; for (const r of rs) if (r < 0) s += r * r; return Math.sqrt(s / rs.length); }

export function dailySeries(rs, times) {
  const dayOf = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const map = new Map();
  rs.forEach((r, i) => { if (times[i] == null) return; const k = dayOf(times[i]); map.set(k, (map.get(k) || 0) + r); });
  if (!map.size) return [];
  const keys = [...map.keys()].sort((a, b) => a - b), out = [];
  for (let d = new Date(keys[0]); d.getTime() <= keys[keys.length - 1]; d.setDate(d.getDate() + 1), d.setHours(0, 0, 0, 0)) {
    const t = d.getTime(), wd = d.getDay();
    if (map.has(t)) out.push(map.get(t)); else if (wd !== 0 && wd !== 6) out.push(0);
  }
  return out;
}

export function riskAdjusted(rs, { firstTime, lastTime, times, B = 3000, seed = 81 } = {}) {
  const n = rs.length;
  const empty = { n, sharpe: NaN, sortino: NaN, sqn: NaN, sqnFull: NaN, calmar: NaN, ranges: {} };
  if (n < 2) return empty;
  const days = firstTime && lastTime ? (lastTime - firstTime) / 86400000 : 0;
  const years = days / 365.25;
  const perYear = years > 0 ? n / years : NaN;
  const canAnnualise = days >= 90 && n >= 20;      // Calmar: annualising a drawdown needs a longer history
  const canScale = days >= 30 && n >= 20;          // Sharpe/Sortino: only the trade frequency is needed
  const m = mean(rs), s = sd(rs), dd = downsideDev(rs);
  const point = {
    sharpe: s > 0 ? m / s : NaN,
    sortino: dd > 0 ? m / dd : (m > 0 ? Infinity : NaN),
    calmar: canAnnualise && maxDDofR(rs) > 0 ? (m * perYear) / maxDDofR(rs) : NaN,
  };
  const r = rng(seed), sh = [], so = [], ca = [], samp = new Array(n);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n; i++) samp[i] = rs[(r() * n) | 0];
    const bm = mean(samp), bs = sd(samp), bd = downsideDev(samp);
    if (bs > 0) sh.push(bm / bs);
    if (bd > 0) so.push(bm / bd);
    else if (bm > 0) so.push(Infinity);
    if (canAnnualise) { const mdd = maxDDofR(samp); if (mdd > 0) ca.push((bm * perYear) / mdd); else if (bm > 0) ca.push(Infinity); }
  }
  const rangeOf = a => (a.length > 10 ? [quantile(a, 0.025), quantile(a, 0.975)] : [NaN, NaN]);
  const shR = rangeOf(sh), soR = rangeOf(so), cap = Math.sqrt(Math.min(n, 100));
  // annualised, from daily R
  const daily = canScale && times ? dailySeries(rs, times) : [];
  let shA = NaN, soA = NaN, shAR = [NaN, NaN], soAR = [NaN, NaN];
  if (daily.length >= 20) {
    const K = Math.sqrt(252), dm = mean(daily), dsd = sd(daily), ddd = downsideDev(daily);
    shA = dsd > 0 ? dm / dsd * K : NaN; soA = ddd > 0 ? dm / ddd * K : (dm > 0 ? Infinity : NaN);
    const bs = [], bo = [], D = daily.length, smp = new Array(D);
    for (let b = 0; b < B; b++) {
      for (let i = 0; i < D; i++) smp[i] = daily[(r() * D) | 0];
      const m2 = mean(smp), s2 = sd(smp), d2 = downsideDev(smp);
      if (s2 > 0) bs.push(m2 / s2 * K);
      if (d2 > 0) bo.push(m2 / d2 * K);
      else if (m2 > 0) bo.push(Infinity);
    }
    shAR = rangeOf(bs); soAR = rangeOf(bo);
  }
  return {
    n, days, perYear, canAnnualise, canScale, tradingDays: daily.length,
    sharpe: point.sharpe, sortino: point.sortino, calmar: point.calmar,
    sharpeAnnual: shA, sortinoAnnual: soA,
    sqn: point.sharpe * cap, sqnFull: point.sharpe * Math.sqrt(n), sqnRating: sqnRating(point.sharpe * cap),
    netRPerYear: canAnnualise ? m * perYear : NaN,
    ranges: { sharpe: shR, sortino: soR, calmar: rangeOf(ca), sqn: [shR[0] * cap, shR[1] * cap],
      sharpeAnnual: shAR, sortinoAnnual: soAR },
  };
}
