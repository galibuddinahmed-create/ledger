// The live link between SmaEngulfScanner and Ledger: the old every-signal log, heartbeats both ways, the scanner's
// health, the "why not taken?" trigger, and alert screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAlertsCsv, scannerFileKind, compareVersions, scannerHealth, scannerHealthText, newlyRejected, ledgerTxt, ledgerServers,
  matchAlerts, setupsOf } from '../shared/alerts.js';
import { Store } from '../electron/db.js';
import { AlertsWatcher, alertsDirFor } from '../electron/alerts-watch.js';

const NEW_HEAD = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode';
const NEW = [NEW_HEAD,
  'EURCHF-M30-202610260330,2026-10-26 04:00:00,2026-10-26 08:00:00,2026-10-26 03:30:00,EURCHF,EURCHF,M30,BUY,engulfing,0.92449,0.92450,0.92412,97,0.92422,0.92414,15.8,0.92269,+1,+1,CSM and FMM lists',
  'NZDCAD-M6-202610260430,2026-10-26 04:36:01,2026-10-26 08:36:01,2026-10-26 04:30:00,NZDCAD,NZDCAD,M6,BUY,engulfing,0.79850,0.79851,0.79840,91,0.79849,0.79800,12.3,0.79730,+1,+1,CSM and FMM lists',
].join('\r\n') + '\r\n';
// The same two alerts in the scanner's log before 1.20 (PC at UTC+4, Fusion's server at UTC+3), plus signals that
// weren't alerts.
const OLD = ['logged_pc,candle_open_server,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,fate,list_mode',
  '2026.10.26 07:50:00,2026.10.26 06:45,AUDUSD,AUDUSD,M5,BUY,engulfing,0.65010,0.65020,0.64990,90,0.65000,0.64900,15.0,0.64800,0,0,not on the lists,CSM and FMM lists',
  '2026.10.26 08:00:00,2026.10.26 06:30,EURCHF,EURCHF,M30,BUY,engulfing,0.92449,0.92450,0.92412,97,0.92422,0.92414,15.8,0.92269,+1,+1,alert,CSM and FMM lists',
  '2026.10.26 08:20:44,2026.10.26 07:15,USDJPY,USDJPY,M5,BUY,engulfing,157.661,157.673,157.596,84,157.624,157.402,15.7,157.261,+1,+1,late,CSM and FMM lists',
  '2026.10.26 08:36:01,2026.10.26 07:30,NZDCAD,NZDCAD,M6,BUY,engulfing,0.79850,0.79851,0.79840,91,0.79849,0.79800,12.3,0.79730,+1,+1,alert,CSM and FMM lists',
].join('\r\n') + '\r\n';
const pcUtc4 = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h - 4, mi, s);

test('old every-signal log: its alert rows become the same alerts, ids and times as the 1.20 log', () => {
  const fromNew = parseAlertsCsv(NEW, 'FusionMarkets-Demo');
  const fromOld = parseAlertsCsv(OLD, 'FusionMarkets-Demo', { toUtc: pcUtc4 });
  assert.equal(fromOld.length, 2, 'only the "alert" rows (not "not on the lists" or "late")');
  assert.deepEqual(fromOld, fromNew);
  assert.equal(fromOld[1].alert_id, 'NZDCAD-M6-202610260430');
  assert.equal(fromOld[1].alert_utc, Date.UTC(2026, 9, 26, 4, 36, 1));
});

test('scanner folder: which file is what, for which server', () => {
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo_alerts.csv'), { kind: 'alerts', server: 'FusionMarkets-Demo' });
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo_scanner.json'), { kind: 'status', server: 'FusionMarkets-Demo' });
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo.csv'), { kind: 'oldlog', server: 'FusionMarkets-Demo' });
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo_all_signals_26-27Oct.csv'), { kind: 'oldlog', server: 'FusionMarkets-Demo' });
  assert.equal(scannerFileKind('ledger.txt'), null);
  assert.equal(scannerFileKind('FusionMarkets-Demo_scanner.json.tmp'), null);
  assert.equal(scannerFileKind('some_notes.csv'), null);
  assert.ok(compareVersions('1.21', '1.20') > 0 && compareVersions('1.3', '1.21') < 0 && compareVersions('2.2', '2.2') === 0);
});

