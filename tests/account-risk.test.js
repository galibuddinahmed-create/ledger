// Planned risk per account, dated (1.12.0). R is still measured from each trade's stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plannedRiskAt, applyAccountRisk, ideasByAccount } from '../shared/decisions.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { loadJournal } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const day = (d, h = 0) => new Date(2026, 10, d, h).getTime();   // November 2026, local time like the app

test('a trade uses the plan in force on the day it opened', () => {
  const history = [
    { account_id: 1, from_time: day(1), risk_pct: 0.13 },
    { account_id: 1, from_time: day(10), risk_pct: 0.25 },
    { account_id: 2, from_time: day(5), risk_pct: 0.5 },
  ];
  assert.equal(plannedRiskAt(history, 1, day(1)), 0.13, 'from midnight of the chosen day');
  assert.equal(plannedRiskAt(history, 1, day(9, 23)), 0.13);
  assert.equal(plannedRiskAt(history, 1, day(10, 9)), 0.25);
  assert.equal(plannedRiskAt(history, 1, day(0, 23)), null, 'before the first entry');
  assert.equal(plannedRiskAt(history, 2, day(3)), null, 'other accounts keep their own');
  assert.equal(plannedRiskAt(history, 3, day(20)), null);

  const trades = [
    { id: 1, account_id: 1, open_time: day(0, 12), planned_risk_pct: 0.73 },
    { id: 2, account_id: 1, open_time: day(2, 12), planned_risk_pct: 0.73 },
    { id: 3, account_id: 2, open_time: day(2, 12), planned_risk_pct: 0.73 },
  ];
  applyAccountRisk(trades, history);
  assert.deepEqual(trades.map(t => [t.planned_risk_pct, t.planned_risk_source]), [[0.73, 'recommended'], [0.13, 'account'], [0.73, 'recommended']]);
  assert.equal(trades[1].planned_risk_rec, 0.73, 'the recommendation at open is kept');
  applyAccountRisk(trades, []);
  assert.equal(trades[1].planned_risk_pct, 0.73, 'removing the plan brings the recommendation back');
  assert.equal(ideasByAccount([{ ...trades[0], decision_id: 9, planned_risk_source: 'account', planned_risk_pct: 0.2 }])[0].planned_risk_source, 'account');
});

test('plans are stored per account and dated; risk on plan follows them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-plan-'));
  const store = new Store(dir), ing = new Ingestor(store);
  const acct = { login: '10000001', server: 'S', company: 'B', currency: 'USD', balance: 100000 };
  // two trades risking $130 on a $100k account = 0.13% each, before and after the plan starts
  for (const [i, d] of [[0, 2], [1, 6]]) {
    const p = { id: String(700 + i), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: day(d, 10), entry_price: 1.1,
      sl_initial: 1.0987, tp_initial: 1.1026, risk_money: 130, balance: 100000, digits: 5, point: 0.00001, timeframe: 'M5' };
    ing.handle({ type: 'open', account: acct, position: p });
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: p.open_time + 600000, exit_price: 1.0987,
      gross_profit: -130, commission: 0, swap: 0, fee: 0, exit_reason: 'sl', mae_price: 1.0987, mfe_price: 1.1005 } });
  }
  const id = store.listAccounts()[0].id;
  store.setAccountRisk({ account_id: id, from_time: day(5), risk_pct: 0.2 });
  store.setAccountRisk({ account_id: id, from_time: day(5), risk_pct: 0.13 });   // same day again: replaced, not added
  assert.equal(store.listAccountRisk().length, 1);
  const [before, after] = store.listTrades();
  assert.equal(before.planned_risk_source, 'recommended');
  assert.equal(after.planned_risk_source, 'account');
  assert.equal(after.planned_risk_pct, 0.13);
  assert.ok(Math.abs(after.r_multiple + 1) < 1e-9, 'R is still measured from the stop');

  const j = loadJournal(store.db);
  assert.equal(j.accountRisk.length, 1);
  const t = runTool(j, 'get_trade', { trade_id: after.id });
  assert.equal(t.planned_risk_from, 'account plan');
  assert.equal(t.planned_risk_pct, 0.13);

  store.removeAccountRisk(store.listAccountRisk()[0].id);
  assert.equal(store.listTrades()[1].planned_risk_source, 'recommended');
  store.close();
});
