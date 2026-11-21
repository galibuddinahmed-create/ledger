// Two scanners (1.17): BandReversalScanner's alerts beside SmaEngulfScanner's, kept apart, each turned on or off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseAlertsCsv, scannerFileKind, setupsOf, matchAlerts, scannerOn, setScannerOn, countedAlerts, alertCounted, scannerHealth,
  scannerHealthText, ledgerServers, SCANNERS } from '../shared/alerts.js';
import { Store } from '../electron/db.js';
import { AlertsWatcher, AlertWatchList, scannerDirFor } from '../electron/alerts-watch.js';
import { loadJournal } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const SES_LOG = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode\r\n' +
  'EURCHF-M30-202610260330,2026-10-26 04:00:00,2026-10-26 08:00:00,2026-10-26 03:30:00,EURCHF,EURCHF,M30,BUY,engulfing,0.92449,0.92450,0.92412,97,0.92422,0.92414,15.8,0.92269,+1,+1,CSM and FMM lists\r\n';
// BandReversalScanner 1.01's LogAlert: band / width_x where SmaEngulfScanner has sma / ema / pp
const BRS_HEAD = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,band,width_x,stoch,csm,fmm,list_mode\r\n';
const BRS_LOG = BRS_HEAD +
  'EURCHF-M30-202610260330,2026-10-26 04:00:03,2026-10-26 08:00:03,2026-10-26 03:30:00,EURCHF,EURCHF,M30,SELL,engulfing,0.92400,0.92470,0.92390,88,0.92455,1.84,86.0,0,0,on neither list\r\n' +
  'AUDNZD-M5-202610260115,2026-10-26 01:20:02,2026-10-26 05:20:02,2026-10-26 01:15:00,AUDNZD,AUDNZD,M5,BUY,3-candle engulfing,1.09010,1.09030,1.08950,91,1.08960,1.62,12.5,0,?,on neither list\r\n';

test('BandReversalScanner log: its own fields, ids that never collide with SmaEngulfScanner\'s', () => {
  const brs = parseAlertsCsv(BRS_LOG, 'FusionMarkets-Demo', { scanner: 'brs' });
  const ses = parseAlertsCsv(SES_LOG, 'FusionMarkets-Demo');
  assert.equal(brs.length, 2);
  assert.deepEqual([brs[0].alert_id, brs[0].scanner, brs[0].side, brs[0].band, brs[0].width_x, brs[0].stoch, brs[0].sma],
    ['BRS:EURCHF-M30-202610260330', 'brs', 'SELL', 0.92455, 1.84, 86, null]);
  assert.equal(brs[1].fmm, null, 'a list still loading ("?") is no value');
  assert.equal(ses[0].alert_id, 'EURCHF-M30-202610260330', 'SmaEngulfScanner keeps its ids, as in every journal before');
  assert.equal(ses[0].scanner, 'ses');
  assert.notEqual(brs[0].alert_id, ses[0].alert_id, 'the same pair, timeframe and candle from both scanners are two alerts');
  // its folder has no every-signal log
  assert.equal(scannerFileKind('FusionMarkets-Demo.csv', 'brs'), null);
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo_alerts.csv', 'brs'), { kind: 'alerts', server: 'FusionMarkets-Demo' });
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo.csv', 'ses'), { kind: 'oldlog', server: 'FusionMarkets-Demo' });
  // ledger.txt names the alert as the scanner wrote it
  assert.equal(ledgerServers(brs, 0)[0].last_alert, 'EURCHF-M30-202610260330');
});

test('setups never mix scanners; one trade still answers both', () => {
  const alerts = [...parseAlertsCsv(SES_LOG, 'S'), ...parseAlertsCsv(BRS_LOG.replace(',SELL,', ',BUY,'), 'S', { scanner: 'brs' })];
  const trades = [{ id: 1, decision_id: 1, account_id: 1, symbol_norm: 'EURCHF', symbol: 'EURCHF', direction: 'long', open_time: Date.UTC(2026, 9, 26, 4, 5), status: 'open' }];
  const setups = setupsOf(matchAlerts(alerts, trades, { now: Date.UTC(2026, 9, 27) }));
  const eurchf = setups.filter(s => s.pair === 'EURCHF');
  assert.deepEqual(eurchf.map(s => s.scanner).sort(), ['brs', 'ses'], 'same pair, side and minute: one setup per scanner');
  assert.ok(eurchf.every(s => s.status === 'taken'), 'the trade answers both');
});