test('scanner health: live, restart, old copy, not linked, stopped, starting, closed, unknown', () => {
  const now = Date.UTC(2026, 9, 28, 10);
  const fusion = { id: '0123456789ABCDEF0123456789ABCDEF', name: 'Fusion Markets MetaTrader 5', started: now - 3600000 };
  const mt5 = { known: true, terminals: [fusion] };
  const hb = (ago, v = '1.21') => ({ v: 1, scanner: v, server: 'FusionMarkets-Demo', terminal: fusion.id, sent: now - ago, alerts_today: 3 });
  const one = a => scannerHealth({ now, mt5, ...a })[0];
  assert.equal(scannerHealth({ now, mt5 }).length, 0, 'never seen: nothing to show');
  let h = one({ statuses: [hb(5000)], installed: '1.21' });
  assert.equal(h.state, 'live');
  assert.equal(scannerHealthText(h).text, 'SMA engulf · live · 3 today');
  assert.equal(scannerHealthText({ ...h, state: 'stopped' }).title, 'SmaEngulfScanner: stopped in Fusion Markets', 'the notification names the scanner');
  assert.equal(h.terminal, 'Fusion Markets');
  assert.equal(one({ statuses: [hb(5000)], installed: '1.22' }).state, 'restart');
  assert.equal(one({ statuses: [{ ...hb(5000), alert_log: false }], installed: '1.21' }).state, 'nolog', 'alerts would never reach Ledger');
  assert.equal(one({ statuses: [hb(5000)], installed: '1.21', today: { 'FusionMarkets-Demo': 7 } }).alertsToday, 7, "Ledger's own count, which survives an MT5 restart");
  // 27 Oct: a copy loaded before 1.20 writes the old log, no heartbeat
  const oldLog = [{ kind: 'oldlog', server: 'FusionMarkets-Demo', mtime: now - 60000 }];
  h = one({ files: oldLog, installed: '1.21' });
  assert.equal(h.state, 'old');
  assert.match(scannerHealthText(h).fix, /close and reopen MT5/);
  assert.equal(one({ files: [{ kind: 'alerts', server: 'FusionMarkets-Demo', mtime: now - 86400000 }], installed: '1.21' }).state, 'nolink');
  assert.equal(one({ files: oldLog, installed: '1.20' }).state, 'quiet', 'no warning while no linked version is installed');
  assert.equal(one({ statuses: [hb(5 * 60000)], installed: '1.21' }).state, 'stopped');
  assert.equal(one({ statuses: [hb(5 * 60000)], installed: '1.21', mt5: { known: true, terminals: [{ ...fusion, started: now - 60000 }] } }).state, 'starting');
  assert.equal(one({ statuses: [hb(5 * 60000)], installed: '1.21', mt5: { known: true, terminals: [] } }).state, 'closed');
  assert.equal(one({ statuses: [hb(5 * 60000)], installed: '1.21', mt5: { known: false, terminals: [] } }).state, 'quiet', 'no warning when the terminals could not be listed');
  assert.equal(one({ statuses: [hb(20 * 86400000)], installed: '1.21' }), undefined, 'a heartbeat weeks old is forgotten');
});

const ALERTS = parseAlertsCsv(NEW, 'FusionMarkets-Demo');
const at = (h, m) => Date.UTC(2026, 9, 26, h, m);

test('why not taken: asked once when a setup goes from waiting to rejected, never on the first pass', () => {
  const setups = now => setupsOf(matchAlerts(ALERTS, [], { now }));
  let r = newlyRejected(null, setups(at(9, 0)));
  assert.equal(r.due.length, 0, 'first pass after start: old alerts never prompt');
  r = newlyRejected(null, setups(at(4, 10)));
  assert.deepEqual([...r.next.values()], ['waiting', 'waiting']);
  r = newlyRejected(r.next, setups(at(4, 31)));
  assert.deepEqual(r.due.map(s => s.key), ['EURCHF-M30-202610260330'], 'EURCHF ran out of time');
  r = newlyRejected(r.next, setups(at(4, 32)));
  assert.equal(r.due.length, 0, 'not asked twice');
  // answered by a trade, or already given a reason: not asked
  const trade = { id: 1, decision_id: 1, account_id: 1, status: 'open', context: 'complete', symbol_norm: 'NZDCAD', direction: 'long', open_time: at(4, 40) };
  const withReason = ALERTS.map(a => (a.pair === 'EURCHF' ? { ...a, reason_tag_id: 3 } : a));
  const prev = newlyRejected(null, setupsOf(matchAlerts(withReason, [trade], { now: at(4, 10) }))).next;
  r = newlyRejected(prev, setupsOf(matchAlerts(withReason, [trade], { now: at(5, 30) })));
  assert.equal(r.due.length, 0);
});

