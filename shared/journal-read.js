// Read-only loading of the journal from an open node:sqlite DatabaseSync.
// Used by the app (Store) and by the MCP connector, which opens the database read-only.
import { DEFAULT_SETTINGS } from './defaults.js';
import { applyAccountRisk } from './decisions.js';
import { applyVolatility } from './fxvol.js';

function groupBy(rows, f) {
  const m = new Map();
  for (const r of rows) { if (!m.has(r.trade_id)) m.set(r.trade_id, []); m.get(r.trade_id).push(f(r)); }
  return m;
}

export function loadTrades(db) {
  const trades = db.prepare(`SELECT t.*, a.name AS account_name, a.login AS account_login, a.broker AS account_broker,
      a.currency AS account_currency, a.active AS account_active, a.server AS account_server, s.name AS setup
    FROM trades t JOIN accounts a ON a.id=t.account_id LEFT JOIN tags s ON s.id=t.setup_tag_id
    ORDER BY t.open_time, t.id`).all();
  const tagM = groupBy(db.prepare('SELECT trade_id, tag_id FROM trade_tags').all(), r => r.tag_id);
  const ruleM = groupBy(db.prepare('SELECT trade_id, tag_id FROM trade_rule_breaks').all(), r => r.tag_id);
  const shotM = groupBy(db.prepare('SELECT trade_id, id, phase, file FROM screenshots ORDER BY id').all(), r => ({ id: r.id, phase: r.phase, file: r.file }));
  for (const t of trades) {
    t.tag_ids = tagM.get(t.id) || [];
    t.rule_break_ids = ruleM.get(t.id) || [];
    t.screenshots = shotM.get(t.id) || [];
    t.chart_timeframes = t.chart_timeframes ? JSON.parse(t.chart_timeframes) : [];
  }
  // FXVolIndex's weekly and monthly figures as they stood when each trade opened (t.vol, or null without a history)
  applyVolatility(trades, loadVolDays(db));
  return applyAccountRisk(trades, loadAccountRisk(db));
}

// FXVolIndex's daily figures (fx_vol_days, 1.18); none in a journal from before then.
export function loadVolDays(db) {
  try { return db.prepare('SELECT * FROM fx_vol_days ORDER BY server, day').all(); } catch { return []; }
}

// Archived accounts (accounts.active = 0, archived in Settings → Accounts) leave the account lists. Their trades stay in
// the journal and count in every statistic unless "Count archived accounts in the statistics" is off; then the app,
// Ask AI and the connector all leave them out. Counted by default: the accounts that get archived are often the ones
// that went badly, so dropping them would flatter the results.
export const isArchived = a => !!a && !a.active;
export function countedTrades(trades, accounts, settings) {
  if (settings?.archivedInStats !== false) return trades;
  const gone = new Set(accounts.filter(isArchived).map(a => a.id));
  return gone.size ? trades.filter(t => !gone.has(t.account_id)) : trades;
}

// Each account's dated planned risk per trade. Empty for journals before schema 6.
export function loadAccountRisk(db) {
  try { return db.prepare('SELECT * FROM account_risk ORDER BY account_id, from_time').all(); } catch { return []; }
}

export function loadSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) { try { out[r.key] = JSON.parse(r.value); } catch { /* ignore */ } }
  return out;
}

// Scanner alerts with the bridge's what-if result (alert_tracks) folded in as `track`. Empty for journals before schema 4.
export const ALERTS_SQL = `SELECT a.*, t.entry AS t_entry, t.stop AS t_stop, t.entry_time AS t_entry_time, t.mfe AS t_mfe, t.mfe_time AS t_mfe_time,
  t.last AS t_last, t.status AS t_status, t.stopped_time AS t_stopped_time, t.until AS t_until
  FROM alerts a LEFT JOIN alert_tracks t ON t.alert_id=a.alert_id ORDER BY a.alert_utc`;
export function alertFromRow(r) {
  const { t_entry, t_stop, t_entry_time, t_mfe, t_mfe_time, t_last, t_status, t_stopped_time, t_until, ...a } = r;
  a.scanner = a.scanner || 'ses';   // journals before 1.17 have only SmaEngulfScanner's alerts
  a.track = t_status ? { entry: t_entry, stop: t_stop, entry_time: t_entry_time, mfe: t_mfe, mfe_time: t_mfe_time, last: t_last,
    status: t_status, stopped_time: t_stopped_time, until: t_until } : null;
  return a;
}
export const ALERT_SHOTS_SQL = 'SELECT id, alert_id, file, created_at FROM alert_screenshots ORDER BY id';
export function withAlertShots(alerts, shots) {
  const by = new Map();
  for (const s of shots) { if (!by.has(s.alert_id)) by.set(s.alert_id, []); by.get(s.alert_id).push(s); }
  for (const a of alerts) a.screenshots = by.get(a.alert_id) || [];
  return alerts;
}
export function loadAlerts(db) {
  let alerts;
  try { alerts = db.prepare(ALERTS_SQL).all().map(alertFromRow); } catch { return []; }
  let shots = [];
  try { shots = db.prepare(ALERT_SHOTS_SQL).all(); } catch { /* a journal from before 1.10 */ }
  return withAlertShots(alerts, shots);
}

export function loadJournal(db) {
  return {
    trades: loadTrades(db),
    accounts: db.prepare('SELECT * FROM accounts ORDER BY id').all(),
    accountRisk: loadAccountRisk(db),
    tags: db.prepare('SELECT * FROM tags ORDER BY kind, sort, id').all(),
    settings: loadSettings(db),
    diary: (() => { try { return db.prepare('SELECT * FROM diary ORDER BY date').all(); } catch { return []; } })(),
    alerts: loadAlerts(db),
    volDays: loadVolDays(db),
  };
}

export function loadTradeExtras(db, id) {
  return {
    deals: db.prepare('SELECT ticket, time, entry, volume, price, profit, commission, swap, fee, reason FROM deals WHERE trade_id=? ORDER BY time, id').all(id),
    sltp: db.prepare('SELECT time, sl, tp FROM sltp_changes WHERE trade_id=? ORDER BY time, id').all(id),
  };
}