test('on / off: alerts from while a scanner was off are left out, earlier ones stay, a slip of the switch is forgotten', () => {
  const t0 = Date.UTC(2026, 10, 11, 0);
  let s = {};
  assert.equal(scannerOn('brs', s), true, 'both scanners are on by default');
  s = { scannerOff: setScannerOn(s, 'brs', false, t0) };
  assert.equal(scannerOn('brs', s), false);
  assert.equal(scannerOn('ses', s), true, 'one scanner off leaves the other on');
  const at = (scanner, h) => ({ scanner, alert_utc: t0 + h * 3600000 });
  assert.equal(alertCounted(at('brs', -1), s), true, 'from before it was turned off');
  assert.equal(alertCounted(at('brs', 2), s), false);
  assert.equal(alertCounted(at('ses', 2), s), true);
  assert.equal(alertCounted({ alert_utc: t0 + 7200000 }, s), true, 'an alert with no scanner is SmaEngulfScanner\'s');
  s = { scannerOff: setScannerOn(s, 'brs', true, t0 + 5 * 3600000) };
  assert.equal(scannerOn('brs', s), true);
  assert.deepEqual(countedAlerts([at('brs', -1), at('brs', 2), at('brs', 6)], s).map(a => a.alert_utc), [t0 - 3600000, t0 + 6 * 3600000],
    'back on: alerts from then count again, the ones while it was off stay out');
  const slip = setScannerOn({ scannerOff: setScannerOn({}, 'ses', false, t0) }, 'ses', true, t0 + 20000);
  assert.deepEqual(slip.ses, [], 'off and on again within a minute leaves nothing out');
  assert.deepEqual(setScannerOn(s, 'brs', true, t0 + 9e6), s.scannerOff, 'turning on a scanner that is on changes nothing');
});

test('scanner health per scanner: each has its own link version and name', () => {
  const now = Date.UTC(2026, 10, 11, 3);
  const mt5 = { known: true, terminals: [{ id: 'ABC', name: 'Fusion Markets MetaTrader 5', started: now - 3600000 }] };
  const log = [{ kind: 'alerts', server: 'FusionMarkets-Demo', mtime: now - 60000 }];
  assert.equal(scannerHealth({ scanner: 'brs', files: log, installed: '1.01', mt5, now })[0].state, 'quiet', '1.01 has no heartbeat: no warning');
  const old = scannerHealth({ scanner: 'brs', files: log, installed: '1.02', mt5, now })[0];
  assert.equal(old.state, 'old', '1.02 installed but MT5 still runs 1.01');
  assert.equal(old.scanner, 'brs');
  assert.match(scannerHealthText(old).fix, /older BandReversalScanner/);
  assert.equal(scannerHealthText(old).title, 'BandReversalScanner: old version running');
  assert.equal(scannerHealth({ scanner: 'ses', files: log, installed: '1.38', mt5, now })[0].state, 'old', 'SmaEngulfScanner\'s link came with 1.21');
  const live = scannerHealth({ scanner: 'brs', statuses: [{ v: 1, scanner: '1.02', server: 'FusionMarkets-Demo', terminal: 'ABC', sent: now - 5000, alerts_today: 2 }], installed: '1.02', mt5, now })[0];
  assert.equal(scannerHealthText(live).text, 'Band reversal · live · 2 today');
});

