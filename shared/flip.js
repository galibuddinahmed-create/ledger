// Account flipping (1.19): growing a small account into a large one on a plan of balance bands. Each band has its own
// risk per trade, a fixed amount or a % of the balance (e.g. under $2,000 risk $100; from $2,000 risk 4%; from $10,000
// risk 2%), and the band follows the balance both ways: after a drawdown below a level, the lower band applies again.
// A flip plan is a dated row of the account's plan (account_risk.bands, with target and start_balance), so it starts
// from a chosen day like any plan. Pure functions shared by the app, the AI tools and the tests. Ledger works out what
// the plan would do with Galib's own results; it never suggests risk levels.
import { rng, quantile } from './stats.js';

export const MAX_PCT = 20;   // the same cap as a plain % plan

const num = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// Bands in order, the first from 0, each with exactly one of risk_money (> 0) or risk_pct (> 0, at most MAX_PCT); a
// level given twice keeps the later band. Invalid bands are dropped.
export function normaliseBands(bands) {
  const by = new Map();
  for (const b of bands || []) {
    const money = num(b?.risk_money), pct = num(b?.risk_pct);
    const m = money > 0 ? money : null, p = pct > 0 && pct <= MAX_PCT ? pct : null;
    if ((m == null) === (p == null)) continue;
    by.set(Math.max(0, num(b.from) ?? 0), m != null ? { risk_money: m } : { risk_pct: p });
  }
  const out = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([from, r]) => ({ from, ...r }));
  if (out.length) out[0].from = 0;
  return out;
}

// What is wrong with a plan before it is saved, or null: rising levels, sensible amounts, a target above the start.
export function flipProblem({ bands, target, start_balance }) {
  const raw = (bands || []).filter(b => b && (num(b.risk_money) != null || num(b.risk_pct) != null || num(b.from) != null));
  if (!raw.length) return 'Add at least one band';
  for (const [i, b] of raw.entries()) {
    const m = num(b.risk_money), p = num(b.risk_pct), from = num(b.from);
    if (m == null && p == null) return `Band ${i + 1} needs a risk`;
    if (m != null && p != null) return `Band ${i + 1}: choose either a fixed amount or a %, not both`;
    if (p != null && !(p > 0 && p <= MAX_PCT)) return `Band ${i + 1}: a % between 0 and ${MAX_PCT}`;
    if (m != null && !(m > 0)) return `Band ${i + 1}: an amount above 0`;
    if (from != null && from < 0) return `Band ${i + 1}: starting balance cannot be negative`;
    if (i > 0 && !(from > (num(raw[i - 1].from) ?? 0))) return `Band ${i + 1} must start above band ${i}`;
  }
  if (!(num(start_balance) > 0)) return 'Set the start balance';
  if (!(num(target) > num(start_balance))) return 'The target must be above the start balance';
  return null;
}

export const isFlip = p => Array.isArray(p?.bands) && p.bands.length > 0;
const CCY_SYM = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', AUD: 'A$', NZD: 'NZ$', CAD: 'C$', CHF: 'CHF ' };
export const bandRisk = (b, ccy = 'USD') => {
  if (b.risk_money == null) return `${+b.risk_pct.toFixed(2)}%`;
  const code = String(ccy || 'USD').toUpperCase();
  const sym = CCY_SYM[code] ?? `${code} `;
  return `${sym}${fmt(b.risk_money)}`;
};
const fmt = v => Math.round(v).toLocaleString('en-US');

// The band a balance falls in: { index, of, from, to (next level or null), risk_money | risk_pct, money, pct } with the
// risk worked out at that balance. null without bands or a balance.
export function bandAt(plan, balance) {
  const bands = plan?.bands;
  if (!bands?.length || !Number.isFinite(balance)) return null;
  let i = 0;
  while (i + 1 < bands.length && bands[i + 1].from <= balance) i++;
  const b = bands[i];
  const money = b.risk_money != null ? b.risk_money : balance * b.risk_pct / 100;
  const pct = b.risk_pct != null ? b.risk_pct : balance > 0 ? b.risk_money / balance * 100 : null;
  return { index: i, of: bands.length, from: b.from, to: bands[i + 1]?.from ?? null, risk_money: b.risk_money ?? null, risk_pct: b.risk_pct ?? null, money, pct };
}