test('ledger.txt: what Ledger has received, per server, for the scanner panel', () => {
  const servers = ledgerServers(ALERTS, Date.UTC(2026, 9, 26, 4, 30));
  assert.deepEqual(servers, [{ server: 'FusionMarkets-Demo', last_alert: 'NZDCAD-M6-202610260430', last_alert_utc: Date.UTC(2026, 9, 26, 4, 36, 1), alerts_today: 1 }]);
  assert.equal(ledgerTxt({ version: '1.10.0', now: 123, installed: '1.21', servers: [{ ...servers[0], received: 99 }] }),
    'v=1\r\nledger=1.10.0\r\nsent=123\r\nscanner_installed=1.21\r\n' +
    `FusionMarkets-Demo.last_alert=NZDCAD-M6-202610260430\r\nFusionMarkets-Demo.last_alert_utc=${Date.UTC(2026, 9, 26, 4, 36, 1)}\r\n` +
    'FusionMarkets-Demo.received=99\r\nFusionMarkets-Demo.alerts_today=1\r\n');
});

function folder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-link-'));
  const bridgeDir = path.join(root, 'Common', 'Files', 'TradeJournal'), dir = alertsDirFor(bridgeDir);
  fs.mkdirSync(dir, { recursive: true });
  return { root, bridgeDir, dir, store: new Store(path.join(root, 'data')) };
}
const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await new Promise(r => setTimeout(r, 20)); } return null; };

test('watcher: a new alert is in the journal within a second, the heartbeat is read, ledger.txt answers', async () => {
  const f = folder();
  let changes = 0, statuses = 0;
  const w = new AlertsWatcher({ dir: f.dir, bridgeDir: f.bridgeDir, store: f.store, version: '1.10.0', installed: () => '1.21',
    onChange: () => changes++, onStatus: () => statuses++ });
  const log = path.join(f.dir, 'FusionMarkets-Demo_alerts.csv');
  fs.writeFileSync(log, NEW.split('\r\n').slice(0, 2).join('\r\n') + '\r\n');
  w.start();
  try {
    assert.equal(f.store.listAlerts().length, 1);
    const ledger = () => fs.readFileSync(path.join(f.dir, 'ledger.txt'), 'latin1');
    assert.match(ledger(), /FusionMarkets-Demo\.last_alert=EURCHF-M30-202610260330/);
    fs.appendFileSync(log, NEW.split('\r\n')[2] + '\r\n');
    const took = await waitFor(() => f.store.listAlerts().length === 2, 2000);
    assert.ok(took != null && took < 1000, `picked up in ${took} ms, without waiting for the 10 s poll`);
    assert.match(ledger(), /last_alert=NZDCAD-M6-202610260430/, 'ledger.txt is rewritten at once');
    assert.equal(changes, 2);
    fs.writeFileSync(path.join(f.dir, 'FusionMarkets-Demo_scanner.json'), JSON.stringify({ v: 1, scanner: '1.21', server: 'FusionMarkets-Demo', terminal: 'ABC', sent: Date.now(), alerts_today: 2 }));
    assert.ok(await waitFor(() => w.status().statuses.length === 1, 2000) != null);
    assert.equal(w.status().installed, '1.21');
    // an old copy of the scanner writing the old log: same ids, nothing doubled
    fs.writeFileSync(path.join(f.dir, 'FusionMarkets-Demo.csv'), OLD);
    await waitFor(() => w.status().files.length === 2, 2000);
    assert.equal(f.store.listAlerts().length, 2);
  } finally { w.stop(); f.store.close(); }
});

test('alert screenshots: kept on the setup\'s first alert, gathered by the setup, removable', () => {
  const f = folder();
  f.store.upsertAlerts(ALERTS);
  f.store.addAlertScreenshot('EURCHF-M30-202610260330', 'shot1.png');
  f.store.addAlertScreenshot('EURCHF-M30-202610260330', 'shot2.png');
  const setups = setupsOf(matchAlerts(f.store.listAlerts(), [], { now: at(9, 0) }));
  const eurchf = setups.find(s => s.pair === 'EURCHF');
  assert.deepEqual(eurchf.screenshots.map(x => x.file), ['shot1.png', 'shot2.png']);
  assert.equal(setups.find(s => s.pair === 'NZDCAD').screenshots.length, 0);
  f.store.removeAlertScreenshot(eurchf.screenshots[0].id);
  assert.deepEqual(f.store.listAlerts()[0].screenshots.map(x => x.file), ['shot2.png']);
  f.store.close();
});
