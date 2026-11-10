// Automatic copies of the journal (1.16.0): one a day, one before a new version first opens it, old ones pruned,
// and the newest good copy put back when the journal can't be opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { runAutoBackup, daysToPrune, listAutoBackups, checkJournalFile, restoreNewestCopy, backupsDir, localDay } from '../electron/auto-backup.js';

const ACCT = { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 };
const DAY = 86400000, T0 = new Date(2026, 10, 10, 9).getTime();
function journal(appVersion) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-autobackup-'));
  const store = new Store(dir, { appVersion });
  new Ingestor(store).handle({ type: 'open', account: ACCT, position: { id: '900', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: T0,
    entry_price: 1.1, sl_initial: 1.099, risk_money: 100, balance: 10000, digits: 5, point: 0.00001 } });
  return { dir, store };
}

test('which daily copies go: all but the last 14 days and the first of each month', () => {
  const days = [];
  for (let i = 0; i < 70; i++) days.push(localDay(T0 - i * DAY));   // 2 Sep to 10 Nov
  const gone = new Set(daysToPrune(days));
  const kept = days.filter(d => !gone.has(d)).sort();
  assert.deepEqual(kept.slice(0, 3), ['2026-09-02', '2026-10-01', '2026-10-28'], 'the earliest of each month, then the last 14 days');
  assert.equal(kept.length, 2 + 14);
  assert.equal(kept.at(-1), '2026-11-10');
  assert.deepEqual(daysToPrune(days.slice(0, 5)), [], 'nothing to remove yet');
});

test('one checked copy a day; an empty journal is skipped', () => {
  const empty = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-autobackup-')));
  assert.equal(runAutoBackup(empty, { now: T0 }).skipped, 'empty');
  empty.close();

  const { dir, store } = journal();
  const first = runAutoBackup(store, { now: T0 });
  assert.equal(first.made, true);
  assert.equal(path.basename(first.file), 'Auto 2026-11-10.db');
  assert.deepEqual(checkJournalFile(first.file), { ok: true, trades: 1 });
  assert.equal(runAutoBackup(store, { now: T0 + 3600000 }).skipped, 'today');
  for (let i = 1; i <= 16; i++) runAutoBackup(store, { now: T0 + i * DAY });
  const list = listAutoBackups(dir);
  assert.equal(list.length, 14 + 1, 'the last 14 days and the first copy of the month');
  assert.equal(list[0].day, '2026-11-26', 'newest first');
  assert.equal(fs.readdirSync(backupsDir(dir)).some(f => f.endsWith('.part')), false);
  store.close();
});

test('a new version of Ledger keeps a copy of the journal before it changes anything', () => {
  const { dir, store } = journal('1.15.0');
  assert.equal(store.upgradeCopy, undefined, 'a new journal has nothing to keep');
  store.close();
  const same = new Store(dir, { appVersion: '1.15.0' });
  assert.equal(same.upgradeCopy, undefined, 'same version: no copy');
  same.close();
  const next = new Store(dir, { appVersion: '1.16.0' });
  assert.match(path.basename(next.upgradeCopy), /^Before upgrade to 1\.16\.0 .+\.db$/);
  assert.equal(checkJournalFile(next.upgradeCopy).trades, 1);
  assert.equal(next.quickCheck(), 'ok');
  next.close();
});

test('a journal that cannot be opened is moved aside and the newest good copy put back', () => {
  const { dir, store } = journal();
  runAutoBackup(store, { now: T0 });
  store.close();
  assert.equal(restoreNewestCopy(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-autobackup-'))).error.startsWith('No automatic copy'), true);
  for (const f of ['ledger.db-wal', 'ledger.db-shm']) fs.rmSync(path.join(dir, f), { force: true });
  fs.writeFileSync(path.join(dir, 'ledger.db'), 'not a database');
  assert.equal(checkJournalFile(path.join(dir, 'ledger.db')).ok, false);
  fs.writeFileSync(path.join(backupsDir(dir), 'Auto 2026-11-11.db'), 'a damaged copy');   // newer, but unreadable
  const r = restoreNewestCopy(dir, { now: T0 + 2 * DAY });
  assert.equal(r.restored, 'Auto 2026-11-10.db', 'the damaged copy is passed over');
  assert.equal(r.trades, 1);
  assert.equal(fs.readFileSync(path.join(r.aside, 'ledger.db'), 'utf8'), 'not a database', 'the damaged journal is kept, not deleted');
  const back = new Store(dir);
  assert.equal(back.get('SELECT COUNT(*) c FROM trades').c, 1);
  back.close();
});

test('the log file: lines with the local time, rotated at its size limit, and never a crash', async () => {
  const { openLog, stamp } = await import('../electron/log.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-log-'));
  const log = openLog(dir, { max: 300 });
  for (let i = 0; i < 10; i++) log.write('info', '[test] line', i, { a: 1 });
  const now = fs.readFileSync(log.file, 'utf8'), old = fs.readFileSync(path.join(dir, 'ledger.old.log'), 'utf8');
  assert.ok(now.length <= 300 && old.length <= 300, 'each file stays under the limit');
  assert.match(now, /line 9 \{ a: 1 \}\n$/, 'the newest line is last');
  assert.match(now, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} info {2}\[test\]/);
  assert.equal(stamp(new Date(2026, 10, 10, 9, 5, 7, 42)), '2026-11-10 09:05:07.042');
  const blocked = openLog(path.join(log.file, 'not-a-folder'));   // a path that can't be written
  assert.doesNotThrow(() => blocked.write('error', 'still fine'));
});