// ---------- the tracker ----------
// The plan's progress for one account. balance: today's balance (from the bridge), or null. trades: the account's
// trades. The path starts at the start balance and adds each closed trade's net P/L since the plan's day, so deposits
// and withdrawals aren't in it (today's balance is).
export function flipProgress({ plan, balance, trades = [] }) {
  if (!isFlip(plan)) return null;
  const since = trades.filter(t => t.open_time >= plan.from_time);
  const closed = since.filter(t => t.status === 'closed' && t.close_time).sort((a, b) => a.close_time - b.close_time);
  const path = [{ time: plan.from_time, balance: plan.start_balance }];
  let run = plan.start_balance;
  for (const t of closed) { run += t.net_pnl || 0; path.push({ time: t.close_time, balance: run }); }
  const now = Number.isFinite(balance) && balance > 0 ? balance : run;
  const band = bandAt(plan, now);
  const next = band.to != null ? { level: band.to, toGo: band.to - now, band: bandAt(plan, band.to) } : null;
  const below = band.index > 0 ? { level: band.from, band: bandAt(plan, band.from - 0.01) } : null;
  const start = plan.start_balance, target = plan.target;
  const ideas = new Map();
  for (const t of closed) {
    const k = t.decision_id ?? `t${t.id}`, cur = ideas.get(k) || { pnl: 0, risk: 0 };
    cur.pnl += t.net_pnl || 0; cur.risk += t.risk_total > 0 ? t.risk_total : t.risk_money > 0 ? t.risk_money : 0;
    ideas.set(k, cur);
  }
  const rs = [...ideas.values()].filter(x => x.risk > 0).map(x => x.pnl / x.risk);
  return {
    start, target, now, fromTime: plan.from_time, reached: target > 0 && now >= target,
    multiple: start > 0 ? now / start : null, targetMultiple: start > 0 && target > 0 ? target / start : null,
    progress: target > start ? Math.max(0, Math.min(1, (now - start) / (target - start))) : null,
    band, next, below, path, pathEnd: run,
    trades: closed.length, open: since.filter(t => t.status === 'open').length, decisions: ideas.size,
    netPnl: closed.reduce((a, t) => a + (t.net_pnl || 0), 0), netR: rs.reduce((a, r) => a + r, 0),
    wins: rs.filter(r => r > 0).length, winRate: rs.length ? rs.filter(r => r > 0).length / rs.length * 100 : NaN,
  };
}

// ---------- the odds ----------
function gauss(r) { return Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r()); }
function poisson(r, lam) {
  if (!(lam > 0)) return 0;
  if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * gauss(r)));
  const L = Math.exp(-lam);
  let k = 0, p = 1;
  do { k++; p *= r(); } while (p > L);
  return k - 1;
}
const range90 = a => [quantile(a, 0.05), quantile(a, 0.95)];
const q3 = a => (a.length ? { p25: quantile(a, 0.25), p50: quantile(a, 0.5), p75: quantile(a, 0.75) } : null);

