// Read-only loading of the journal from an open node:sqlite DatabaseSync.
// Used by the app (Store) and by the MCP connector, which opens the database read-only.
import { DEFAULT_SETTINGS } from './defaults.js';

function groupBy(rows, f) {
  const m = new Map();
  for (const r of rows) { if (!m.has(r.trade_id)) m.set(r.trade_id, []); m.get(r.trade_id).push(f(r)); }
  return m;
}

export function loadTrades(db) {
  const trades = db.prepare(`SELECT t.*, a.name AS account_name, a.login AS account_login, a.broker AS account_broker,
      a.currency AS account_currency, a.active AS account_active, s.name AS setup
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
  return trades;
}

export function loadSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) { try { out[r.key] = JSON.parse(r.value); } catch { /* ignore */ } }
  return out;
}

export function loadJournal(db) {
  return {
    trades: loadTrades(db),
    accounts: db.prepare('SELECT * FROM accounts ORDER BY id').all(),
    tags: db.prepare('SELECT * FROM tags ORDER BY kind, sort, id').all(),
    settings: loadSettings(db),
    diary: (() => { try { return db.prepare('SELECT * FROM diary ORDER BY date').all(); } catch { return []; } })(),
  };
}

export function loadTradeExtras(db, id) {
  return {
    deals: db.prepare('SELECT ticket, time, entry, volume, price, profit, commission, swap, fee, reason FROM deals WHERE trade_id=? ORDER BY time, id').all(id),
    sltp: db.prepare('SELECT time, sl, tp FROM sltp_changes WHERE trade_id=? ORDER BY time, id').all(id),
  };
}
