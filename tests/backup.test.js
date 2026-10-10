import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { createBackupZip, extractBackupZip, swapInJournal, inspectDb } from '../electron/backup.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-bk-'));

function journal() {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  for (let i = 0; i < 5; i++) {
    const acct = { login: '111', server: 'S', company: 'B', currency: 'USD', balance: 10000 };
    const p = { id: String(i + 1), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: Date.UTC(2026, 5, 1 + i), entry_price: 1.1, sl_initial: 1.099, risk_money: 100, balance: 10000 };
    ing.handle({ type: 'open', account: acct, position: p });
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: p.open_time + 3600000, exit_price: 1.102, gross_profit: 200, commission: -5, exit_reason: 'tp' } });
  }
  fs.writeFileSync(path.join(store.dataDir, 'screenshots', 'a.png'), Buffer.from('fake-png-a'));
  store.addScreenshot(1, 'a.png', 'entry');
  store.saveDiary({ date: '2026-06-01', rating: 4, notes: 'kept in backup' });
  return store;
}

test('backup zip round trip: database, screenshots, manifest', async () => {
  const store = journal();
  const zipPath = path.join(tmp(), 'Ledger backup.zip');
  const out = await createBackupZip(store, zipPath, { appVersion: '9.9.9' });
  assert.equal(out.manifest.trades, 5);
  assert.equal(out.manifest.screenshots, 1);
  assert.equal(out.manifest.appVersion, '9.9.9');
  assert.ok(fs.existsSync(zipPath) && !fs.existsSync(zipPath + '.part'));

  const x = await extractBackupZip(zipPath);
  assert.equal(x.manifest.trades, 5);
  assert.equal(inspectDb(x.dbFile).trades, 5);
  assert.equal(fs.readFileSync(path.join(x.screenshotsDir, 'a.png'), 'utf8'), 'fake-png-a');

  // restore into a different, empty journal folder
  const target = new Store(tmp());
  const dir = target.dataDir;
  target.close();
  swapInJournal(dir, x.dbFile, x.screenshotsDir);
  const restored = new Store(dir);
  const trades = restored.listTrades();
  assert.equal(trades.length, 5);
  assert.equal(trades.find(t => t.position_id === '1').screenshots[0].file, 'a.png', 'screenshot still attached to its trade');
  assert.ok(fs.existsSync(path.join(dir, 'screenshots', 'a.png')));
  assert.equal(restored.listDiary()[0].notes, 'kept in backup');
});

test('restore refuses non-backups and ignores unexpected entries', async () => {
  const d = tmp();
  const notZip = path.join(d, 'x.zip');
  fs.writeFileSync(notZip, 'not a zip');
  await assert.rejects(extractBackupZip(notZip), /not a readable zip/);

  const noDb = path.join(d, 'nodb.zip');
  await writeZip(noDb, { 'readme.txt': 'hello' });
  await assert.rejects(extractBackupZip(noDb), /no ledger\.db/);

  const store = journal();
  const good = path.join(d, 'good.zip');
  await createBackupZip(store, good);
  const extra = path.join(d, 'extra.zip');
  const x0 = await extractBackupZip(good);
  await writeZip(extra, { 'ledger.db': fs.readFileSync(x0.dbFile), 'other/evil.txt': 'x', 'screenshots/sub/deep.png': 'y' });
  const x = await extractBackupZip(extra);
  assert.equal(fs.readdirSync(x.dir).sort().join(','), 'ledger.db,screenshots', 'only the database and screenshots are extracted');
  assert.equal(fs.readdirSync(x.screenshotsDir).length, 0, 'nested paths inside screenshots are ignored');
});

function writeZip(file, entries) {
  const z = new yazl.ZipFile();
  for (const [name, data] of Object.entries(entries)) z.addBuffer(Buffer.from(data), name);
  return new Promise((res, rej) => { const o = fs.createWriteStream(file); o.on('close', res); o.on('error', rej); z.outputStream.pipe(o); z.end(); });
}
