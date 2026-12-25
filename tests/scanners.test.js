// Scanner alerts (SmaEngulfScanner) and v1.27.0 BandReversalScanner removal + trade archiving (schema 13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseAlertsCsv, scannerFileKind, scannerOn, setScannerOn, countedAlerts, alertCounted,
  scannerHealth, scannerHealthText, ledgerServers, SCANNERS,
} from '../shared/alerts.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { AlertsWatcher, AlertWatchList, scannerDirFor } from '../electron/alerts-watch.js';
import { loadJournal, countedTrades } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const SES_LOG = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode\r\n' +
  'EURCHF-M30-202610260330,2026-10-26 04:00:00,2026-10-26 08:00:00,2026-10-26 03:30:00,EURCHF,EURCHF,M30,BUY,engulfing,0.92449,0.92450,0.92412,97,0.92422,0.92414,15.8,0.92269,+1,+1,CSM and FMM lists\r\n' +
  'AUDNZD-M5-202610260115,2026-10-26 01:20:02,2026-10-26 05:20:02,2026-10-26 01:15:00,AUDNZD,AUDNZD,M5,BUY,engulfing,1.09010,1.09030,1.08950,91,1.08960,1.08955,12.5,1.08900,+1,?,on neither list\r\n';

const ACCT = { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 };

test('only SmaEngulfScanner is configured; legacy brs alerts are ignored everywhere', () => {
  assert.deepEqual(SCANNERS.map(s => s.id), ['ses']);
  const ses = parseAlertsCsv(SES_LOG, 'FusionMarkets-Demo');
  assert.equal(ses.length, 2);
  assert.equal(ses[0].alert_id, 'EURCHF-M30-202610260330');
  assert.equal(ses[0].scanner, 'ses');
  assert.equal(ses[1].fmm, null, 'a list still loading ("?") is no value');
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo_alerts.csv', 'ses'), { kind: 'alerts', server: 'FusionMarkets-Demo' });
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo.csv', 'ses'), { kind: 'oldlog', server: 'FusionMarkets-Demo' });
  assert.equal(ledgerServers(ses, 0)[0].last_alert, 'EURCHF-M30-202610260330');
  assert.equal(alertCounted({ scanner: 'brs', alert_utc: Date.now() }, {}), false, 'legacy brs alerts never count');
});

test('on / off: alerts from while SmaEngulfScanner was off are left out, earlier ones stay, a slip of the switch is forgotten', () => {
  const t0 = Date.UTC(2026, 10, 11, 0);
  let s = {};
  assert.equal(scannerOn('ses', s), true);
  s = { scannerOff: setScannerOn(s, 'ses', false, t0) };
  assert.equal(scannerOn('ses', s), false);
  const at = h => ({ scanner: 'ses', alert_utc: t0 + h * 3600000 });
  assert.equal(alertCounted(at(-1), s), true, 'from before it was turned off');
  assert.equal(alertCounted(at(2), s), false);
  s = { scannerOff: setScannerOn(s, 'ses', true, t0 + 5 * 3600000) };
  assert.equal(scannerOn('ses', s), true);
  assert.deepEqual(countedAlerts([at(-1), at(2), at(6)], s).map(a => a.alert_utc), [t0 - 3600000, t0 + 6 * 3600000],
    'back on: alerts from then count again, the ones while it was off stay out');
  const slip = setScannerOn({ scannerOff: setScannerOn({}, 'ses', false, t0) }, 'ses', true, t0 + 20000);
  assert.deepEqual(slip.ses, [], 'off and on again within a minute leaves nothing out');
  assert.deepEqual(setScannerOn(s, 'ses', true, t0 + 9e6), s.scannerOff, 'turning on a scanner that is on changes nothing');
});

test('scanner health for SmaEngulfScanner', () => {
  const now = Date.UTC(2026, 10, 11, 3);
  const mt5 = { known: true, terminals: [{ id: 'ABC', name: 'Fusion Markets MetaTrader 5', started: now - 3600000 }] };
  const log = [{ kind: 'alerts', server: 'FusionMarkets-Demo', mtime: now - 60000 }];
  const old = scannerHealth({ scanner: 'ses', files: log, installed: '1.38', mt5, now })[0];
  assert.equal(old.state, 'old', 'SmaEngulfScanner\'s link came with 1.21');
  assert.match(scannerHealthText(old).title, /SmaEngulfScanner/);
  const live = scannerHealth({ scanner: 'ses', statuses: [{ v: 1, scanner: '1.38', server: 'FusionMarkets-Demo', terminal: 'ABC', sent: now - 5000, alerts_today: 2 }], installed: '1.38', mt5, now })[0];
  assert.equal(scannerHealthText(live).text, 'SMA engulf · live · 2 today');
});

