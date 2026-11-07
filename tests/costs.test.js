// Trading costs page and get_costs (1.14.0): paid costs per account, their share of gross profit, spread and slippage
// estimates, the same ideas on two accounts, and costs against the stop size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fillCosts, costSummary, sharedPairs, sameIdeas, byStopSize, bySymbol, costCurve } from '../shared/costs.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { loadJournal } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} vs ${b}`);

// a closed EURUSD fill: 10-pip stop, risk_money 45 + commission 5 = 1R of 50
const fill = (o = {}) => ({ id: 1, account_id: 1, decision_id: 1, status: 'closed', symbol: 'EURUSD', symbol_norm: 'EURUSD', market: 'FX', direction: 'long',
  volume: 1, open_time: 1000, close_time: 2000, entry_price: 1.1, sl_initial: 1.099, digits: 5, point: 0.00001, spread_points: 10,
  risk_money: 45, risk_total: 50, gross_pnl: 100, commission: -5, swap: -1, fee: 0, slippage_r: 0.02, ...o,
  net_pnl: (o.gross_pnl ?? 100) + (o.commission ?? -5) + (o.swap ?? -1) + (o.fee ?? 0) });

test('one fill: paid costs, and the spread and slippage already inside gross', () => {
  const c = fillCosts(fill());
  assert.equal(c.commission, 5);
  assert.equal(c.swap, 1);
  assert.equal(c.paid, 6);
  near(c.spread, 4.5, 'one pip on a size where 10 pips = 45');
  near(c.slip, 1, '0.02R of 50');
  near(c.spreadPips, 1);
  near(c.stopPips, 10);
  assert.equal(fillCosts(fill({ swap: 3 })).paid, 2, 'a swap credit lowers the cost');
  const idx = fillCosts(fill({ market: 'Indices', symbol: 'US30', symbol_norm: 'US30' }));
  assert.equal(idx.stopPips, null, 'no pips outside FX and metals');
  assert.ok(idx.spread > 0, 'the spread estimate still works there');
  assert.equal(fillCosts(fill({ spread_points: null })).spread, null);
});

test("an account's costs against its gross profit, in money and in R", () => {
  const ts = [fill(), fill({ id: 2, decision_id: 2, gross_pnl: -50, swap: 0, risk_total: 55 }), fill({ id: 3, status: 'open', gross_pnl: 999 })];
  const s = costSummary(ts);
  assert.equal(s.n, 2, 'open trades are left out');
  assert.equal(s.gross, 50);
  assert.equal(s.paid, 11);
  assert.equal(s.net, 39);
  near(s.shareOfGross, 22, '11 of a 50 gross profit');
  near(s.shareOfWinners, 11, '11 of the 100 the winner made');
  near(s.grossR, (100 / 50 - 50 / 55) / 2);
  near(s.paidR, (6 / 50 + 5 / 55) / 2);
  near(s.grossR - s.paidR, s.netR, 'gross − paid = net');
  near(s.fxCommPerLot, 5, 'round trip per lot');
  assert.ok(s.netLo < s.netR && s.netR < s.netHi);
  assert.equal(costSummary([fill({ gross_pnl: -10 })]).shareOfGross, null, 'no share of a gross loss');
});

test('the same ideas on two accounts: the gap per idea and what explains it', () => {
  const ts = [];
  for (let i = 0; i < 12; i++) {
    const g = i % 3 ? -45 : 90;
    // account 1: tight spread; account 2: 3 pips wider and filled worse, same commission
    ts.push(fill({ id: 2 * i + 1, decision_id: 100 + i, account_id: 1, gross_pnl: g, spread_points: 2, slippage_r: 0 }));
    ts.push(fill({ id: 2 * i + 2, decision_id: 100 + i, account_id: 2, gross_pnl: g - 13.5 - 1, spread_points: 32, slippage_r: 0.02 }));
  }
  ts.push(fill({ id: 99, decision_id: 999, account_id: 1 }));   // only on account 1: not compared
  assert.deepEqual(sharedPairs(ts), [{ a: 1, b: 2, n: 12 }]);
  const h = sameIdeas(ts, 1, 2);
  assert.equal(h.n, 12);
  near(h.diff, 14.5 / 50, '13.5 of spread and 1 of slippage per idea, in R of 50');
  near(h.parts.spread, 13.5 / 50);
  near(h.parts.slip, 1 / 50);
  near(h.parts.paid, 0);
  near(h.parts.before, 0, 'nothing else differs');
  near(h.parts.before + h.parts.spread + h.parts.slip + h.parts.paid, h.diff, 'the parts add up to the gap');
  assert.ok(h.lo <= h.diff && h.diff <= h.hi);
  assert.equal(h.spreadN, 12);
  assert.equal(sameIdeas(ts, 2, 1).diff, -h.diff, 'swapping the accounts flips the sign');
});

