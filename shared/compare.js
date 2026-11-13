// Compare page: results side by side by market session, time of day, day of week or FX volatility at entry, counted
// by trade decision.
// Same rules as the pattern scan: every group shows n and 95% ranges, and a group is only said to differ from the
// rest when its Bonferroni-adjusted difference excludes zero (many groups are compared at once).
import { summarize } from './stats.js';
import { scanFamily, compareGroups, timeKey, timeOrder, dayKey, DAYS } from './patterns.js';
import { SESSION_IDS, SESSION_LABEL, sessionOf } from './sessions.js';
import { WEEK_GROUPS, weekKey, yearKey, yearOrder } from './fxvol.js';

// key: the group of a decision (null: none, left out and counted as `missing`); order: the groups in order, or a
// function of the decisions; always: groups listed even with no trades.
export const COMPARE_MODES = {
  session: { label: 'Sessions', key: d => sessionOf(d.open_time), order: SESSION_IDS, name: k => SESSION_LABEL[k], always: SESSION_IDS },
  hour2: { label: '2-hour blocks', key: d => timeKey(d.open_time, 'hour2'), order: timeOrder('hour2') },
  hour: { label: 'Hourly', key: d => timeKey(d.open_time, 'hour'), order: timeOrder('hour') },
  day: { label: 'Day of week', key: d => dayKey(d.open_time), order: DAYS, always: DAYS.slice(0, 5) },
  // FX volatility at entry (FXVolIndex, shared/fxvol.js): this week against the month, and the month against the year
  volWeek: { label: 'This week (FX volatility)', key: d => weekKey(d.vol), order: WEEK_GROUPS.map(g => g[0]), name: k => Object.fromEntries(WEEK_GROUPS)[k] ?? k },
  volYear: { label: 'This year (FX volatility)', key: d => yearKey(d.vol), order: ds => yearOrder(ds.map(d => d.vol).filter(Boolean)) },
};

const groupRs = (decisions, mode) => {
  const g = new Map();
  for (const d of decisions) { const k = mode.key(d); if (!g.has(k)) g.set(k, []); g.get(k).push(d.r); }
  return g;
};

// decisions: from buildDecisions, in time order. Returns one row per group in the mode's natural order.
export function compareBy(all, by = 'session', { minN = 30 } = {}) {
  const mode = COMPARE_MODES[by] || COMPARE_MODES.session, name = mode.name || (k => k);
  const decisions = all.filter(d => mode.key(d) != null), missing = all.length - decisions.length;
  const order = typeof mode.order === 'function' ? mode.order(decisions) : mode.order;
  const fam = scanFamily(decisions, mode.key, d => d.r, { minN, seed: 201, order, label: name });
  const scan = new Map(fam.rows.map(r => [r.key, r]));
  const groups = groupRs(decisions, mode), total = decisions.length;
  const rows = order.filter(k => groups.has(k) || (mode.always || []).includes(k)).map((k, i) => {
    const rs = groups.get(k) || [], s = summarize(rs, { seed: 211 + i, B: 2000 }), f = scan.get(k);
    return {
      key: k, label: name(k), n: rs.length, share: total ? rs.length / total * 100 : NaN, enough: rs.length >= minN,
      wins: s.wins, winRate: s.winRate, winLo: s.winLo, winHi: s.winHi, exp: s.exp, expLo: s.expLo, expHi: s.expHi,
      pf: s.pf, netR: s.netR, avgWin: s.avgWin, avgLoss: s.avgLoss, maxDD: s.maxDD, lossStreak: s.maxLoss, curve: s.curve,
      verdict: f?.verdict ?? 'insufficient', vsRest: f?.vsRest ?? null, diff: f?.diff ?? NaN, dLo: f?.dLo ?? NaN, dHi: f?.dHi ?? NaN,
    };
  });
  return { by, label: mode.label, rows, total, missing, minN, tested: fam.tested, flagged: fam.flagged, expectedChance: fam.expectedChance };
}

// Two chosen groups against each other: difference in expectancy (a − b) with its 95% range.
// verdict: 'a' / 'b' (that group is better: the whole range is on its side), 'unclear', or 'insufficient' below minN.
export function headToHead(decisions, by, a, b, { minN = 30 } = {}) {
  const mode = COMPARE_MODES[by] || COMPARE_MODES.session, groups = groupRs(decisions, mode);
  const rsA = groups.get(a) || [], rsB = groups.get(b) || [];
  const c = compareGroups(rsA, rsB, { seed: 221 });
  const enough = rsA.length >= minN && rsB.length >= minN;
  return { ...c, enough, verdict: !enough ? 'insufficient' : c.lo > 0 ? 'a' : c.hi < 0 ? 'b' : 'unclear' };
}