function folders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-scanners-'));
  const bridgeDir = path.join(root, 'Common', 'Files', 'TradeJournal');
  const store = new Store(path.join(root, 'data'));
  const dirs = Object.fromEntries(SCANNERS.map(sc => [sc.id, scannerDirFor(bridgeDir, sc)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  return { root, bridgeDir, store, dirs };
}

test('a watcher per scanner: each folder read into one journal, one list for the bridge, a scanner turned off stops being read', () => {
  const f = folders();
  assert.equal(path.basename(f.dirs.brs), 'BandReversalScanner', 'beside SmaEngulfScanner\'s folder');
  fs.writeFileSync(path.join(f.dirs.ses, 'FusionMarkets-Demo_alerts.csv'), SES_LOG);
  fs.writeFileSync(path.join(f.dirs.brs, 'FusionMarkets-Demo_alerts.csv'), BRS_LOG);
  const list = new AlertWatchList(f.bridgeDir, f.store);
  const ws = SCANNERS.map(sc => new AlertsWatcher({ scanner: sc, dir: f.dirs[sc.id], bridgeDir: f.bridgeDir, store: f.store, version: '1.17.0',
    installed: () => null, watchList: list, isOn: () => scannerOn(sc.id, f.store.getSettings()) }));
  for (const w of ws) w.poll();
  const alerts = f.store.listAlerts();
  assert.deepEqual(alerts.map(a => [a.scanner, a.alert_id]).sort(), [['brs', 'BRS:AUDNZD-M5-202610260115'], ['brs', 'BRS:EURCHF-M30-202610260330'], ['ses', 'EURCHF-M30-202610260330']]);
  assert.equal(alerts.find(a => a.scanner === 'brs' && a.pair === 'EURCHF').width_x, 1.84, 'kept in the journal');
  const watch = () => fs.readFileSync(path.join(f.bridgeDir, 'alert_watch.csv'), 'latin1');
  assert.equal(watch().split('\r\n').filter(Boolean).length, 1 + 3, 'the bridge works out both scanners\' alerts');
  assert.match(watch(), /^BRS:AUDNZD-M5-202610260115,FusionMarkets-Demo,AUDNZD,BUY,/m, 'with the stored id, which its result comes back with');
  const ledger = id => fs.readFileSync(path.join(f.dirs[id], 'ledger.txt'), 'latin1');
  assert.match(ledger('brs'), /FusionMarkets-Demo\.last_alert=EURCHF-M30-202610260330/, 'each scanner hears about its own alerts');
  assert.match(ledger('ses'), /FusionMarkets-Demo\.last_alert=EURCHF-M30-202610260330/);
  assert.equal(loadJournal(f.store.db).alerts.filter(a => a.scanner === 'brs').length, 2, 'the AI connector sees which scanner');

  // turned off: no more reading, its alerts leave the bridge's list from then on
  f.store.setSettings({ scannerOff: setScannerOn({}, 'brs', false, Date.UTC(2026, 9, 26, 2, 0)) });   // after AUDNZD's alert, before EURCHF's
  fs.appendFileSync(path.join(f.dirs.brs, 'FusionMarkets-Demo_alerts.csv'),
    'GBPJPY-M5-202610260500,2026-10-26 05:05:01,2026-10-26 09:05:01,2026-10-26 05:00:00,GBPJPY,GBPJPY,M5,SELL,engulfing,199.1,199.3,199.0,90,199.25,1.7,85,0,0,on neither list\r\n');
  for (const w of ws) w.poll();
  assert.equal(f.store.listAlerts().filter(a => a.scanner === 'brs').length, 2, 'not read while off');
  assert.ok(!watch().includes('BRS:EURCHF'), 'alerts from while it was off are not worked out');
  assert.ok(watch().includes('BRS:AUDNZD'), 'the one from before still is');
  assert.equal(ws[1].status().files.length, 0, 'no health rows for a scanner turned off');
  assert.equal(countedAlerts(f.store.listAlerts(), f.store.getSettings()).length, 2, 'SmaEngulfScanner\'s and the one from before it was off');
  f.store.close();
});

test('a journal from 1.16 gets the scanner column; its alerts are SmaEngulfScanner\'s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-scanners-old-'));
  const s = new Store(dir);
  s.upsertAlerts(parseAlertsCsv(SES_LOG, 'FusionMarkets-Demo'));
  s.close();
  const db = new DatabaseSync(path.join(dir, 'ledger.db'));   // undo 1.17's columns, as a 1.16 journal has none
  db.exec("ALTER TABLE alerts DROP COLUMN scanner; ALTER TABLE alerts DROP COLUMN band; ALTER TABLE alerts DROP COLUMN width_x; UPDATE meta SET value='7' WHERE key='schema';");
  db.close();
  const again = new Store(dir);
  assert.deepEqual(again.listAlerts().map(a => [a.alert_id, a.scanner]), [['EURCHF-M30-202610260330', 'ses']]);
  assert.equal(again.get("SELECT value FROM meta WHERE key='schema'").value, '10');
  again.close();
});

test('AI tool: both scanners combined with each one apart, or one alone; a scanner turned off leaves out its alerts from then', () => {
  const f = folders();
  f.store.upsertAlerts([...parseAlertsCsv(SES_LOG, 'S'), ...parseAlertsCsv(BRS_LOG, 'S', { scanner: 'brs' })]);
  const run = input => runTool(loadJournal(f.store.db), 'get_rejected_trades', input);
  let r = run({});
  assert.equal(r.setups, 3);
  assert.deepEqual(r.by_scanner.map(x => [x.scanner, x.setups]), [['SmaEngulfScanner', 1], ['BandReversalScanner', 2]]);
  assert.deepEqual(new Set(r.recent_setups.map(x => x.scanner)), new Set(['SmaEngulfScanner', 'BandReversalScanner']));
  r = run({ scanner: 'BandReversalScanner' });
  assert.equal(r.scanner, 'BandReversalScanner');
  assert.equal(r.setups, 2);
  assert.equal(r.by_scanner, undefined);
  f.store.setSettings({ scannerOff: setScannerOn({}, 'brs', false, Date.UTC(2026, 9, 26, 2)) });
  r = run({});
  assert.equal(r.setups, 2, 'the BandReversalScanner alert from after it was turned off is left out');
  assert.equal(r.scanners.find(x => x.scanner === 'BandReversalScanner').on_in_ledger, false);
  f.store.close();
});
