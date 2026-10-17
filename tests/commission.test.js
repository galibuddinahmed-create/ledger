import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor, derive, DERIVE_VERSION } from '../electron/ingest.js';
import { accountR } from '../shared/decisions.js';

// 1R = the loss at the initial stop including the round-trip commission, the way the position sizer budgets a trade.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-comm-'));
const T0 = Date.UTC(2026, 9, 1, 9);
const acct = login => ({ login: String(login), server: 'S', company: 'B', currency: 'USD', balance: 10000 });
// EURUSD long, 1.1000 with the stop 10 pips away: 1 lot risks $100 to the stop
const pos = (id, t, { symbol = 'EURUSD', volume = 1, risk = 100 * volume } = {}) => ({ id: String(id), symbol, direction: 'long', volume,
  open_time: t, entry_price: 1.1, sl_initial: 1.099, tp_initial: 1.102, risk_money: risk, balance: 10000, digits: 5, point: 0.00001, timeframe: 'H4' });
const open = (ing, login, p) => ing.handle({ type: 'open', account: acct(login), position: p });
const close = (ing, login, p, { gross = -100 * p.volume, commission = -4.5 * p.volume } = {}) => ing.handle({ type: 'close', account: acct(login),
  position: { ...p, close_time: p.open_time + 3600000, exit_price: 1.099, mae_price: 1.099, gross_profit: gross, commission, swap: 0, fee: 0, exit_reason: 'sl' } });
const byPos = (store, id) => store.listTrades().find(t => t.position_id === String(id));

test('a full stop-out is -1R and risk % includes the commission', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const p = pos(1, T0, { volume: 1.25, risk: 43.81 });
  open(ing, 1, p);
  close(ing, 1, p, { gross: -43.81, commission: -5.62 });
  const t = byPos(store, 1);
  assert.ok(Math.abs(t.risk_total - 49.43) < 1e-9);
  assert.ok(Math.abs(t.risk_pct - 0.4943) < 1e-9, '$49.43 of a $10,000 balance');
  assert.ok(Math.abs(t.r_multiple + 1) < 1e-9);
  assert.ok(Math.abs(t.mae_r + 43.81 / 49.43) < 1e-9, 'the stop itself is a little short of -1R; the commission makes up the rest');
});

test('an open trade uses the commission per lot of the account\'s recent trades', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const first = pos(1, T0);
  open(ing, 1, first);
  close(ing, 1, first);                                             // $4.50 a lot, round trip

  open(ing, 1, pos(2, T0 + 86400000, { volume: 2 }));
  let t = byPos(store, 2);
  assert.ok(Math.abs(t.commission_est - 9) < 1e-9, '2 lots × $4.50');
  assert.ok(Math.abs(t.risk_total - 209) < 1e-9);
  assert.ok(Math.abs(t.risk_pct - 2.09) < 1e-9);

  close(ing, 1, pos(2, T0 + 86400000, { volume: 2 }), { gross: -200, commission: -10 });
  t = byPos(store, 2);
  assert.ok(Math.abs(t.risk_total - 210) < 1e-9, 'once closed, the commission actually charged counts');
  assert.ok(Math.abs(t.r_multiple + 1) < 1e-9);

  open(ing, 1, pos(3, T0 + 2 * 86400000, { symbol: 'GBPUSD' }));
  assert.ok(Math.abs(byPos(store, 3).commission_est - 4.75) < 1e-9, 'no GBPUSD history: the median of this account\'s FX trades (4.50, 5.00)');

  open(ing, 2, pos(4, T0 + 2 * 86400000));
  t = byPos(store, 4);
  assert.equal(t.commission_est, null, 'an account with no history has no estimate yet');
  assert.equal(t.risk_total, 100, 'so its risk is the loss to the stop alone');
});

test('a fee-free market estimates no commission', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const p = pos(1, T0, { symbol: 'US30' });
  open(ing, 1, p);
  close(ing, 1, p, { commission: 0 });
  open(ing, 1, pos(2, T0 + 86400000, { symbol: 'US30' }));
  assert.equal(byPos(store, 2).commission_est, 0);
  assert.equal(byPos(store, 2).risk_total, 100);
});

test('an upgraded journal is recomputed once', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const p = pos(1, T0);
  open(ing, 1, p);
  close(ing, 1, p);
  open(ing, 1, pos(2, T0 + 86400000));
  // make it look like a journal written by 1.4.1: R on the stop distance only, no commission estimate
  store.run('UPDATE trades SET r_multiple = net_pnl / risk_money, risk_pct = risk_money / balance_at_entry * 100, risk_total = NULL, commission_est = NULL');
  store.run("DELETE FROM meta WHERE key='derive'");
  assert.ok(Math.abs(byPos(store, 1).r_multiple + 1.045) < 1e-9);

  assert.equal(ing.rederiveAll(), 2);
  assert.equal(store.deriveVersion(), DERIVE_VERSION);
  assert.ok(Math.abs(byPos(store, 1).r_multiple + 1) < 1e-9);
  assert.ok(Math.abs(byPos(store, 2).commission_est - 4.5) < 1e-9, 'the open trade gets its estimate');
  assert.ok(Math.abs(byPos(store, 2).risk_pct - 1.045) < 1e-9);
  assert.equal(ing.rederiveAll(), 0, 'nothing to do the second time');
});

test('derive: a rebate is not a cost, and fills combine by their full risk', () => {
  const d = derive({ status: 'closed', direction: 'long', entry_price: 1.1, sl_initial: 1.099, risk_money: 100, gross_pnl: -100, commission: 2, balance_at_entry: 10000 });
  assert.equal(d.risk_total, 100);
  assert.equal(d.r_multiple, -0.98);
  const r = accountR([{ net_pnl: -104.5, risk_money: 100, risk_total: 104.5, r_multiple: -1 }, { net_pnl: 205, risk_money: 100, risk_total: 105, r_multiple: 205 / 105 }]);
  assert.ok(Math.abs(r - 100.5 / 209.5) < 1e-12);
});
