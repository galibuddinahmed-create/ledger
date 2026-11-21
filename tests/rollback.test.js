// 1.18.1: 1.18.0's FX volatility at entry was rolled back; a journal 1.18.0 opened loses its fx_vol_days table and
// keeps everything else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';

test('a journal from 1.18.0: its table of FXVolIndex figures is deleted, its trades kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-rollback-'));
  const s = new Store(dir);
  new Ingestor(s).handle({ type: 'open', account: { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 },
    position: { id: '900', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: Date.UTC(2026, 10, 10, 9), entry_price: 1.1,
      sl_initial: 1.099, risk_money: 100, balance: 10000, digits: 5, point: 0.00001 } });
  s.close();
  // as 1.18.0 left it: the table with a day in it
  const db = new DatabaseSync(path.join(dir, 'ledger.db'));
  db.exec(`CREATE TABLE fx_vol_days(server TEXT NOT NULL, day TEXT NOT NULL, vol_5d REAL, vol_20d REAL, ratio REAL, week TEXT, year_pct REAL,
    year TEXT, pairs INTEGER, updated_at INTEGER, PRIMARY KEY(server, day));
    INSERT INTO fx_vol_days(server, day, vol_5d, vol_20d) VALUES('S1', '2026-11-09', 6.4, 6.6);`);
  db.close();
  const again = new Store(dir);
  assert.equal(again.get("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='fx_vol_days'").n, 0, 'the table is gone');
  assert.equal(again.listTrades().length, 1, 'the trades stay');
  assert.equal('vol' in again.listTrades()[0], false, 'no volatility on a trade any more');
  assert.equal(again.get("SELECT value FROM meta WHERE key='schema'").value, '10');
  assert.equal(again.quickCheck(), 'ok');
  again.close();
});
