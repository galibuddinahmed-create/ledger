import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { AlertsWatcher, alertsDirFor } from '../electron/alerts-watch.js';
import { loadJournal } from '../shared/journal-read.js';

const HEAD = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode\r\n';
const L1 = 'EURCHF-M30-202610260330,2026-10-26 04:00:00,2026-10-26 08:00:00,2026-10-26 03:30:00,EURCHF,EURCHF,M30,BUY,engulfing,0.92449,0.92450,0.92412,97,0.92422,0.92414,15.8,0.92269,+1,+1,CSM and FMM lists\r\n';
const L2 = 'GBPCAD-M10-202610261100,2026-10-26 11:10:02,2026-10-26 15:10:02,2026-10-26 11:00:00,GBPCAD,GBPCAD,M10,SELL,engulfing,1.87068,1.87167,1.87066,98,1.87099,1.87645,83.6,1.87282,-1,-1,CSM and FMM lists\r\n';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-alerts-'));
  const bridgeDir = path.join(root, 'Common', 'Files', 'TradeJournal'), dir = alertsDirFor(bridgeDir);
  fs.mkdirSync(dir, { recursive: true });
  const store = new Store(path.join(root, 'data'));
  let changes = 0;
  const w = new AlertsWatcher({ dir, bridgeDir, store, onChange: () => changes++ });
  return { root, dir, bridgeDir, store, w, file: path.join(dir, 'FusionMarkets-Demo_alerts.csv'), changes: () => changes };
}

test('watcher: reads the alert log, re-reads an appended file without duplicates, keeps Galib\'s choices', () => {
  const s = setup();
  assert.equal(path.basename(s.dir), 'SmaEngulfScanner', 'the scanner folder sits beside TradeJournal');
  fs.writeFileSync(s.file, HEAD + L1);
  s.w.poll();
  let rows = s.store.listAlerts();
  assert.deepEqual(rows.map(a => [a.alert_id, a.server, a.side]), [['EURCHF-M30-202610260330', 'FusionMarkets-Demo', 'BUY']]);
  assert.equal(s.changes(), 1);
  s.store.updateAlerts(['EURCHF-M30-202610260330'], { override: 'rejected', reason_tag_id: 7, note: 'news' });
  fs.appendFileSync(s.file, L2 + 'NZDUSD-M5-202610261435,2026-10-26 14:40');   // a line still being written
  s.w.poll(); s.w.poll();
  rows = s.store.listAlerts();
  assert.equal(rows.length, 2);
  assert.equal(s.changes(), 2, 'one change per new alert batch, none for an unchanged file');
  assert.deepEqual([rows[0].override, rows[0].reason_tag_id, rows[0].note], ['rejected', 7, 'news'], 'a re-read keeps the choices');
  assert.throws(() => s.store.updateAlerts(['x'], { override: 'maybe' }));
});

test('bridge hand-over: the watch list, alert_track events, a final result is kept and leaves the list', () => {
  const s = setup();
  fs.writeFileSync(s.file, HEAD + L1 + L2);
  s.w.poll();
  const watch = () => fs.readFileSync(path.join(s.bridgeDir, 'alert_watch.csv'), 'latin1');
  assert.equal(watch(), 'alert_id,server,symbol,side,alert_utc_ms,low,high,buffer_points,tf,candle_open_utc_ms,stop_bars,add_spread\r\n' +
    `EURCHF-M30-202610260330,FusionMarkets-Demo,EURCHF,BUY,${Date.UTC(2026, 9, 26, 4)},0.92412,0.9245,0,M30,${Date.UTC(2026, 9, 26, 3, 30)},2,1\r\n` +
    `GBPCAD-M10-202610261100,FusionMarkets-Demo,GBPCAD,SELL,${Date.UTC(2026, 9, 26, 11, 10, 2)},1.87066,1.87167,0,M10,${Date.UTC(2026, 9, 26, 11, 0)},2,1\r\n`);
  const ing = new Ingestor(s.store);
  const ev = p => ing.handle({ v: 1, type: 'alert_track', account: { login: '10000001', server: 'FusionMarkets-Demo' }, position: { id: 'EURCHF-M30-202610260330', entry: 0.92451, stop: 0.9241, entry_time: 1, mfe_time: 2, until: 3, ...p } });
  ev({ status: 'tracking', mfe: 0.25, last: 0.1 });
  ev({ status: 'stop', mfe: 0.65, last: -1, stopped_time: 9 });
  ev({ status: 'tracking', mfe: 0.4, last: 0 });                       // a stale event arriving late
  const t = s.store.listAlerts().find(a => a.pair === 'EURCHF').track;
  assert.deepEqual([t.status, t.mfe, t.stopped_time], ['stop', 0.65, 9], 'the final result stays');
  assert.throws(() => ev({ status: 'weird' }));
  s.w.poll();
  assert.ok(!watch().includes('EURCHF'), 'a finished alert leaves the list');
  assert.ok(watch().includes('GBPCAD'));
  assert.equal(loadJournal(s.store.db).alerts.length, 2, 'the AI connector sees them too');
});

