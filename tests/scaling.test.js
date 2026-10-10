// Scaling in (a second fill added to an idea) and the original stop of imported trades.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { positionsFromReport, importPositions } from '../electron/importer.js';
import { decisionOutcomes, ideasByAccount, decisionRisk } from '../shared/decisions.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-test-'));
const acct = login => ({ login: String(login), server: 'Demo-Server', company: 'Test Broker', currency: 'USD', balance: 10000, equity: 10000 });
const T0 = Date.UTC(2026, 8, 1, 9, 0, 0);
const H = 3600000;

function open(id, { t = T0, entry = 1.1, sl = 1.099, volume = 1, risk = 100, login = 111 } = {}) {
  return { type: 'open', account: acct(login), position: { id: String(id), symbol: 'EURUSD', direction: 'long', volume, open_time: t, entry_price: entry,
    sl_initial: sl, tp_initial: 1.102, sl, tp: 1.102, risk_money: risk, balance: 10000, digits: 5, point: 0.00001,
    tick_size: 0.00001, tick_value: 1, timeframe: 'H4' } };
}
function close(id, { t = T0 + 10 * H, exit = 1.102, gross, deals = [], login = 111, reason = 'tp' } = {}) {
  return { type: 'close', account: acct(login), position: { id: String(id), symbol: 'EURUSD', direction: 'long', close_time: t, exit_price: exit,
    gross_profit: gross, commission: 0, swap: 0, fee: 0, exit_reason: reason, deals } };
}

test('hedging: a limit fill added on a pullback joins the idea, and R is weighted by risk', () => {
  const store = new Store(tmp());
  const opened = [];
  const ing = new Ingestor(store, { onTradeOpened: id => opened.push(id) });
  ing.handle(open(1));                                                             // market: 10 pips risk, $100
  const first = store.listTrades()[0];
  ing.saveEntryContext({ tradeIds: [first.id], setupTagId: 1, tagIds: [1], timeframe: 'H4', notes: 'thesis' });
  ing.handle(open(2, { t: T0 + 2 * H, entry: 1.0995, risk: 50 }));               // limit on the pullback: 5 pips, $50
  const [a, b] = store.listTrades();
  assert.equal(a.decision_id, b.decision_id, 'one idea');
  assert.equal(b.context, 'complete', 'the limit fill inherits the entry context');
  assert.equal(opened.length, 1, 'no second prompt for a scale-in once the idea has its context');

  ing.handle(close(1, { gross: 200 }));                                            // +2R
  ing.handle(close(2, { gross: 250 }));                                            // +5R
  const ds = decisionOutcomes(store.listTrades());
  assert.equal(ds.length, 1, 'counted once in the edge statistics');
  assert.ok(Math.abs(ds[0].r - 3) < 1e-9, '$450 won on $150 risked = +3R, not the average of +2R and +5R');

  // a new trade after the idea closed is a new idea
  ing.handle(open(3, { t: T0 + 20 * H }));
  assert.notEqual(store.listTrades()[2].decision_id, a.decision_id);
});

test('two accounts each scaling in: per-account R, then averaged across accounts', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  ing.handle(open(1, { login: 111 }));
  ing.handle(open(2, { login: 222, t: T0 + 60000 }));
  ing.handle(open(3, { login: 111, t: T0 + 2 * H, entry: 1.0995, risk: 50 }));
  ing.handle(open(4, { login: 222, t: T0 + 2 * H, entry: 1.0995, risk: 50 }));
  const ts = store.listTrades();
  assert.equal(new Set(ts.map(t => t.decision_id)).size, 1);
  for (const [id, g] of [[1, -100], [2, -100], [3, -50], [4, -50]]) ing.handle(close(id, { login: id % 2 ? 111 : 222, exit: 1.099, gross: g, reason: 'sl' }));
  const ds = decisionOutcomes(store.listTrades());
  assert.ok(Math.abs(ds[0].r + 1) < 1e-9, 'both fills stopped out = -1R');
  const ideas = ideasByAccount(store.listTrades());
  assert.equal(ideas.length, 2);
  assert.ok(ideas.every(i => Math.abs(i.risk_pct - 1.5) < 1e-9), 'idea risk is the sum of its fills');
  assert.ok(Math.abs(decisionRisk(store.listTrades()) - 1.5) < 1e-9);
});

test('netting: one position added to, then stopped out, is -1R', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  ing.handle(open(9));
  ing.handle({ type: 'update', account: acct(111), position: { id: '9', volume: 2, entry_price: 1.09975, sl: 1.099, tp: 1.102, time: T0 + 2 * H } });
  const ev = close(9, { exit: 1.099, gross: -150, reason: 'sl', deals: [
    { ticket: '91', time: T0, entry: 'in', volume: 1, price: 1.1 },
    { ticket: '92', time: T0 + 2 * H, entry: 'in', volume: 1, price: 1.0995 },
    { ticket: '93', time: T0 + 10 * H, entry: 'out', volume: 2, price: 1.099, profit: -150 }] });
  ev.position.risk_money = 100;                                                    // the EA reports the first fill's risk
  ing.handle(ev);
  let t = store.listTrades()[0];
  assert.ok(Math.abs(t.risk_money - 150) < 1e-9, 'risk covers both entries');
  assert.ok(Math.abs(t.r_multiple + 1) < 1e-9);
  ing.handle(ev);                                                                  // EA restart re-sends the close
  t = store.listTrades()[0];
  assert.ok(Math.abs(t.risk_money - 150) < 1e-9, 'a re-sent close does not scale the risk twice');
});

const HEAD = ['time', 'position', 'symbol', 'type', 'volume', 'price', 's/l', 't/p', 'time', 'price', 'commission', 'swap', 'profit'];
const row = (id, finalSl) => ['2026.09.01 10:00:00', id, 'EURUSD', 'buy', '1', '1.10000', finalSl, '', '2026.09.03 10:00:00', '1.10500', '0', '0', '500'];

test('import: no stop on the opening order means no guessed stop; the original stop can be entered by hand', () => {
  const parsed = { info: { login: '5550001', server: 'Demo' }, sections: { positions: { header: HEAD, rows: [row('101', '1.10000'), row('102', '1.09950')] } } };
  const pos = positionsFromReport(parsed);
  assert.equal(pos[0].sl_initial, null, 'stop moved to breakeven is not the original stop');
  assert.equal(pos[1].sl_initial, null, 'a tightened final stop is not used either (it would inflate R)');

  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const r = importPositions(store, ing, { info: parsed.info, positions: pos, hash: 'x', fileName: 'r.html', kind: 'mt5' });
  assert.equal(r.noStop, 2);
  const t = store.listTrades()[0];
  assert.equal(t.r_multiple, null);

  ing.editTrade(t.id, { sl_initial: 1.099 });
  const fixed = store.trade(t.id);
  assert.ok(Math.abs(fixed.risk_money - 100) < 1e-9);
  assert.ok(Math.abs(fixed.r_multiple - 5) < 1e-9, '+50 pips on a 10-pip stop');
  assert.equal(store.trade(store.listTrades()[1].id).sl_initial, null, 'the stop is set on this fill only');
  assert.throws(() => ing.editTrade(t.id, { sl_initial: 1.2 }), /losing side/);
});
