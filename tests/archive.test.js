// Archived accounts (1.15.0): an account no longer in use leaves the lists; its trades stay in the journal and count in
// the statistics unless the setting leaves them out; a new trade on it brings it back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { loadJournal, countedTrades, isArchived } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const T0 = Date.UTC(2026, 6, 1, 8);
const ONE = { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 };
const TWO = { login: '10000002', server: 'S2', company: 'Broker Two', currency: 'USD', balance: 10000 };
const pos = (id, hour) => ({ id: String(id), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: T0 + hour * 3600000, entry_price: 1.1,
  sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, spread_points: 3, timeframe: 'M5' });
const closeOf = (p, win) => ({ ...p, close_time: p.open_time + 1800000, exit_price: win ? 1.102 : 1.099, gross_profit: win ? 200 : -100,
  commission: -5, swap: 0, fee: 0, exit_reason: win ? 'tp' : 'sl' });

// account one wins four, account two loses four, an hour apart so every trade is its own decision
function journal() {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-archive-'))), ing = new Ingestor(store);
  for (let i = 0; i < 8; i++) {
    const account = i % 2 ? TWO : ONE, p = pos(900 + i, i);
    ing.handle({ type: 'open', account, position: p });
    ing.handle({ type: 'close', account, position: closeOf(p, !(i % 2)) });
  }
  const [one, two] = store.listAccounts();
  return { store, ing, one, two };
}

test('an archived account keeps its trades, which count unless the setting leaves them out', () => {
  const { store, one, two } = journal();
  store.updateAccount({ id: two.id, active: false });
  let j = loadJournal(store.db);
  assert.equal(isArchived(j.accounts.find(a => a.id === two.id)), true);
  assert.equal(isArchived(j.accounts.find(a => a.id === one.id)), false);
  assert.equal(j.trades.length, 8, 'nothing is deleted');
  assert.equal(countedTrades(j.trades, j.accounts, j.settings).length, 8, 'counted by default');
  let s = runTool(j, 'get_summary_stats', {});
  assert.equal(s.decisions, 8);
  assert.deepEqual(s.archived_accounts.accounts, ['Broker 10000002']);
  assert.equal(s.archived_accounts.counted_in_statistics, true);
  assert.equal(runTool(j, 'get_costs', {}).accounts.find(a => a.account === 'Broker 10000002').archived, true);

  store.setSettings({ archivedInStats: false });
  j = loadJournal(store.db);
  assert.equal(countedTrades(j.trades, j.accounts, j.settings).length, 4);
  s = runTool(j, 'get_summary_stats', {});
  assert.equal(s.decisions, 4, 'left out');
  assert.equal(s.wins, 4, 'only the account in use');
  assert.equal(s.archived_accounts.counted_in_statistics, false);
  assert.equal(s.archived_accounts.fills, 4);
  assert.deepEqual(runTool(j, 'get_costs', {}).accounts.map(a => a.account), ['Broker 10000001']);
  const archivedTrade = j.trades.find(t => t.account_id === two.id);
  assert.equal(runTool(j, 'get_trade', { trade_id: archivedTrade.id }).id, archivedTrade.id, 'a single trade can still be looked up');

  store.updateAccount({ id: two.id, active: true });
  j = loadJournal(store.db);
  assert.equal(runTool(j, 'get_summary_stats', {}).decisions, 8, 'restored: counted again');
  assert.equal(runTool(j, 'get_summary_stats', {}).archived_accounts, undefined);
  store.close();
});

test('a new trade on an archived account brings it back; a trade closing on it does not', () => {
  const { store, ing, two } = journal();
  const p = pos(950, 20);
  ing.handle({ type: 'open', account: TWO, position: p });
  store.updateAccount({ id: two.id, active: false });
  const archived = () => isArchived(store.listAccounts().find(a => a.id === two.id));
  ing.handle({ type: 'open', account: TWO, position: p });   // the bridge re-announces it after a restart
  assert.equal(archived(), true, 'a re-announced trade is not a new one');
  ing.handle({ type: 'close', account: TWO, position: closeOf(p, true) });
  assert.equal(archived(), true, 'a stale open trade closing');
  ing.handle({ type: 'open', account: TWO, position: pos(951, 30) });
  assert.equal(archived(), false, 'traded again: in use');
  store.close();
});
