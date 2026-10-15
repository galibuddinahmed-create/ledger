// Phase 3: pattern scan (verification only) and the optional analyses.
// Same rules as the edge section: every slice shows n and a 95% range, slices under the minimum sample
// are flagged, and nothing is called an edge unless its interval excludes zero. Because many slices are
// tested at once, each family also gets Bonferroni-adjusted intervals (95% overall across the family),
// and a slice is only said to differ from the rest of the trades when its adjusted difference interval excludes zero.
import { mean, rng, quantile } from './stats.js';

const sq = (s, p) => { const pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos); return s[lo] + (s[hi] - s[lo]) * (pos - lo); };

function bootMeans(rs, B, r) {
  const n = rs.length, out = new Float64Array(B);
  for (let b = 0; b < B; b++) { let t = 0; for (let i = 0; i < n; i++) t += rs[(r() * n) | 0]; out[b] = t / n; }
  return out;
}

// items: decisions (or fills); keysOf(item) -> key or array of keys; rOf(item) -> R.
export function scanFamily(items, keysOf, rOf, { minN = 30, seed = 1, B = 3000, order = null, label = k => k } = {}) {
  const groups = new Map();
  items.forEach((it, idx) => {
    for (const k of [].concat(keysOf(it)).filter(k => k != null && k !== '')) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(idx);
    }
  });
  const allR = items.map(rOf);
  const keys = [...groups.keys()];
  const eligible = keys.filter(k => groups.get(k).length >= minN);
  const m = Math.max(1, eligible.length), aAdj = 0.05 / m;
  const r = rng(seed);
  const rows = keys.map(k => {
    const idx = groups.get(k), inSet = new Set(idx);
    const rs = idx.map(i => allR[i]);
    const row = { key: k, label: label(k), n: rs.length, exp: mean(rs), lo: NaN, hi: NaN, adjLo: NaN, adjHi: NaN, diff: NaN, dLo: NaN, dHi: NaN, enough: rs.length >= minN };
    if (rs.length >= 2) {
      const bm = bootMeans(rs, B, r).sort();
      row.lo = sq(bm, 0.025); row.hi = sq(bm, 0.975);
      if (row.enough) {
        row.adjLo = sq(bm, aAdj / 2); row.adjHi = sq(bm, 1 - aAdj / 2);
        const rest = allR.filter((_, i) => !inSet.has(i));
        if (rest.length >= 2) {
          const bRest = bootMeans(rest, B, r);
          const unsorted = bootMeans(rs, B, r);
          const d = new Float64Array(B);
          for (let b = 0; b < B; b++) d[b] = unsorted[b] - bRest[b];
          d.sort();
          row.diff = row.exp - mean(rest); row.dLo = sq(d, aAdj / 2); row.dHi = sq(d, 1 - aAdj / 2);
        }
      }
    }
    row.verdict = !row.enough ? 'insufficient' : row.adjLo > 0 ? 'positive' : row.adjHi < 0 ? 'negative' : 'unclear';
    row.vsRest = !row.enough || !Number.isFinite(row.dLo) ? null : row.dLo > 0 ? 'better' : row.dHi < 0 ? 'worse' : 'same';
    return row;
  });
  if (order) rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  else rows.sort((a, b) => b.n - a.n);
  return { rows, tested: eligible.length, alphaAdj: aAdj, expectedChance: eligible.length * 0.05,
    flagged: rows.filter(x => x.vsRest === 'better' || x.vsRest === 'worse').length };
}

// ---------- slicing keys ----------
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const dayKey = ms => DAYS[(new Date(ms).getDay() + 6) % 7];