function folders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-scanners-'));
  const bridgeDir = path.join(root, 'Common', 'Files', 'TradeJournal');
  const store = new Store(path.join(root, 'data'));
  const dir = scannerDirFor(bridgeDir, SCANNERS[0]);
  fs.mkdirSync(dir, { recursive: true });
  return { root, bridgeDir, store, dir };
}

test('SmaEngulfScanner watcher reads alerts, writes watch list and ledger.txt, and stops when turned off', () => {
  const f = folders();
  assert.equal(path.basename(f.dir), 'SmaEngulfScanner');
  fs.writeFileSync(path.join(f.dir, 'FusionMarkets-Demo_alerts.csv'), SES_LOG);
  const list = new AlertWatchList(f.bridgeDir, f.store);
  const w = new AlertsWatcher({
    scanner: SCANNERS[0], dir: f.dir, bridgeDir: f.bridgeDir, store: f.store, version: '1.27.0',
    installed: () => null, watchList: list, isOn: () => scannerOn('ses', f.store.getSettings()),
  });
  w.poll();
  assert.deepEqual(f.store.listAlerts().map(a => a.alert_id).sort(), ['AUDNZD-M5-202610260115', 'EURCHF-M30-202610260330']);
  const watch = () => fs.readFileSync(path.join(f.bridgeDir, 'alert_watch.csv'), 'latin1');
  assert.equal(watch().split('\r\n').filter(Boolean).length, 1 + 2);
  const ledgerTxt = fs.readFileSync(path.join(f.dir, 'ledger.txt'), 'latin1');
  assert.match(ledgerTxt, /FusionMarkets-Demo\.last_alert=EURCHF-M30-202610260330/);

  // turned off: stops reading and excludes alerts from while off
  f.store.setSettings({ scannerOff: setScannerOn({}, 'ses', false, Date.UTC(2026, 9, 26, 2, 0)) });
  fs.appendFileSync(path.join(f.dir, 'FusionMarkets-Demo_alerts.csv'),
    'GBPJPY-M5-202610260500,2026-10-26 05:05:01,2026-10-26 09:05:01,2026-10-26 05:00:00,GBPJPY,GBPJPY,M5,SELL,engulfing,199.1,199.3,199.0,90,199.25,199.2,85,199.5,-1,-1,CSM\r\n');
  w.poll();
  assert.equal(f.store.listAlerts().length, 2, 'not read while off');
  assert.ok(!watch().includes('EURCHF'), 'alerts from while off leave alert_watch.csv');
  assert.ok(watch().includes('AUDNZD'), 'earlier alert stays');
  assert.equal(w.status().files.length, 0);
  assert.equal(countedAlerts(f.store.listAlerts(), f.store.getSettings()).length, 1);
  f.store.close();
});

test('a journal from 1.16 upgrades cleanly to schema 13', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-scanners-old-'));
  const s = new Store(dir);
  s.upsertAlerts(parseAlertsCsv(SES_LOG, 'FusionMarkets-Demo'));
  s.close();
  const db = new DatabaseSync(path.join(dir, 'ledger.db'));
  db.exec("ALTER TABLE alerts DROP COLUMN scanner; ALTER TABLE alerts DROP COLUMN band; ALTER TABLE alerts DROP COLUMN width_x; UPDATE meta SET value='7' WHERE key='schema';");
  db.close();
  const again = new Store(dir);
  assert.deepEqual(again.listAlerts().map(a => [a.alert_id, a.scanner]), [
    ['AUDNZD-M5-202610260115', 'ses'],
    ['EURCHF-M30-202610260330', 'ses'],
  ]);
  assert.equal(again.get("SELECT value FROM meta WHERE key='schema'").value, '13');
  again.close();
});