test('reasons for rejecting: added to a new journal and once to an older one', () => {
  const s = setup();
  const reasons = st => st.listTags().filter(t => t.kind === 'reject').map(t => t.name);
  assert.equal(reasons(s.store)[0], 'Missed (not at the screen)');
  // an older journal: no reasons, schema 3
  s.store.db.exec("DELETE FROM tags WHERE kind='reject'; UPDATE meta SET value='3' WHERE key='schema'");
  s.store.close();
  const again = new Store(path.join(s.root, 'data'));
  assert.equal(reasons(again).length, 5);
  again.close();
  const third = new Store(path.join(s.root, 'data'));
  assert.equal(reasons(third).length, 5, 'not added twice');
  third.close();
});

test('multiple rejection reasons: stored, preserved across CSV re-reads and note edits, and migrated from schema 13', () => {
  const s = setup();
  fs.writeFileSync(s.file, HEAD + L1 + L2);
  s.w.poll();
  const rejectTags = s.store.listTags().filter(t => t.kind === 'reject');
  const [r0, r1, r2] = rejectTags.map(t => t.id);

  // Save multiple reasons on alert 1 and a single legacy reason on alert 2
  s.store.updateAlerts(['EURCHF-M30-202610260330'], { reason_tag_ids: [r1, r2, r1], note: 'wide spread + weak bar' });
  s.store.updateAlerts(['GBPCAD-M10-202610261100'], { reason_tag_id: r0 });

  // Updating note alone must not wipe out reason_tag_ids
  s.store.updateAlerts(['EURCHF-M30-202610260330'], { note: 'updated note' });

  // CSV re-read must keep all selected reasons
  s.w.poll();
  let rows = s.store.listAlerts();
  const eur = rows.find(a => a.alert_id === 'EURCHF-M30-202610260330');
  const gbp = rows.find(a => a.alert_id === 'GBPCAD-M10-202610261100');
  assert.deepEqual(eur.reason_tag_ids, [r1, r2], 'deduplicated multi-reason list kept');
  assert.equal(eur.reason_tag_id, r1, 'legacy column synced to first reason');
  assert.equal(eur.note, 'updated note');
  assert.deepEqual(gbp.reason_tag_ids, [r0], 'legacy single reason write populates multi-reason table');

  // Read-only loader (MCP / Ask AI) sees the exact same multi-reason arrays
  const j = loadJournal(s.store.db);
  assert.deepEqual(j.alerts.find(a => a.alert_id === 'EURCHF-M30-202610260330').reason_tag_ids, [r1, r2]);

  // Clearing reasons empties both the join table and legacy column
  s.store.updateAlerts(['EURCHF-M30-202610260330'], { reason_tag_ids: [] });
  const cleared = s.store.listAlerts().find(a => a.alert_id === 'EURCHF-M30-202610260330');
  assert.deepEqual(cleared.reason_tag_ids, []);
  assert.equal(cleared.reason_tag_id, null);

  // Simulate upgrading a schema-13 journal (no alert_reason_tags table yet, single reason_tag_id populated)
  s.store.db.exec("DROP TABLE alert_reason_tags; UPDATE alerts SET reason_tag_id=" + r2 + " WHERE alert_id='EURCHF-M30-202610260330'; UPDATE meta SET value='13' WHERE key='schema';");
  // Read-only loadJournal on a pre-14 DB still works cleanly
  const pre14 = loadJournal(s.store.db);
  assert.deepEqual(pre14.alerts.find(a => a.alert_id === 'EURCHF-M30-202610260330').reason_tag_ids, [r2]);
  assert.deepEqual(pre14.alerts.find(a => a.alert_id === 'GBPCAD-M10-202610261100').reason_tag_ids, [r0]);
  s.store.close();

  // Reopening Store runs schema 13 -> 14 migration and backfills alert_reason_tags
  const upgraded = new Store(path.join(s.root, 'data'));
  assert.equal(upgraded.get("SELECT value FROM meta WHERE key='schema'").value, '14');
  rows = upgraded.listAlerts();
  assert.deepEqual(rows.find(a => a.alert_id === 'EURCHF-M30-202610260330').reason_tag_ids, [r2]);
  assert.deepEqual(rows.find(a => a.alert_id === 'GBPCAD-M10-202610261100').reason_tag_ids, [r0]);
  upgraded.close();
});