test('costs by stop size, by instrument and over time', () => {
  const ts = [fill({ id: 1, sl_initial: 1.0997 }), fill({ id: 2, sl_initial: 1.0993 }), fill({ id: 3, sl_initial: 1.0985 }),
    fill({ id: 4, market: 'Indices', symbol: 'US30', symbol_norm: 'US30', commission: 0, close_time: 1500 })];
  const b = byStopSize(ts);
  assert.deepEqual(b.map(x => x.n), [1, 1, 1, 0, 0], 'indices are left out');
  near(b[0].stopPips, 3);
  near(b[0].paidR, 6 / 50);
  const s = bySymbol(ts);
  assert.deepEqual(s.map(x => x.symbol), ['EURUSD', 'US30'], 'most paid first');
  near(s[0].commPerLot, 5);
  const cv = costCurve(ts);
  assert.equal(cv[0].paid, 1, 'in close order: the US30 fill closed first');
  assert.equal(cv.at(-1).gross, 400);
  assert.equal(cv.at(-1).net, 400 - 19);
});

test('get_costs reports each account and the same ideas on both', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-costs-'));
  const store = new Store(dir), ing = new Ingestor(store);
  const accts = [{ login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 },
    { login: '10000002', server: 'S2', company: 'Broker Two', currency: 'USD', balance: 10000 }];
  const T0 = Date.UTC(2026, 6, 1, 8);
  for (let i = 0; i < 6; i++) accts.forEach((acct, k) => {
    const win = i % 2 === 0;
    const p = { id: String(800 + i * 2 + k), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: T0 + i * 3600000 + k * 1000, entry_price: 1.1,
      sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, spread_points: k ? 15 : 3, timeframe: 'M5' };
    ing.handle({ type: 'open', account: acct, position: p });
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: p.open_time + 1800000, exit_price: win ? 1.102 : 1.099,
      gross_profit: win ? 200 : -100, commission: k ? -7 : -5, swap: 0, fee: 0, exit_reason: win ? 'tp' : 'sl' } });
  });
  const j = loadJournal(store.db);
  const r = runTool(j, 'get_costs', {});
  assert.equal(r.accounts.length, 2);
  const [one, two] = r.accounts;
  assert.equal(one.fills, 6);
  assert.equal(one.money.paid_costs, 30);
  assert.equal(one.money.gross_pnl, 300);
  assert.equal(one.paid_costs_pct_of_gross_pnl, 10);
  assert.equal(two.commission_per_fx_lot_round_trip, 7);
  assert.ok(two.per_fill_r.spread_estimate > one.per_fill_r.spread_estimate);
  // the bridge links fills of one idea across accounts by time and symbol, so the six ideas are shared
  assert.equal(r.same_ideas.ideas, 6);
  assert.ok(r.same_ideas.difference_a_minus_b_r > 0, 'the cheaper account made more per idea');
  assert.equal(r.same_ideas.insufficient, true, 'below the minimum sample');
  const named = runTool(j, 'get_costs', { account_a: 'broker two', account_b: 'Broker One' });
  assert.ok(named.same_ideas.difference_a_minus_b_r < 0, 'accounts chosen by name, in that order');
  assert.match(runTool(j, 'get_costs', { account_a: 'Nowhere' }).same_ideas.error, /Nowhere/);
  store.close();
});