// The plan replayed from `balance` with the decisions' R (inference). Every run first draws a plausible edge (a
// bootstrap resample of the decisions), then takes trades one at a time at the pace (Poisson per weekday, as the
// Returns page). Each trade risks its band's amount at the balance then; P/L = R × that amount (R includes
// commission, so a full stop-out is −1R). A run stops at the target, at the horizon, or when the balance can't cover
// one full stop at its band's risk ("ran out": a fixed amount can empty an account, a % can't). Chances come with a
// 90% range across plausible edges.
export function flipOdds(rs, { balance, plan, perWeek, horizonWeeks = 52, edges = 150, paths = 20, minN = 30, seed = 191 } = {}) {
  if (!isFlip(plan) || !(balance > 0) || !(plan.target > 0) || rs.length < 5 || !(perWeek > 0)) return null;
  const target = plan.target, bands = plan.bands, days = Math.round(horizonWeeks * 7), weeks = Math.floor(days / 7);
  const base = { n: rs.length, insufficient: rs.length < minN, perWeek, horizonWeeks, start: balance, target, edges, paths };
  if (balance >= target)
    return { ...base, runs: 0, reach: { pct: 100, range: [100, 100] }, ranOut: { pct: 0, range: [0, 0] }, weeksToTarget: { p25: 0, p50: 0, p75: 0 },
      tradesToTarget: { p25: 0, p50: 0, p75: 0 }, atHorizon: { p10: balance, p50: balance, p90: balance },
      bandsReached: bands.map((b, i) => ({ index: i, from: b.from, risk: bandRisk(b), pct: bandAt(plan, balance).index >= i ? 100 : 0 })), fan: [] };
  const r = rng(seed), runs = edges * paths, lam = perWeek / 5, n = rs.length;
  const reachE = new Float64Array(edges), outE = new Float64Array(edges);
  const reachDays = [], reachTrades = [], end = new Float64Array(runs);
  const wk = Array.from({ length: weeks }, () => new Float64Array(runs));
  const bandHits = new Float64Array(bands.length);
  const pool = new Float64Array(n);
  // the bands as arrays, so the inner loop finds a balance's band without making objects
  const nb = bands.length, from = bands.map(b => b.from), fixed = bands.map(b => b.risk_money ?? NaN), pctOf = bands.map(b => (b.risk_pct ?? 0) / 100);
  const bandOf = eq => { let i = 0; while (i + 1 < nb && from[i + 1] <= eq) i++; return i; };
  let run = 0;
  for (let e = 0; e < edges; e++) {
    for (let i = 0; i < n; i++) pool[i] = rs[(r() * n) | 0];
    let reached = 0, out = 0;
    for (let p = 0; p < paths; p++, run++) {
      let eq = balance, trades = 0, done = false;
      const seen = new Uint8Array(nb); seen[bandOf(eq)] = 1;
      for (let day = 1; day <= days; day++) {
        if (!done && (day - 1) % 7 < 5) {
          for (let k = poisson(r, lam); k > 0 && !done; k--) {
            const bi = bandOf(eq), risk = fixed[bi] > 0 ? fixed[bi] : eq * pctOf[bi];
            if (!(eq > 0) || risk > eq) { out++; done = true; break; }
            eq = Math.max(0, eq + pool[(r() * n) | 0] * risk); trades++;
            seen[bandOf(eq)] = 1;
            if (eq >= target) { reached++; reachDays.push(day); reachTrades.push(trades); done = true; }
            else if (!(eq > 0)) { out++; done = true; }
          }
        }
        if (day % 7 === 0 && day / 7 <= weeks) wk[day / 7 - 1][run] = eq;
      }
      end[run] = eq;
      for (let i = 0; i < bands.length; i++) bandHits[i] += seen[i];
    }
    reachE[e] = reached / paths * 100; outE[e] = out / paths * 100;
  }
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const pct5 = a => ({ p10: quantile(a, 0.1), p25: quantile(a, 0.25), p50: quantile(a, 0.5), p75: quantile(a, 0.75), p90: quantile(a, 0.9) });
  const step = Math.max(1, Math.round(weeks / 26));
  return {
    ...base, runs,
    reach: { pct: mean(reachE), range: range90(reachE) },
    ranOut: { pct: mean(outE), range: range90(outE) },
    weeksToTarget: q3(reachDays.map(d => d / 7)), tradesToTarget: q3(reachTrades),
    atHorizon: { p10: quantile(end, 0.1), p50: quantile(end, 0.5), p90: quantile(end, 0.9) },
    bandsReached: bands.map((b, i) => ({ index: i, from: b.from, risk: bandRisk(b), pct: bandHits[i] / runs * 100 })),
    fan: wk.map((a, i) => ({ week: i + 1, ...pct5(a) })).filter(w => w.week % step === 0 || w.week === weeks),
  };
}

// The plan in force for an account today (its latest dated row), when it is a flip plan; else null.
export function flipPlanNow(history, accountId, now = Date.now()) {
  let best = null;
  for (const h of history || []) if (h.account_id === accountId && h.from_time <= now && (!best || h.from_time > best.from_time)) best = h;
  return isFlip(best) ? best : null;
}

// "21 Nov" style label of the day a plan starts, for chips and texts
export const flipStartText = plan => new Date(plan.from_time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
