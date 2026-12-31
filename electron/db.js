// SQLite storage (Electron's built-in node:sqlite). One file: ledger.db in the data folder.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../shared/defaults.js';
import { loadTrades, loadAccountRisk, ALERTS_SQL, ALERT_SHOTS_SQL, ALERT_REASON_TAGS_SQL, alertFromRow, withAlertShots, withAlertReasonTags } from '../shared/journal-read.js';
import { normaliseBands } from '../shared/flip.js';
import { mergeCoverage } from '../shared/events.js';

const SCHEMA_VERSION = 14; // 2: trades.confidence · 3: trades.commission_est / risk_total (1R includes commission) · 4: scanner alerts · 5: alert screenshots · 6: planned risk per account · 7: …as a $ amount or a % · 8: alerts.scanner / band / width_x · 9: fx_vol_days (1.18.0), dropped again in 1.18.1 · 10: flip plans (account_risk.bands / target / start_balance) · 11: coils (COIL 3+ events) · 12: events (MT5 calendar) + alerts.pdh_room_r · 13: trades.archived + remove BandReversalScanner alerts & archive legacy reversal pattern trades · 14: alert_reason_tags (multiple rejection reasons per alert)

export { DEFAULT_SETTINGS };

const DEFAULT_TAGS = {
  confirmation: ['Higher-TF momentum aligned', 'Lower-TF momentum trigger', 'Pullback entry', 'Break of structure', 'Session timing'],
  setup: ['Momentum continuation', 'Pullback in trend', 'Breakout', 'Break of structure'],
  rule: ['Higher-TF momentum aligned', 'Entry on lower-TF trigger', 'Risk at planned amount', 'No revenge trade after a loss'],
};
// Reasons for not taking a scanner alert; ones starting with "Missed" count as missed, not rejected (shared/alerts.js).
const DEFAULT_REJECT_REASONS = ['Missed (not at the screen)', "Didn't like the chart", 'Spread / news', 'Max trades open', 'Outside my hours'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(
  id INTEGER PRIMARY KEY,
  login TEXT NOT NULL,
  server TEXT NOT NULL DEFAULT '',
  broker TEXT, currency TEXT, name TEXT, trade_mode TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  balance REAL, equity REAL, leverage INTEGER,
  tz_offset_min INTEGER,
  last_seen INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(login, server)
);
CREATE TABLE IF NOT EXISTS decisions(
  id INTEGER PRIMARY KEY,
  symbol TEXT, direction TEXT, open_time INTEGER,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS tags(
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS trades(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  position_id TEXT NOT NULL,
  decision_id INTEGER REFERENCES decisions(id),
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  symbol TEXT NOT NULL, symbol_norm TEXT NOT NULL, market TEXT, direction TEXT NOT NULL,
  volume REAL,
  open_time INTEGER, close_time INTEGER,
  requested_price REAL, entry_price REAL, exit_price REAL,
  sl_initial REAL, tp_initial REAL, sl_current REAL, tp_current REAL,
  exit_type TEXT, partials INTEGER NOT NULL DEFAULT 0,
  balance_at_entry REAL, risk_money REAL, commission_est REAL, risk_total REAL, risk_pct REAL, planned_risk_pct REAL,
  gross_pnl REAL, commission REAL, swap REAL, fee REAL, net_pnl REAL,
  r_multiple REAL,
  spread_points REAL, digits INTEGER, point REAL, tick_size REAL, tick_value REAL,
  slippage_points REAL, slippage_pips REAL, slippage_r REAL,
  mae_price REAL, mfe_price REAL, mae_r REAL, mfe_r REAL,
  held_status TEXT, held_price REAL, held_time INTEGER, held_r REAL,
  timeframe TEXT, chart_timeframes TEXT,
  setup_tag_id INTEGER REFERENCES tags(id),
  notes TEXT, exit_notes TEXT,
  rules_followed INTEGER,
  fundamental TEXT,
  confidence INTEGER,
  hr REAL, hrv REAL,
  context TEXT NOT NULL DEFAULT 'pending',
  exit_reviewed INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  comment TEXT, magic INTEGER,
  created_at INTEGER, updated_at INTEGER,
  UNIQUE(account_id, position_id)
);
CREATE INDEX IF NOT EXISTS ix_trades_open ON trades(open_time);
CREATE INDEX IF NOT EXISTS ix_trades_match ON trades(symbol_norm, direction, open_time);
CREATE INDEX IF NOT EXISTS ix_trades_decision ON trades(decision_id);
CREATE TABLE IF NOT EXISTS deals(
  id INTEGER PRIMARY KEY,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  ticket TEXT NOT NULL, time INTEGER, entry TEXT, volume REAL, price REAL,
  profit REAL, commission REAL, swap REAL, fee REAL, reason TEXT,
  UNIQUE(trade_id, ticket)
);
CREATE TABLE IF NOT EXISTS sltp_changes(
  id INTEGER PRIMARY KEY,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  time INTEGER NOT NULL, sl REAL, tp REAL,
  UNIQUE(trade_id, time, sl, tp)
);
CREATE TABLE IF NOT EXISTS trade_tags(
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY(trade_id, tag_id)
);
CREATE TABLE IF NOT EXISTS trade_rule_breaks(
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY(trade_id, tag_id)
);
CREATE TABLE IF NOT EXISTS screenshots(
  id INTEGER PRIMARY KEY,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  phase TEXT NOT NULL DEFAULT 'entry',
  file TEXT NOT NULL,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS imports(
  id INTEGER PRIMARY KEY,
  file_name TEXT, file_hash TEXT UNIQUE, account_id INTEGER,
  added INTEGER, skipped INTEGER, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS terminals(
  id TEXT PRIMARY KEY,
  account_id INTEGER, last_seen INTEGER, ea_version TEXT, open_positions INTEGER, path TEXT
);
CREATE TABLE IF NOT EXISTS diary(
  date TEXT PRIMARY KEY,
  rating INTEGER,
  notes TEXT,
  created_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS event_log(
  id INTEGER PRIMARY KEY,
  file TEXT, type TEXT, ok INTEGER, message TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS alerts(
  alert_id TEXT PRIMARY KEY,
  scanner TEXT NOT NULL DEFAULT 'ses',
  server TEXT, alert_utc INTEGER NOT NULL, candle_open_utc INTEGER,
  pair TEXT NOT NULL, symbol TEXT, tf TEXT, side TEXT NOT NULL, trigger TEXT,
  close REAL, high REAL, low REAL, close_pct REAL, sma REAL, ema REAL, stoch REAL, pp REAL, band REAL, width_x REAL, csm REAL, fmm REAL, list_mode TEXT,
  pdh_room_r REAL,
  override TEXT, reason_tag_id INTEGER, note TEXT,
  created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_alerts_time ON alerts(alert_utc);
CREATE TABLE IF NOT EXISTS alert_tracks(
  alert_id TEXT PRIMARY KEY,
  entry REAL, stop REAL, entry_time INTEGER, mfe REAL, mfe_time INTEGER, last REAL,
  status TEXT, stopped_time INTEGER, until INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS alert_screenshots(
  id INTEGER PRIMARY KEY,
  alert_id TEXT NOT NULL,
  file TEXT NOT NULL,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_alert_shots ON alert_screenshots(alert_id);
CREATE TABLE IF NOT EXISTS alert_reason_tags(
  alert_id TEXT NOT NULL REFERENCES alerts(alert_id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL,
  PRIMARY KEY(alert_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_alert_reason_tags ON alert_reason_tags(alert_id);
CREATE TABLE IF NOT EXISTS coils(
  coil_key TEXT PRIMARY KEY,
  server TEXT,
  coil_utc INTEGER NOT NULL,
  ccy TEXT NOT NULL,
  side TEXT NOT NULL,
  count INTEGER NOT NULL,
  pairs TEXT NOT NULL,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coils_time ON coils(coil_utc);
CREATE TABLE IF NOT EXISTS events(
  event_key TEXT PRIMARY KEY,
  server TEXT,
  event_utc INTEGER NOT NULL,
  ccy TEXT NOT NULL,
  country TEXT,
  name TEXT NOT NULL,
  imp INTEGER NOT NULL,
  mode INTEGER NOT NULL,
  actual TEXT,
  forecast TEXT,
  previous TEXT,
  revised TEXT,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_time ON events(event_utc);
-- planned risk per trade for one account, in force from from_time (local midnight of the chosen day) until the next entry:
-- either a % of the balance at entry (risk_pct) or a fixed amount in the account's currency (risk_money), commission included
CREATE TABLE IF NOT EXISTS account_risk(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  from_time INTEGER NOT NULL,
  risk_pct REAL,
  risk_money REAL,
  created_at INTEGER,
  UNIQUE(account_id, from_time)
);
`;

// node:sqlite rejects undefined and booleans; normalise parameters.
function clean(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}
function cleanParams(p) {
  if (p == null) return [];
  if (Array.isArray(p)) return p.map(clean);
  if (typeof p === 'object') { const o = {}; for (const k of Object.keys(p)) o[k] = clean(p[k]); return [o]; }
  return [clean(p)];
}

export class Store {
  // appVersion: the Ledger opening the journal (the app passes it; tests and tools usually don't).
  constructor(dataDir, { appVersion } = {}) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'screenshots'), { recursive: true });
    this.file = path.join(dataDir, 'ledger.db');
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
    if (appVersion) this.copyBeforeUpgrade(appVersion);   // before this version changes anything
    this.db.exec(SCHEMA);
    this.migrate();
    this.seed();
    this._cache = new Map();
    if (appVersion) this.run("INSERT OR REPLACE INTO meta(key,value) VALUES('app_version',?)", [appVersion]);
  }

  // A different version of Ledger last used this journal: keep a copy of it exactly as that version left it, in
  // <data folder>/backups (auto-backup.js keeps the newest few). upgradeCopy is the file, when one was made.
  copyBeforeUpgrade(appVersion) {
    let last, trades;
    try {
      last = this.db.prepare("SELECT value FROM meta WHERE key='app_version'").get()?.value;
      trades = this.db.prepare('SELECT COUNT(*) c FROM trades').get().c;
    } catch { return; }   // a new journal: no tables yet
    if (last === appVersion || !trades) return;
    try {
      const dir = path.join(this.dataDir, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `Before upgrade to ${appVersion} ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')}.db`);
      this.backupTo(file);
      this.upgradeCopy = file;
    } catch (e) { console.error('copy before upgrade failed', e); }
  }

  // 'ok', or what SQLite found wrong with the file.
  quickCheck() {
    try { const rows = this.db.prepare('PRAGMA quick_check').all(); return rows.length === 1 ? Object.values(rows[0])[0] : 'the file is damaged'; }
    catch (e) { return e.message; }
  }

  stmt(sql) {
    let s = this._cache?.get(sql);
    if (!s) { s = this.db.prepare(sql); this._cache?.set(sql, s); }
    return s;
  }
  run(sql, p) { return this.stmt(sql).run(...cleanParams(p)); }
  get(sql, p) { return this.stmt(sql).get(...cleanParams(p)); }
  all(sql, p) { return this.stmt(sql).all(...cleanParams(p)); }

  tx(fn) {
    if (this._inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this._inTx = true;
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* already rolled back by SQLite */ } throw e; }
    finally { this._inTx = false; }
  }

  migrate() {
    const row = this.db.prepare("SELECT value FROM meta WHERE key='schema'").get();
    const v = row ? Number(row.value) : 0;
    // Columns added after the first release: CREATE TABLE IF NOT EXISTS leaves an existing journal as it was.
    const cols = new Set(this.db.prepare('PRAGMA table_info(trades)').all().map(c => c.name));
    if (!cols.has('confidence')) this.db.exec('ALTER TABLE trades ADD COLUMN confidence INTEGER');
    if (!cols.has('commission_est')) this.db.exec('ALTER TABLE trades ADD COLUMN commission_est REAL');
    if (!cols.has('risk_total')) this.db.exec('ALTER TABLE trades ADD COLUMN risk_total REAL');
    if (!cols.has('archived')) this.db.exec('ALTER TABLE trades ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
    // 8: which scanner an alert came from (every alert before 1.17 is SmaEngulfScanner's)
    const alertCols = new Set(this.db.prepare('PRAGMA table_info(alerts)').all().map(c => c.name));
    if (!alertCols.has('scanner')) this.db.exec("ALTER TABLE alerts ADD COLUMN scanner TEXT NOT NULL DEFAULT 'ses'");
    if (!alertCols.has('band')) this.db.exec('ALTER TABLE alerts ADD COLUMN band REAL');
    if (!alertCols.has('width_x')) this.db.exec('ALTER TABLE alerts ADD COLUMN width_x REAL');
    if (!alertCols.has('pdh_room_r')) this.db.exec('ALTER TABLE alerts ADD COLUMN pdh_room_r REAL');
    // 7: a plan can be a fixed amount; schema 6 had risk_pct NOT NULL, so the (small) table is rebuilt with its rows
    const riskCols = new Set(this.db.prepare('PRAGMA table_info(account_risk)').all().map(c => c.name));
    if (!riskCols.has('risk_money')) this.tx(() => this.db.exec(`ALTER TABLE account_risk RENAME TO account_risk_6;
      CREATE TABLE account_risk(id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, from_time INTEGER NOT NULL,
        risk_pct REAL, risk_money REAL, created_at INTEGER, UNIQUE(account_id, from_time));
      INSERT INTO account_risk(id, account_id, from_time, risk_pct, created_at) SELECT id, account_id, from_time, risk_pct, created_at FROM account_risk_6;
      DROP TABLE account_risk_6;`));
    // 10: a dated plan can be a flip plan: balance bands (JSON), a target and the balance it started from
    const flipCols = new Set(this.db.prepare('PRAGMA table_info(account_risk)').all().map(c => c.name));
    if (!flipCols.has('bands')) this.db.exec('ALTER TABLE account_risk ADD COLUMN bands TEXT');
    if (!flipCols.has('target')) this.db.exec('ALTER TABLE account_risk ADD COLUMN target REAL');
    if (!flipCols.has('start_balance')) this.db.exec('ALTER TABLE account_risk ADD COLUMN start_balance REAL');
    // 9: 1.18.0's FX volatility at entry was rolled back in 1.18.1; its table of FXVolIndex's daily figures goes too
    this.db.exec('DROP TABLE IF EXISTS fx_vol_days');
    // 13: BandReversalScanner removed — archive legacy reversal-pattern trades (and any BRS-matched trades)
    // so they stay in the journal for reference but never enter calculations, and remove BRS alerts/settings.
    if (v > 0 && v < 13) {
      this.tx(() => {
        this.db.exec(`UPDATE trades SET archived=1
          WHERE setup_tag_id IN (SELECT id FROM tags WHERE kind='setup' AND LOWER(name)='reversal pattern')`);
        this.db.exec(`UPDATE trades SET archived=1
          WHERE decision_id IS NOT NULL AND decision_id IN (SELECT DISTINCT decision_id FROM trades WHERE archived=1 AND decision_id IS NOT NULL)`);
        this.db.exec(`UPDATE trades SET archived=1
          WHERE EXISTS (
            SELECT 1 FROM alerts a
            WHERE a.scanner='brs'
              AND UPPER(trades.symbol_norm)=UPPER(a.pair)
              AND ((a.side='BUY' AND trades.direction='long') OR (a.side='SELL' AND trades.direction='short'))
              AND trades.open_time BETWEEN a.alert_utc - 120000 AND a.alert_utc + 1800000
          )`);
        this.db.exec("DELETE FROM alert_tracks WHERE alert_id LIKE 'BRS:%' OR alert_id IN (SELECT alert_id FROM alerts WHERE scanner='brs')");
        this.db.exec("DELETE FROM alerts WHERE scanner='brs'");
        const offRow = this.db.prepare("SELECT value FROM settings WHERE key='scannerOff'").get();
        if (offRow?.value) {
          try {
            const parsed = JSON.parse(offRow.value);
            if (parsed && typeof parsed === 'object' && 'brs' in parsed) {
              delete parsed.brs;
              this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('scannerOff',?)").run(JSON.stringify(parsed));
            }
          } catch { /* ignore malformed setting */ }
        }
      });
    }
    // 14: multiple rejection reasons per alert (backfill legacy single alerts.reason_tag_id)
    if (v > 0 && v < 14) {
      this.db.exec(`INSERT OR IGNORE INTO alert_reason_tags(alert_id, tag_id)
        SELECT alert_id, reason_tag_id FROM alerts WHERE reason_tag_id IS NOT NULL`);
    }
    // 4: reasons for rejected scanner alerts, added once to journals that existed before
    if (v > 0 && v < 4) this.seedRejectReasons();
    if (v < SCHEMA_VERSION) this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema',?)").run(String(SCHEMA_VERSION));
  }

  seedRejectReasons() {
    if (this.db.prepare("SELECT COUNT(*) c FROM tags WHERE kind='reject'").get().c) return;
    const ins = this.db.prepare('INSERT INTO tags(kind,name,sort) VALUES(?,?,?)');
    DEFAULT_REJECT_REASONS.forEach((nm, i) => ins.run('reject', nm, i));
  }

  // Version of the derived-figure rules the stored R, risk % etc. were computed with (see Ingestor.rederiveAll).
  deriveVersion() { return Number(this.get("SELECT value FROM meta WHERE key='derive'")?.value || 0); }
  setDeriveVersion(n) { this.run("INSERT OR REPLACE INTO meta(key,value) VALUES('derive',?)", [String(n)]); }

  seed() {
    const n = this.db.prepare('SELECT COUNT(*) c FROM tags').get().c;
    if (n === 0) {
      const ins = this.db.prepare('INSERT INTO tags(kind,name,sort) VALUES(?,?,?)');
      for (const [kind, names] of Object.entries(DEFAULT_TAGS)) names.forEach((nm, i) => ins.run(kind, nm, i));
      this.seedRejectReasons();
    }
  }

  close() { try { this.db.close(); } catch { /* already closed */ } }

  // ---------- settings ----------
  getSettings() {
    const out = { ...DEFAULT_SETTINGS };
    for (const r of this.all('SELECT key, value FROM settings')) { try { out[r.key] = JSON.parse(r.value); } catch { /* ignore bad value */ } }
    return out;
  }
  setSettings(patch) {
    this.tx(() => { for (const [k, v] of Object.entries(patch)) this.run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', [k, JSON.stringify(v)]); });
    return this.getSettings();
  }

  // ---------- tags ----------
  listTags() { return this.all('SELECT * FROM tags ORDER BY kind, sort, id'); }
  saveTag({ id, kind, name, archived }) {
    if (id) {
      this.run('UPDATE tags SET name=COALESCE(?,name), archived=COALESCE(?,archived) WHERE id=?', [name ?? null, archived == null ? null : (archived ? 1 : 0), id]);
      return this.get('SELECT * FROM tags WHERE id=?', [id]);
    }
    const sort = (this.get('SELECT MAX(sort) m FROM tags WHERE kind=?', [kind]).m ?? -1) + 1;
    const r = this.run('INSERT INTO tags(kind,name,sort) VALUES(?,?,?)', [kind, name, sort]);
    return this.get('SELECT * FROM tags WHERE id=?', [Number(r.lastInsertRowid)]);
  }
  reorderTags(ids) { this.tx(() => ids.forEach((id, i) => this.run('UPDATE tags SET sort=? WHERE id=?', [i, id]))); }

  // ---------- accounts ----------
  listAccounts() {
    return this.all(`SELECT a.*, (SELECT COUNT(*) FROM trades t WHERE t.account_id=a.id AND COALESCE(t.archived, 0)=0) AS trade_count,
      (SELECT MAX(last_seen) FROM terminals tm WHERE tm.account_id=a.id) AS ea_last_seen FROM accounts a ORDER BY a.id`);
  }
  // Planned risk per trade, per account, dated: a trade uses the entry in force when it opened (see journal-read.js).
  listAccountRisk() { return loadAccountRisk(this.db); }
  // One of: risk_pct (% of the balance at entry), risk_money (a fixed amount), or a flip plan (bands, with target and
  // start_balance, shared/flip.js); setting one clears the others.
  setAccountRisk({ account_id, from_time, risk_pct = null, risk_money = null, bands = null, target = null, start_balance = null }) {
    const flip = Array.isArray(bands) && bands.length ? normaliseBands(bands) : null;
    if (flip?.length) { risk_pct = null; risk_money = null; } else { target = null; start_balance = null; if (risk_money != null) risk_pct = null; }
    this.run(`INSERT INTO account_risk(account_id, from_time, risk_pct, risk_money, bands, target, start_balance, created_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(account_id, from_time) DO UPDATE SET risk_pct=excluded.risk_pct, risk_money=excluded.risk_money, bands=excluded.bands,
        target=excluded.target, start_balance=excluded.start_balance`,
      [account_id, from_time, risk_pct, risk_money, flip?.length ? JSON.stringify(flip) : null, target, start_balance, Date.now()]);
  }
  removeAccountRisk(id) { this.run('DELETE FROM account_risk WHERE id=?', [id]); }
  updateAccount({ id, name, active, kind }) {
    this.run('UPDATE accounts SET name=COALESCE(?,name), active=COALESCE(?,active), trade_mode=COALESCE(?,trade_mode) WHERE id=?',
      [name ?? null, active == null ? null : (active ? 1 : 0), kind ?? null, id]);
  }
  // A new trade on an archived account means it's in use again: bring it back. True when it was archived.
  unarchiveAccount(id) { return this.run('UPDATE accounts SET active=1 WHERE id=? AND active=0', [id]).changes > 0; }
  ensureAccount(a) {
    const login = String(a.login), server = a.server || '';
    let row = this.get('SELECT * FROM accounts WHERE login=? AND server=?', [login, server]);
    if (!row && !server) {
      // no server given (CSV import): use the account with this login only when exactly one exists, since two
      // brokers can issue the same login number
      const same = this.all('SELECT * FROM accounts WHERE login=?', [login]);
      if (same.length === 1) row = same[0];
    }
    if (!row && server) {
      // an imported account may have been created without a server name
      row = this.get("SELECT * FROM accounts WHERE login=? AND server=''", [login]);
      if (row) this.run('UPDATE accounts SET server=? WHERE id=?', [server, row.id]);
    }
    const now = Date.now();
    if (!row) {
      const r = this.run(`INSERT INTO accounts(login,server,broker,currency,trade_mode,balance,equity,leverage,tz_offset_min,last_seen,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [login, server, a.company || a.broker || null, a.currency || null, a.trade_mode || null,
        a.balance ?? null, a.equity ?? null, a.leverage ?? null, a.tz_offset_min ?? null, a.live ? now : null, now]);
      return { id: Number(r.lastInsertRowid), created: true };
    }
    this.run(`UPDATE accounts SET broker=COALESCE(?,broker), currency=COALESCE(?,currency), trade_mode=COALESCE(trade_mode,?),
      balance=COALESCE(?,balance), equity=COALESCE(?,equity), leverage=COALESCE(?,leverage), tz_offset_min=COALESCE(?,tz_offset_min),
      last_seen=CASE WHEN ? THEN ? ELSE last_seen END WHERE id=?`,
      [a.company || a.broker || null, a.currency || null, a.trade_mode || null, a.balance ?? null, a.equity ?? null, a.leverage ?? null,
        a.tz_offset_min ?? null, a.live ? 1 : 0, now, row.id]);
    return { id: row.id, created: false };
  }

  // ---------- trades ----------
  tradeByPosition(accountId, positionId) { return this.get('SELECT * FROM trades WHERE account_id=? AND position_id=?', [accountId, String(positionId)]); }
  trade(id) { return this.get('SELECT * FROM trades WHERE id=?', [id]); }

  insertTrade(t) {
    const cols = Object.keys(t);
    const r = this.run(`INSERT INTO trades(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, cols.map(c => t[c]));
    return Number(r.lastInsertRowid);
  }
  updateTrade(id, patch) {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    this.run(`UPDATE trades SET ${cols.map(c => c + '=?').join(',')}, updated_at=? WHERE id=?`, [...cols.map(c => patch[c]), Date.now(), id]);
  }

  // All trades with their tags, screenshots and account labels, for the UI.
  listTrades() { return loadTrades(this.db); }
  openTradeCount() { return this.get("SELECT COUNT(*) n FROM trades WHERE status='open' AND COALESCE(archived, 0)=0").n; }

  tradeDetail(id) {
    const t = this.trade(id);
    if (!t) return null;
    t.deals = this.all('SELECT * FROM deals WHERE trade_id=? ORDER BY time, id', [id]);
    t.sltp = this.all('SELECT * FROM sltp_changes WHERE trade_id=? ORDER BY time, id', [id]);
    t.siblings = t.decision_id ? this.all(`SELECT t.id, t.account_id, a.name AS account_name, a.login AS account_login, t.r_multiple, t.net_pnl, t.status
      FROM trades t JOIN accounts a ON a.id=t.account_id WHERE t.decision_id=? ORDER BY t.id`, [t.decision_id]) : [];
    return t;
  }

  setTradeTags(tradeId, tagIds) {
    this.run('DELETE FROM trade_tags WHERE trade_id=?', [tradeId]);
    for (const tid of tagIds || []) this.run('INSERT OR IGNORE INTO trade_tags(trade_id,tag_id) VALUES(?,?)', [tradeId, tid]);
  }
  setRuleBreaks(tradeId, tagIds) {
    this.run('DELETE FROM trade_rule_breaks WHERE trade_id=?', [tradeId]);
    for (const tid of tagIds || []) this.run('INSERT OR IGNORE INTO trade_rule_breaks(trade_id,tag_id) VALUES(?,?)', [tradeId, tid]);
  }
  addScreenshot(tradeId, file, phase = 'entry') {
    this.run('INSERT INTO screenshots(trade_id,phase,file,created_at) VALUES(?,?,?,?)', [tradeId, phase, file, Date.now()]);
  }
  removeScreenshot(id) { this.run('DELETE FROM screenshots WHERE id=?', [id]); }

  decisionTrades(decisionId) { return this.all('SELECT * FROM trades WHERE decision_id=? ORDER BY id', [decisionId]); }

  newDecision(t) {
    const r = this.run('INSERT INTO decisions(symbol,direction,open_time,created_at) VALUES(?,?,?,?)', [t.symbol_norm, t.direction, t.open_time, Date.now()]);
    return Number(r.lastInsertRowid);
  }
  pruneDecisions() { this.run('DELETE FROM decisions WHERE id NOT IN (SELECT DISTINCT decision_id FROM trades WHERE decision_id IS NOT NULL)'); }

  logEvent(file, type, ok, message) {
    this.run('INSERT INTO event_log(file,type,ok,message,created_at) VALUES(?,?,?,?,?)', [file, type, ok ? 1 : 0, message || null, Date.now()]);
    this.run('DELETE FROM event_log WHERE id < (SELECT MAX(id) - 2000 FROM event_log)');
  }
  recentEvents(limit = 50) { return this.all('SELECT * FROM event_log ORDER BY id DESC LIMIT ?', [limit]); }

  upsertTerminal(t) {
    this.run(`INSERT INTO terminals(id,account_id,last_seen,ea_version,open_positions,path) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id, last_seen=MAX(COALESCE(last_seen, 0), excluded.last_seen), ea_version=excluded.ea_version,
      open_positions=excluded.open_positions, path=excluded.path`, [t.id, t.account_id, t.last_seen, t.ea_version, t.open_positions, t.path]);
  }
  listTerminals() {
    return this.all(`SELECT tm.*, a.login, a.server, a.name AS account_name, a.broker FROM terminals tm LEFT JOIN accounts a ON a.id=tm.account_id ORDER BY tm.last_seen DESC`);
  }

  // ---------- diary (session review notes, one entry per day) ----------
  listDiary() { return this.all('SELECT * FROM diary ORDER BY date DESC'); }
  saveDiary({ date, rating, notes }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('bad date');
    const empty = !rating && !(notes || '').trim();
    if (empty) { this.run('DELETE FROM diary WHERE date=?', [date]); return null; }
    const now = Date.now();
    this.run(`INSERT INTO diary(date,rating,notes,created_at,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(date) DO UPDATE SET rating=excluded.rating, notes=excluded.notes, updated_at=excluded.updated_at`,
      [date, rating || null, notes || null, now, now]);
    return this.get('SELECT * FROM diary WHERE date=?', [date]);
  }

  // ---------- scanner alerts (SmaEngulfScanner's alert logs) ----------
  // Lines from the CSV, keyed by alert_id: re-reading the file updates them but never Galib's override / reason / note.
  upsertAlerts(rows) {
    const now = Date.now();
    let added = 0;
    this.tx(() => {
      for (const a of rows) {
        const had = this.get('SELECT 1 x FROM alerts WHERE alert_id=?', [a.alert_id]);
        this.run(`INSERT INTO alerts(alert_id,scanner,server,alert_utc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,band,width_x,csm,fmm,list_mode,pdh_room_r,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(alert_id) DO UPDATE SET scanner=excluded.scanner, server=excluded.server, alert_utc=excluded.alert_utc, candle_open_utc=excluded.candle_open_utc,
            pair=excluded.pair, symbol=excluded.symbol, tf=excluded.tf, side=excluded.side, trigger=excluded.trigger, close=excluded.close,
            high=excluded.high, low=excluded.low, close_pct=excluded.close_pct, sma=excluded.sma, ema=excluded.ema, stoch=excluded.stoch,
            pp=excluded.pp, band=excluded.band, width_x=excluded.width_x, csm=excluded.csm, fmm=excluded.fmm, list_mode=excluded.list_mode,
            pdh_room_r=COALESCE(excluded.pdh_room_r, pdh_room_r)`,
          [a.alert_id, a.scanner || 'ses', a.server, a.alert_utc, a.candle_open_utc, a.pair, a.symbol, a.tf, a.side, a.trigger, a.close, a.high, a.low, a.close_pct,
            a.sma ?? null, a.ema ?? null, a.stoch, a.pp ?? null, a.band ?? null, a.width_x ?? null, a.csm, a.fmm, a.list_mode, a.pdh_room_r ?? null, now, now]);
        if (!had) added++;
      }
    });
    return added;
  }
  listAlerts() {
    return withAlertReasonTags(
      withAlertShots(this.all(ALERTS_SQL).map(alertFromRow), this.all(ALERT_SHOTS_SQL)),
      this.all(ALERT_REASON_TAGS_SQL),
    );
  }
  upsertCoils(rows) {
    if (!rows?.length) return 0;
    const now = Date.now();
    let added = 0;
    this.tx(() => {
      for (const c of rows) {
        const had = this.get('SELECT 1 x FROM coils WHERE coil_key=?', [c.coil_key]);
        const pairs = Array.isArray(c.pairs) ? c.pairs.join('|') : String(c.pairs || '');
        this.run(`INSERT INTO coils(coil_key,server,coil_utc,ccy,side,count,pairs,created_at)
          VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(coil_key) DO UPDATE SET server=excluded.server, coil_utc=excluded.coil_utc,
            ccy=excluded.ccy, side=excluded.side, count=excluded.count, pairs=excluded.pairs`,
          [c.coil_key, c.server || '', c.coil_utc, c.ccy, c.side, c.count, pairs, now]);
        if (!had) added++;
      }
    });
    return added;
  }
  listCoils() {
    return this.all('SELECT coil_key, server, coil_utc, ccy, side, count, pairs FROM coils ORDER BY coil_utc')
      .map(c => ({ ...c, pairs: c.pairs ? c.pairs.split('|').filter(Boolean) : [] }));
  }
  upsertEvents(rows, coverageRange = null) {
    const now = Date.now();
    let changed = 0;
    this.tx(() => {
      for (const e of rows || []) {
        const cur = this.get('SELECT actual, forecast, previous, revised, name, imp, mode, country FROM events WHERE event_key=?', [e.event_key]);
        if (cur && cur.actual === (e.actual ?? '') && cur.forecast === (e.forecast ?? '') &&
            cur.previous === (e.previous ?? '') && cur.revised === (e.revised ?? '') &&
            cur.name === (e.name ?? '') && cur.imp === e.imp && cur.mode === e.mode && cur.country === (e.country ?? '')) continue;
        this.run(`INSERT INTO events(event_key,server,event_utc,ccy,country,name,imp,mode,actual,forecast,previous,revised,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(event_key) DO UPDATE SET server=excluded.server, event_utc=excluded.event_utc, ccy=excluded.ccy,
            country=excluded.country, name=excluded.name, imp=excluded.imp, mode=excluded.mode,
            actual=excluded.actual, forecast=excluded.forecast, previous=excluded.previous, revised=excluded.revised, updated_at=excluded.updated_at`,
          [e.event_key, e.server || '', e.event_utc, e.ccy, e.country || '', e.name || '', e.imp, e.mode ?? 0,
            e.actual ?? '', e.forecast ?? '', e.previous ?? '', e.revised ?? '', now, now]);
        changed++;
      }
      if (Array.isArray(coverageRange) && Number.isFinite(coverageRange[0]) && Number.isFinite(coverageRange[1])) {
        const merged = mergeCoverage(this.calendarCoverage(), coverageRange);
        this.run("INSERT OR REPLACE INTO meta(key,value) VALUES('calendar_coverage',?)", [JSON.stringify(merged)]);
      }
    });
    return changed;
  }
  listEvents() {
    return this.all('SELECT event_key, server, event_utc, ccy, country, name, imp, mode, actual, forecast, previous, revised FROM events ORDER BY event_utc');
  }
  calendarCoverage() {
    const r = this.get("SELECT value FROM meta WHERE key='calendar_coverage'");
    try { const arr = r?.value ? JSON.parse(r.value) : []; return Array.isArray(arr) ? arr : []; } catch { return []; }
  }
  // A screenshot for a setup is kept on its first alert (setupsOf gathers them from all its alerts).
  addAlertScreenshot(alertId, file) {
    this.run('INSERT INTO alert_screenshots(alert_id,file,created_at) VALUES(?,?,?)', [alertId, file, Date.now()]);
  }
  removeAlertScreenshot(id) { this.run('DELETE FROM alert_screenshots WHERE id=?', [id]); }
  // Galib's choices for one setup's alerts: override 'taken' | 'rejected' | null (automatic), reasons, note.
  updateAlerts(ids, patch) {
    if (!ids?.length || !patch) return;
    if ('override' in patch && ![null, 'taken', 'rejected'].includes(patch.override)) throw new Error('bad override');
    const hasReasonIds = 'reason_tag_ids' in patch;
    const hasReasonId = 'reason_tag_id' in patch;
    let reasonIds = null;
    if (hasReasonIds) {
      reasonIds = [...new Set((patch.reason_tag_ids || []).map(Number).filter(Number.isFinite))];
    } else if (hasReasonId) {
      const n = patch.reason_tag_id != null ? Number(patch.reason_tag_id) : null;
      reasonIds = Number.isFinite(n) ? [n] : [];
    }
    const cols = [];
    const vals = [];
    if ('override' in patch) { cols.push('override'); vals.push(patch.override ?? null); }
    if (reasonIds !== null) { cols.push('reason_tag_id'); vals.push(reasonIds[0] ?? null); }
    if ('note' in patch) { cols.push('note'); vals.push(patch.note ?? null); }
    if (!cols.length) return;
    const now = Date.now();
    this.tx(() => {
      for (const id of ids) {
        this.run(`UPDATE alerts SET ${cols.map(c => c + '=?').join(', ')}, updated_at=? WHERE alert_id=?`, [...vals, now, id]);
        if (reasonIds !== null) {
          this.run('DELETE FROM alert_reason_tags WHERE alert_id=?', [id]);
          for (const tid of reasonIds) {
            this.run('INSERT OR IGNORE INTO alert_reason_tags(alert_id,tag_id) SELECT alert_id, ? FROM alerts WHERE alert_id=?', [tid, id]);
          }
        }
      }
    });
  }
  // What-if from the bridge (alert_track events). A later event replaces an earlier one; a final one is never replaced.
  upsertAlertTrack(p) {
    const cur = this.get('SELECT status, mfe FROM alert_tracks WHERE alert_id=?', [p.id]);
    if (cur && cur.status !== 'tracking') return false;
    this.run(`INSERT INTO alert_tracks(alert_id,entry,stop,entry_time,mfe,mfe_time,last,status,stopped_time,until,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(alert_id) DO UPDATE SET entry=excluded.entry, stop=excluded.stop, entry_time=excluded.entry_time,
        mfe=CASE WHEN excluded.mfe IS NULL THEN mfe ELSE MAX(COALESCE(mfe, -1e9), excluded.mfe) END,
        mfe_time=CASE WHEN excluded.mfe IS NULL THEN mfe_time WHEN excluded.mfe >= COALESCE(mfe, -1e9) THEN excluded.mfe_time ELSE mfe_time END,
        last=excluded.last, status=excluded.status,
        stopped_time=excluded.stopped_time, until=excluded.until, updated_at=excluded.updated_at`,
      [p.id, p.entry, p.stop, p.entry_time, p.mfe, p.mfe_time, p.last, p.status, p.stopped_time || null, p.until, Date.now()]);
    return true;
  }
  // Alerts the bridge still has to work out: no final result yet.
  alertsToTrack() {
    return this.all(`SELECT a.alert_id, a.scanner, a.server, a.symbol, a.side, a.alert_utc, a.low, a.high, a.tf, a.candle_open_utc FROM alerts a
      LEFT JOIN alert_tracks t ON t.alert_id=a.alert_id WHERE t.status IS NULL OR t.status='tracking' ORDER BY a.alert_utc`);
  }

  backupTo(file) {
    // VACUUM INTO writes a consistent, compact copy even while the database is in use.
    if (fs.existsSync(file)) fs.unlinkSync(file);
    this.db.prepare('VACUUM INTO ?').run(file);
  }
}
