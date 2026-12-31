import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../electron/db.js';
import { Ingestor, confidenceScore } from '../electron/ingest.js';
import { tradesToCsv } from '../electron/export.js';
import { buildDecisions } from '../shared/decisions.js';
import { runTool, toolDefs } from '../shared/journal-tools.js';
import { loadJournal } from '../shared/journal-read.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-conf-'));
const T0 = Date.UTC(2026, 6, 1, 9);
const acct = login => ({ login: String(login), server: 'S', company: 'B', currency: 'USD', balance: 10000 });
const pos = (id, t) => ({ id: String(id), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: t, entry_price: 1.1,
  sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, timeframe: 'H4' });
function closeTrade(ing, login, id, t, win) {
  const p = pos(id, t);
  ing.handle({ type: 'close', account: acct(login), position: { ...p, close_time: t + 3600000, exit_price: win ? 1.102 : 1.099,
    gross_profit: win ? 200 : -100, commission: 0, swap: 0, fee: 0, exit_reason: win ? 'tp' : 'sl' } });
}

test('a journal from before confidence existed gets the column, and its trades are kept', () => {
  const dir = tmp();
  const store = new Store(dir);
  new Ingestor(store).handle({ type: 'open', account: acct(111), position: pos(1, T0) });
  store.db.exec('ALTER TABLE trades DROP COLUMN confidence');
  store.db.exec("UPDATE meta SET value='1' WHERE key='schema'");
  store.close();

  const again = new Store(dir);
  assert.equal(again.listTrades().length, 1);
  assert.equal(again.listTrades()[0].confidence, null);
  assert.equal(again.get("SELECT value FROM meta WHERE key='schema'").value, '14', 'upgraded to the current schema (14: alert_reason_tags)');
  again.close();
  // the Claude connector reads the journal read-only; the column remains preserved
  const ro = new DatabaseSync(path.join(dir, 'ledger.db'), { readOnly: true });
  assert.ok(ro.prepare('PRAGMA table_info(trades)').all().some(c => c.name === 'confidence'));
  ro.close();
});

test('confidence column remains backward-compatible in DB, ingest, CSV, and trade tools', () => {
  assert.deepEqual([1, 10, '7', 0, 11, 7.5, '', null, 'high'].map(confidenceScore), [1, 10, 7, null, null, null, null, null, null]);

  const store = new Store(tmp());
  const ing = new Ingestor(store);
  ing.handle({ type: 'open', account: acct(111), position: pos(1, T0) });
  ing.handle({ type: 'open', account: acct(222), position: pos(2, T0 + 60000) }); // same idea, second account
  const ids = store.listTrades().map(t => t.id);
  assert.equal(new Set(store.listTrades().map(t => t.decision_id)).size, 1);

  ing.saveEntryContext({ tradeIds: ids, tagIds: [], timeframe: 'H4', confidence: 8 });
  assert.deepEqual(store.listTrades().map(t => t.confidence), [8, 8]);
  ing.saveEntryContext({ tradeIds: ids, tagIds: [], timeframe: 'H4', confidence: 12 });
  assert.deepEqual(store.listTrades().map(t => t.confidence), [null, null], 'out of range is not stored');
  ing.saveEntryContext({ tradeIds: ids, tagIds: [], timeframe: 'H4' });
  assert.deepEqual(store.listTrades().map(t => t.confidence), [null, null], 'optional');

  ing.editTrade(ids[0], { confidence: 6 });
  assert.deepEqual(store.listTrades().map(t => t.confidence), [6, 6], 'review edit applies to the whole decision');
  ing.editTrade(ids[0], { confidence: 'x' });
  assert.deepEqual(store.listTrades().map(t => t.confidence), [null, null]);

  ing.editTrade(ids[0], { confidence: 9 });
  ing.handle({ type: 'open', account: acct(333), position: pos(3, T0 + 120000) }); // a third account joins after the prompt was saved
  assert.equal(store.listTrades().find(t => t.position_id === '3').confidence, 9);

  const csv = tradesToCsv(store.listTrades(), store.listTags()).split('\r\n');
  const col = csv[0].split(',').indexOf('confidence');
  assert.ok(col >= 0, 'CSV export keeps confidence column for existing data');
  assert.equal(csv[1].split(',')[col], '9');
});

test('get_fundamental_and_physiology tool is removed while existing confidence values remain readable on trades', () => {
  assert.equal(toolDefs().some(t => t.name === 'get_fundamental_and_physiology'), false);
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  for (let i = 0; i < 5; i++) {
    ing.handle({ type: 'open', account: acct(111), position: pos(100 + i, T0 + i * 86400000) });
    closeTrade(ing, 111, 100 + i, T0 + i * 86400000, i % 2 === 0);
  }
  const trades = store.listTrades();
  trades.forEach((t, i) => ing.saveEntryContext({ tradeIds: [t.id], tagIds: [], timeframe: 'H4', confidence: 1 + i }));
  const j = loadJournal(store.db);
  const list = runTool(j, 'list_trades', { limit: 5 });
  assert.ok(list.trades.every(t => Number.isInteger(t.confidence_1_to_10)));
  assert.equal(runTool(j, 'get_trade', { trade_id: trades[0].id }).confidence_1_to_10, 1);
  assert.equal(buildDecisions(j.trades.filter(t => t.status === 'closed'))[0].confidence, 1);
});
