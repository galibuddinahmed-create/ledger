import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../electron/db.js';
import { Ingestor, confidenceScore } from '../electron/ingest.js';
import { tradesToCsv } from '../electron/export.js';
import { analyseOptional } from '../shared/patterns.js';
import { buildDecisions } from '../shared/decisions.js';
import { runTool } from '../shared/journal-tools.js';
import { loadJournal } from '../shared/journal-read.js';
import { rng } from '../shared/stats.js';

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
  assert.equal(again.get("SELECT value FROM meta WHERE key='schema'").value, '8', 'upgraded to the current schema (8: alerts from more than one scanner)');
  again.close();
  // the Claude connector reads the journal read-only; the new column is visible there too
  const ro = new DatabaseSync(path.join(dir, 'ledger.db'), { readOnly: true });
  assert.ok(ro.prepare('PRAGMA table_info(trades)').all().some(c => c.name === 'confidence'));
  ro.close();
});

test('confidence: saved from the entry prompt for every fill, limited to whole numbers 1-10, editable, shared with a joining fill', () => {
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
  assert.ok(col >= 0, 'CSV export has a confidence column');
  assert.equal(csv[1].split(',')[col], '9');
});

test('confidence analysis: finds a planted link, stays quiet without one, and says not enough data below the minimum', () => {
  const synth = (link, seed) => {
    const r = rng(seed);
    return Array.from({ length: 300 }, (_, i) => {
      const c = 1 + (i % 10);
      const p = link ? 0.2 + c * 0.05 : 0.45; // planted: 25% wins at 1 up to 70% at 10
      return { key: i, r: r() < p ? 1.9 : -1, open_time: T0 + i * 3600000, context: 'complete', tag_ids: [], confidence: c };
    });
  };
  const yes = analyseOptional(synth(true, 5), { minN: 30 }).confidence;
  assert.equal(yes.verdict, 'higher');
  assert.ok(yes.corr.lo > 0);
  assert.deepEqual(yes.bands.rows.map(r => r.key), ['low', 'medium', 'high']);
  assert.ok(yes.bands.rows.find(r => r.key === 'high').exp > yes.bands.rows.find(r => r.key === 'low').exp);
  assert.deepEqual(yes.bands.rows.map(r => r.n), [120, 90, 90], 'bands are 1-4, 5-7, 8-10');

  const no = analyseOptional(synth(false, 6), { minN: 30 }).confidence;
  assert.notEqual(no.verdict, 'higher');
  assert.notEqual(no.verdict, 'lower');

  const few = analyseOptional(synth(true, 7).slice(0, 20), { minN: 30 }).confidence;
  assert.equal(few.verdict, 'insufficient');
  assert.equal(few.bands, null);
  const unscored = analyseOptional(synth(true, 8).map(d => ({ ...d, confidence: null })), { minN: 30 }).confidence;
  assert.equal(unscored.logged, 0);
});

test('Claude tools report the confidence score and its analysis', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  for (let i = 0; i < 40; i++) {
    ing.handle({ type: 'open', account: acct(111), position: pos(100 + i, T0 + i * 86400000) });
    closeTrade(ing, 111, 100 + i, T0 + i * 86400000, i % 3 === 0);
  }
  const trades = store.listTrades();
  trades.forEach((t, i) => ing.saveEntryContext({ tradeIds: [t.id], tagIds: [], timeframe: 'H4', confidence: 1 + (i % 10) }));
  const j = loadJournal(store.db);
  const list = runTool(j, 'list_trades', { limit: 5 });
  assert.ok(list.trades.every(t => Number.isInteger(t.confidence_1_to_10)));
  assert.equal(runTool(j, 'get_trade', { trade_id: trades[0].id }).confidence_1_to_10, 1);
  const o = runTool(j, 'get_fundamental_and_physiology', {});
  assert.equal(o.confidence_score.decisions_scored, 40);
  assert.equal(o.confidence_score.by_band.length, 3);
  assert.ok(Array.isArray(o.confidence_score.rank_correlation_with_r.ci95));
  assert.equal(buildDecisions(j.trades.filter(t => t.status === 'closed'))[0].confidence, 1);

  const small = loadJournal(store.db);
  small.settings = { ...small.settings, minSample: 100 };
  assert.match(runTool(small, 'get_fundamental_and_physiology', {}).confidence_score, /^not enough data: 40 decisions/);
});
