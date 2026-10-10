// One decision, one data point: fills of the same idea on several accounts collapse into one outcome.
// A decision's R is the average R of its fills (risk is a % of each account, so fills should agree closely).

export function decisionOutcomes(trades) {
  const groups = new Map();
  for (const t of trades) {
    if (t.r_multiple == null) continue;
    const key = t.decision_id ?? `t${t.id}`;
    let g = groups.get(key);
    if (!g) { g = { key, rs: [], open_time: t.open_time, fills: [] }; groups.set(key, g); }
    g.rs.push(t.r_multiple);
    g.fills.push(t);
    if (t.open_time < g.open_time) g.open_time = t.open_time;
  }
  return [...groups.values()]
    .map(g => ({ key: g.key, r: g.rs.reduce((a, b) => a + b, 0) / g.rs.length, open_time: g.open_time, fills: g.fills }))
    .sort((a, b) => (a.open_time - b.open_time) || String(a.key).localeCompare(String(b.key)));
}

// Richer decision objects for slicing: labels come from the first fill, tags are the union.
export function buildDecisions(trades) {
  return decisionOutcomes(trades).map(d => {
    const f = d.fills[0];
    const tagIds = new Set(); d.fills.forEach(x => (x.tag_ids || []).forEach(id => tagIds.add(id)));
    const accounts = [...new Set(d.fills.map(x => x.account_id))];
    const markets = [...new Set(d.fills.map(x => x.market))];
    const closes = d.fills.map(x => x.close_time).filter(Boolean);
    return {
      key: d.key, r: d.r, open_time: d.open_time, close_time: closes.length ? Math.max(...closes) : null,
      symbol: f.symbol_norm, direction: f.direction, setup: f.setup, setup_tag_id: f.setup_tag_id, timeframe: f.timeframe,
      market: markets[0], accounts, tag_ids: [...tagIds], fills: d.fills,
      exit_type: f.exit_type, fundamental: f.fundamental,
      hr: d.fills.find(x => x.hr != null)?.hr ?? null, hrv: d.fills.find(x => x.hrv != null)?.hrv ?? null,
      context: d.fills.some(x => x.context === 'complete') ? 'complete' : d.fills.every(x => x.context === 'none') ? 'none' : 'pending',
      rules_followed: d.fills.some(x => x.rules_followed === 0) ? 0 : d.fills.every(x => x.rules_followed === 1) ? 1 : null,
    };
  });
}
