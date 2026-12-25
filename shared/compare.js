// Best times & days: results side by side by time of day (local clock) or day of week, counted by trade decision.
// Same rules as the pattern scan: every group shows n and 95% ranges, and a group is only said to differ from the
// rest when its Bonferroni-adjusted difference excludes zero (many groups are compared at once).
import { summarize, mean, sum } from './stats.js';
import { scanFamily, compareGroups, timeKey, timeOrder, dayKey, DAYS } from './patterns.js';

// key: the group of a decision; always: groups listed even with no trades.
export const COMPARE_MODES = {
  hour2: { label: '2-hour blocks', key: d => timeKey(d.open_time, 'hour2'), order: timeOrder('hour2') },
  hour: { label: 'Hourly', key: d => timeKey(d.open_time, 'hour'), order: timeOrder('hour') },
  day: { label: 'Day of week', key: d => dayKey(d.open_time), order: DAYS, always: DAYS.slice(0, 5) },
};

const groupRs = (decisions, mode) => {
  const g = new Map();
  for (const d of decisions) { const k = mode.key(d); if (!g.has(k)) g.set(k, []); g.get(k).push(d.r); }
  return g;
};

// decisions: from buildDecisions, in time order. Returns one row per group in the mode's natural order.
export function compareBy(decisions, by = 'hour2', { minN = 30 } = {}) {
  const mode = COMPARE_MODES[by] || COMPARE_MODES.hour2, name = mode.name || (k => k);
  const fam = scanFamily(decisions, mode.key, d => d.r, { minN, seed: 201, order: mode.order, label: name });
  const scan = new Map(fam.rows.map(r => [r.key, r]));
  const groups = groupRs(decisions, mode), total = decisions.length;
  const rows = mode.order.filter(k => groups.has(k) || (mode.always || []).includes(k)).map((k, i) => {
    const rs = groups.get(k) || [], s = summarize(rs, { seed: 211 + i, B: 2000 }), f = scan.get(k);
    return {
      key: k, label: name(k), n: rs.length, share: total ? rs.length / total * 100 : NaN, enough: rs.length >= minN,
      wins: s.wins, winRate: s.winRate, winLo: s.winLo, winHi: s.winHi, exp: s.exp, expLo: s.expLo, expHi: s.expHi,
      pf: s.pf, netR: s.netR, avgWin: s.avgWin, avgLoss: s.avgLoss, maxDD: s.maxDD, lossStreak: s.maxLoss, curve: s.curve,
      verdict: f?.verdict ?? 'insufficient', vsRest: f?.vsRest ?? null, diff: f?.diff ?? NaN, dLo: f?.dLo ?? NaN, dHi: f?.dHi ?? NaN,
    };
  });
  return { by: COMPARE_MODES[by] ? by : 'hour2', label: mode.label, rows, total, minN, tested: fam.tested, flagged: fam.flagged, expectedChance: fam.expectedChance };
}

// Two chosen groups against each other: difference in expectancy (a − b) with its 95% range.
// verdict: 'a' / 'b' (that group is better: the whole range is on its side), 'unclear', or 'insufficient' below minN.
export function headToHead(decisions, by, a, b, { minN = 30 } = {}) {
  const mode = COMPARE_MODES[by] || COMPARE_MODES.hour2, groups = groupRs(decisions, mode);
  const rsA = groups.get(a) || [], rsB = groups.get(b) || [];
  const c = compareGroups(rsA, rsB, { seed: 221 });
  const enough = rsA.length >= minN && rsB.length >= minN;
  return { ...c, enough, verdict: !enough ? 'insufficient' : c.lo > 0 ? 'a' : c.hi < 0 ? 'b' : 'unclear' };
}

// Day × 2-hour block matrix (local clock) for the visual Best Times Heatmap.
export function dayHourMatrix(decisions) {
  const order = timeOrder('hour2');
  const activeDays = new Set(DAYS.slice(0, 5));
  const activeBlocks = new Set();
  const buckets = new Map();
  for (const d of decisions) {
    const day = dayKey(d.open_time);
    const block = timeKey(d.open_time, 'hour2');
    activeDays.add(day);
    activeBlocks.add(block);
    const k = `${day}|${block}`;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(d.r);
  }
  const days = DAYS.filter(d => activeDays.has(d));
  const blocks = order.filter(b => activeBlocks.has(b));
  const cells = {};
  let maxAbsExp = 0.25;
  for (const [k, rs] of buckets.entries()) {
    const exp = mean(rs);
    const netR = sum(rs);
    const wins = rs.filter(r => r > 0).length;
    cells[k] = { n: rs.length, exp, netR, winRate: rs.length ? (wins / rs.length) * 100 : NaN };
    if (rs.length >= 3 && Math.abs(exp) > maxAbsExp) maxAbsExp = Math.abs(exp);
  }
  return { days, blocks, cells, maxAbsExp };
}