test('schema 13 removes legacy brs alerts and archives reversal pattern trades out of all calculations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-brs-archive-'));
  const store = new Store(dir);
  const ing = new Ingestor(store);
  const tags = store.listTags();
  const revTag = tags.find(t => t.kind === 'setup' && t.name.toLowerCase() === 'reversal pattern')
    || store.saveTag({ kind: 'setup', name: 'reversal pattern' });
  const contTag = store.saveTag({ kind: 'setup', name: 'trend continuation' });

  const tBase = Date.UTC(2026, 10, 11, 5, 25);
  const placeClosed = (id, sym, openT, pnl, setupId) => {
    ing.handle({
      type: 'open', account: ACCT,
      position: { id, symbol: sym, direction: 'long', volume: 1, open_time: openT, entry_price: 1.1, sl_initial: 1.099, risk_money: 100, balance: 10000, digits: 5, point: 0.00001 },
    });
    ing.handle({
      type: 'close', account: ACCT,
      position: { id, symbol: sym, direction: 'long', volume: 1, open_time: openT, close_time: openT + 600000, entry_price: 1.1, exit_price: pnl > 0 ? 1.102 : 1.099, sl_initial: 1.099, risk_money: 100, gross_profit: pnl, commission: 0, swap: 0, fee: 0, exit_reason: pnl > 0 ? 'tp' : 'sl', balance: 10000 + pnl, digits: 5, point: 0.00001, deals: [] },
    });
    const tr = store.listTrades().find(x => x.position_id === id);
    ing.editTrade(tr.id, { setup_tag_id: setupId });
    return tr.id;
  };

  const revId = placeClosed('701', 'EURNZD', tBase, -100, revTag.id);
  const contId = placeClosed('702', 'EURUSD', tBase + 7200000, 200, contTag.id);

  // Simulate pre-v1.27 schema 12 DB with a legacy brs alert + brs scannerOff entry + brs track
  store.upsertAlerts([
    ...parseAlertsCsv(SES_LOG, 'S'),
    { alert_id: 'BRS:EURNZD-M5-202611110515', scanner: 'brs', server: 'S', alert_utc: tBase - 60000, candle_open_utc: tBase - 360000, pair: 'EURNZD', symbol: 'EURNZD', tf: 'M5', side: 'BUY', trigger: 'engulfing', close: 1.1, high: 1.101, low: 1.099, close_pct: 90, stoch: 12, csm: 0, fmm: 0, list_mode: '' },
  ]);
  store.upsertAlertTrack({ id: 'BRS:EURNZD-M5-202611110515', entry: 1.1, stop: 1.099, entry_time: tBase, mfe: 0.5, mfe_time: tBase + 1000, last: -1, status: 'stop', stopped_time: tBase + 2000, until: tBase + 3000 });
  store.setSettings({ scannerOff: { brs: [[tBase + 86400000, null]] } });
  store.close();

  const raw = new DatabaseSync(path.join(dir, 'ledger.db'));
  raw.exec("UPDATE meta SET value='12' WHERE key='schema'; UPDATE trades SET archived=0;");
  raw.close();

  // Reopen with Store -> runs schema 13 migration
  const upgraded = new Store(dir);
  const allTrades = upgraded.listTrades();
  assert.equal(allTrades.find(t => t.id === revId).archived, 1, 'reversal pattern trade is archived');
  assert.equal(allTrades.find(t => t.id === contId).archived, 0, 'trend continuation trade stays active');
  assert.equal(upgraded.listAlerts().some(a => a.scanner === 'brs'), false, 'brs alerts removed');
  assert.equal(upgraded.all("SELECT * FROM alert_tracks WHERE alert_id LIKE 'BRS:%'").length, 0, 'brs tracks removed');
  assert.equal('brs' in (upgraded.getSettings().scannerOff || {}), false, 'brs removed from scannerOff');
  assert.equal(upgraded.listAccounts()[0].trade_count, 1, 'account trade_count excludes archived trades');

  // Verify calculations and AI tools exclude archived trades
  const j = loadJournal(upgraded.db);
  assert.deepEqual(countedTrades(j.trades, j.accounts, j.settings).map(t => t.id), [contId]);
  const stats = runTool(j, 'get_summary_stats', {});
  assert.equal(stats.decisions, 1, 'archived trade excluded from summary stats');
  assert.equal(stats.net_r, 2, 'only the +2R trend continuation trade counts');
  assert.equal(stats.archived_trades.fills, 1);
  assert.equal(stats.archived_trades.counted_in_statistics, false);

  const list = runTool(j, 'list_trades', {});
  assert.deepEqual(list.trades.map(t => t.id), [contId]);

  const rej = runTool(j, 'get_rejected_trades', {});
  assert.equal(rej.scanner, 'SmaEngulfScanner');
  assert.equal(rej.setups, 2);

  // Unarchive via Ingestor.editTrade brings it back cleanly
  const ing2 = new Ingestor(upgraded);
  ing2.editTrade(revId, { archived: false });
  assert.equal(upgraded.listTrades().find(t => t.id === revId).archived, 0);
  assert.equal(runTool(loadJournal(upgraded.db), 'get_summary_stats', {}).decisions, 2);

  upgraded.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