// Sessions by UTC hour (approximate; they shift an hour with daylight saving).
export const SESSIONS = ['Asia (00–07 UTC)', 'London (07–12 UTC)', 'London/NY overlap (12–16 UTC)', 'New York (16–21 UTC)', 'Late (21–24 UTC)'];
export function timeKey(ms, mode = 'hour2') {
  const d = new Date(ms);
  if (mode === 'session') {
    const h = d.getUTCHours();
    return h < 7 ? SESSIONS[0] : h < 12 ? SESSIONS[1] : h < 16 ? SESSIONS[2] : h < 21 ? SESSIONS[3] : SESSIONS[4];
  }
  const h = d.getHours();
  if (mode === 'hour') return `${String(h).padStart(2, '0')}:00`;
  const b = h - (h % 2);
  return `${String(b).padStart(2, '0')}–${String(b + 2).padStart(2, '0')}`;
}
export function timeOrder(mode = 'hour2') {
  if (mode === 'session') return SESSIONS;
  if (mode === 'hour') return Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);
  return Array.from({ length: 12 }, (_, i) => `${String(i * 2).padStart(2, '0')}–${String(i * 2 + 2).padStart(2, '0')}`);
}

export function comboKey(tagIds, name) {
  if (!tagIds.length) return 'No confirmations';
  return [...tagIds].map(name).sort().join(' + ');
}
export function pairKeys(tagIds, name) {
  const names = [...new Set(tagIds.map(name))].sort(), out = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) out.push(`${names[i]} + ${names[j]}`);
  return out;
}
export const countKey = tagIds => (tagIds.length >= 4 ? '4+ confirmations' : `${tagIds.length} confirmation${tagIds.length === 1 ? '' : 's'}`);
export const COUNT_ORDER = ['0 confirmations', '1 confirmation', '2 confirmations', '3 confirmations', '4+ confirmations'];

// ---------- two-group comparison (e.g. aligned vs not aligned) ----------
export function compareGroups(a, b, { seed = 9, B = 4000 } = {}) {
  if (a.length < 2 || b.length < 2) return { nA: a.length, nB: b.length, diff: NaN, lo: NaN, hi: NaN };
  const r = rng(seed), ba = bootMeans(a, B, r), bb = bootMeans(b, B, r), d = new Float64Array(B);
  for (let i = 0; i < B; i++) d[i] = ba[i] - bb[i];
  d.sort();
  return { nA: a.length, nB: b.length, diff: mean(a) - mean(b), lo: sq(d, 0.025), hi: sq(d, 0.975) };
}

// ---------- rank correlation with a bootstrap range ----------
function ranks(v) {
  const idx = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]), out = new Array(v.length);
  for (let i = 0; i < idx.length;) {
    let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const rk = (i + j) / 2 + 1; for (let k = i; k <= j; k++) out[idx[k][1]] = rk; i = j + 1;
  }
  return out;
}
function pearson(x, y) {
  const mx = mean(x), my = mean(y); let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : NaN;
}
export const spearman = (x, y) => pearson(ranks(x), ranks(y));
export function spearmanCI(x, y, { B = 2000, seed = 13 } = {}) {
  const n = x.length;
  if (n < 5) return { rho: NaN, lo: NaN, hi: NaN, n };
  const r = rng(seed), out = [];
  for (let b = 0; b < B; b++) {
    const xs = new Array(n), ys = new Array(n);
    for (let i = 0; i < n; i++) { const k = (r() * n) | 0; xs[i] = x[k]; ys[i] = y[k]; }
    const v = spearman(xs, ys); if (Number.isFinite(v)) out.push(v);
  }
  return { rho: spearman(x, y), lo: quantile(out, 0.025), hi: quantile(out, 0.975), n };
}

// Split into low / middle / high thirds by a measured value (e.g. heart rate before entry).
export function terciles(items, valueOf) {
  const vals = items.map(valueOf).filter(Number.isFinite).sort((a, b) => a - b);
  if (vals.length < 3) return { key: () => null, cuts: [] };
  const c1 = quantile(vals, 1 / 3), c2 = quantile(vals, 2 / 3);
  const f = v => (v <= c1 ? 'low' : v <= c2 ? 'middle' : 'high');
  return { cuts: [c1, c2], key: it => { const v = valueOf(it); return Number.isFinite(v) ? f(v) : null; } };
}

