// CSV export of every trade (one row per fill), for spreadsheets or other tools.
export function tradesToCsv(trades, tags) {
  const tagName = new Map(tags.map(t => [t.id, t.name]));
  const iso = ms => (ms ? new Date(ms).toISOString() : '');
  const cols = [
    ['account', t => t.account_name || t.account_login], ['broker', t => t.account_broker], ['position_id', t => t.position_id],
    ['decision_id', t => t.decision_id], ['source', t => t.source], ['status', t => t.status], ['market', t => t.market],
    ['symbol', t => t.symbol], ['direction', t => t.direction], ['volume', t => t.volume],
    ['open_time', t => iso(t.open_time)], ['close_time', t => iso(t.close_time)],
    ['requested_price', t => t.requested_price], ['entry_price', t => t.entry_price], ['exit_price', t => t.exit_price],
    ['sl', t => t.sl_initial], ['tp', t => t.tp_initial], ['exit_type', t => t.exit_type],
    ['balance', t => t.balance_at_entry], ['risk_money', t => t.risk_money], ['risk_incl_commission', t => t.risk_total], ['risk_pct', t => t.risk_pct], ['planned_risk_pct', t => t.planned_risk_pct],
    ['profit', t => t.gross_pnl], ['commission', t => t.commission], ['swap', t => t.swap], ['net_pnl', t => t.net_pnl], ['r', t => t.r_multiple],
    ['mae_stops', t => t.mae_r], ['mfe_stops', t => t.mfe_r], ['held_r', t => t.held_r], ['slippage_pips', t => t.slippage_pips], ['slippage_r', t => t.slippage_r],
    ['timeframe', t => t.timeframe], ['setup', t => t.setup], ['confirmations', t => t.tag_ids.map(id => tagName.get(id)).join('; ')],
    ['rules_followed', t => t.rules_followed], ['rules_broken', t => t.rule_break_ids.map(id => tagName.get(id)).join('; ')],
    ['confidence', t => t.confidence], ['fundamental', t => t.fundamental], ['hr', t => t.hr], ['hrv', t => t.hrv], ['notes', t => t.notes], ['exit_notes', t => t.exit_notes],
  ];
  const esc = v => { if (v == null) return ''; const s = String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.map(c => c[0]).join(','), ...trades.map(t => cols.map(([, f]) => esc(f(t))).join(','))].join('\r\n');
}