// ---------- complete analyses (shared by the screens and the AI tools) ----------
// decisions: from buildDecisions (closed, with R). Pattern scan uses context-rich decisions for tag slices.
export function analysePatterns(decisions, { minN = 30, tagName = id => id, timeMode = 'hour2' } = {}) {
  const ctx = decisions.filter(d => d.context === 'complete');
  const o = { minN };
  return {
    decisions: decisions.length, contextRich: ctx.length,
    timeOfDay: scanFamily(decisions, d => timeKey(d.open_time, timeMode), d => d.r, { ...o, seed: 101, order: timeOrder(timeMode) }),
    dayOfWeek: scanFamily(decisions, d => dayKey(d.open_time), d => d.r, { ...o, seed: 102, order: DAYS }),
    confirmationCount: scanFamily(ctx, d => countKey(d.tag_ids), d => d.r, { ...o, seed: 103, order: COUNT_ORDER }),
    confirmationPairs: scanFamily(ctx, d => pairKeys(d.tag_ids, tagName), d => d.r, { ...o, seed: 104 }),
    confirmationCombos: scanFamily(ctx, d => comboKey(d.tag_ids, tagName), d => d.r, { ...o, seed: 105 }),
  };
}

export const FUND_ORDER = ['aligned', 'neutral', 'against', 'not tagged'];
export const CONF_BANDS = ['low', 'medium', 'high'];
export const CONF_BAND_LABEL = { low: 'low (1–4)', medium: 'medium (5–7)', high: 'high (8–10)' };
export const confidenceBand = c => (c <= 4 ? 'low' : c <= 7 ? 'medium' : 'high');
export function analyseOptional(decisions, { minN = 30 } = {}) {
  const ctx = decisions.filter(d => d.context === 'complete');
  const fundKey = d => d.fundamental || 'not tagged';
  const aligned = ctx.filter(d => d.fundamental === 'aligned').map(d => d.r);
  const tagged = ctx.filter(d => d.fundamental);
  const others = ctx.filter(d => d.fundamental && d.fundamental !== 'aligned').map(d => d.r);
  const notAligned = ctx.filter(d => d.fundamental !== 'aligned').map(d => d.r);
  const vsTagged = compareGroups(aligned, others, { seed: 21 });
  const vsAll = compareGroups(aligned, notAligned, { seed: 22 });
  const enough = aligned.length >= minN && others.length >= minN;
  const physio = field => {
    const logged = decisions.filter(d => Number.isFinite(d[field]));
    const t = terciles(logged, d => d[field]);
    const corr = spearmanCI(logged.map(d => d[field]), logged.map(d => d.r));
    return { logged: logged.length, enough: logged.length >= minN, cuts: t.cuts, corr,
      thirds: logged.length >= minN ? scanFamily(logged, t.key, d => d.r, { minN: Math.max(5, Math.floor(minN / 3)), seed: field === 'hr' ? 31 : 32, order: ['low', 'middle', 'high'] }) : null };
  };
  // Confidence score given at entry (1–10): rank correlation with R, and expectancy in fixed bands so a band
  // means the same thing as the journal grows. Like fundamentals, it should earn more before it sizes anything up.
  const scored = decisions.filter(d => Number.isFinite(d.confidence));
  const confCorr = spearmanCI(scored.map(d => d.confidence), scored.map(d => d.r), { seed: 33 });
  return {
    confidence: { logged: scored.length, enough: scored.length >= minN, corr: confCorr,
      bands: scored.length >= minN ? scanFamily(scored, d => confidenceBand(d.confidence), d => d.r, { minN, seed: 34, order: CONF_BANDS }) : null,
      verdict: scored.length < minN ? 'insufficient' : confCorr.lo > 0 ? 'higher' : confCorr.hi < 0 ? 'lower' : 'unclear' },
    fundamental: {
      tagged: tagged.length, contextRich: ctx.length,
      groups: scanFamily(ctx, fundKey, d => d.r, { minN, seed: 20, order: FUND_ORDER }),
      alignedVsOtherTagged: vsTagged, alignedVsAllOthers: vsAll, enough,
      verdict: !enough ? 'insufficient' : vsTagged.lo > 0 ? 'higher' : vsTagged.hi < 0 ? 'lower' : 'unclear',
    },
    hr: physio('hr'), hrv: physio('hrv'),
  };
}
