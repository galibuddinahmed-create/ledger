import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { BridgeWatcher } from '../electron/watcher.js';
import { swapInJournal } from '../electron/backup.js';
import { tradeFrequency } from '../shared/growth.js';
import { concurrency } from '../shared/decisions.js';
import { pipSize } from '../shared/symbols.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-audit-'));
const T0 = Date.UTC(2026, 9, 5, 9);
const acct = (login = '10000001', server = 'S') => ({ login, server, company: 'B', currency: 'USD', balance: 10000 });
const pos = (id, extra = {}) => ({ id: String(id), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: T0, entry_price: 1.1,
  sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, mae_price: 1.0995, mfe_price: 1.1005, ...extra });
const closeEv = (id, extra = {}) => ({ type: 'close', account: acct(), position: { ...pos(id), close_time: T0 + 3600000, exit_price: 1.1003,
  gross_profit: 30, commission: -4.5, swap: 0, fee: 0, exit_reason: 'client', held_tracking: true, ...extra } });

test('a close reported twice keeps the held-to-plan result and does not prompt again', () => {
  const store = new Store(tmp());
  const closed = [];
  const ing = new Ingestor(store, { onTradeClosed: id => closed.push(id) });
  ing.handle({ type: 'open', account: acct(), position: pos(1) });
  ing.handle(closeEv(1));
  ing.handle({ type: 'held', account: acct(), position: { id: '1', status: 'tp', price: 1.102, time: T0 + 7200000 } });
  const held = store.tradeByPosition(1, '1').held_r;
  assert.ok(held > 0);
  ing.handle(closeEv(1));                                           // the bridge re-reports the close after a restart
  const t = store.tradeByPosition(1, '1');
  assert.equal(t.held_status, 'tp');
  assert.equal(t.held_r, held);
  assert.equal(closed.length, 1, 'only the first close prompts');
});

test('the original stop accepts a comma decimal and refuses text that is not a price', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  ing.handle({ type: 'open', account: acct(), position: pos(1) });
  ing.handle(closeEv(1));
  const t = store.tradeByPosition(1, '1');
  ing.editTrade(t.id, { sl_initial: '1,0985' });
  assert.equal(store.trade(t.id).sl_initial, 1.0985);
  assert.throws(() => ing.editTrade(t.id, { sl_initial: '1.09x' }), /not a price/);
  assert.equal(store.trade(t.id).sl_initial, 1.0985, 'a bad entry leaves the stop and R alone');
  ing.editTrade(t.id, { sl_initial: '' });
  assert.equal(store.trade(t.id).sl_initial, null, 'empty clears it on purpose');
});

test('a CSV account without a server joins an existing login only when it is the only one', () => {
  const store = new Store(tmp());
  const a = store.ensureAccount({ login: '10000001', server: 'Broker-A' }).id;
  assert.equal(store.ensureAccount({ login: '10000001', server: '' }).id, a, 'one match: same account');
  store.ensureAccount({ login: '10000002', server: 'Broker-A' });
  store.ensureAccount({ login: '10000002', server: 'Broker-B' });
  const csv = store.ensureAccount({ login: '10000002', server: '' });
  assert.equal(csv.created, true, 'two brokers with that login: a separate account, not a guess');
});

test('trading pace over a filtered past period ends at the filter, not today', () => {
  const sept = Array.from({ length: 30 }, (_, i) => ({ open_time: Date.UTC(2026, 8, 1) + i * 86400000 }));
  const end = Date.UTC(2026, 8, 30, 23, 59, 59);
  const f = tradeFrequency(sept, { now: Date.UTC(2026, 11, 1), until: end });
  assert.ok(Math.abs(f.weeks - (end - sept[0].open_time) / (7 * 86400000)) < 1e-9);
  assert.ok(f.perWeek > 6.9 && f.perWeek < 7.1);
});

test('gold and silver pips follow the market convention whatever the digits', () => {
  assert.equal(pipSize('XAUUSD', 2, 0.01), 0.1);
  assert.equal(pipSize('XAUUSD.r', 3, 0.001), 0.1);
  assert.equal(pipSize('XAGUSD', 3, 0.001), 0.01);
  assert.ok(Math.abs(pipSize('EURUSD', 5, 0.00001) - 0.0001) < 1e-12);
});

test('trades open at once: per account, scaled-in fills of one idea count once', () => {
  const t = (id, account_id, decision_id, open_time, close_time, risk_pct) => ({ id, account_id, decision_id, open_time, close_time, risk_pct });
  const c = concurrency([t(1, 1, 10, 0, 100, 0.5), t(2, 1, 10, 10, 100, 0.25), t(3, 1, 11, 20, 50, 0.5), t(4, 2, 12, 30, 90, 0.5), t(5, 1, 13, 120, 200, 0.5)]);
  assert.deepEqual(c.get(3), { count: 2, risk: 1.25 });
  assert.equal(c.get(4).count, 1, 'another account is counted separately');
  assert.equal(c.get(5).count, 1, 'earlier trades had closed');
});

test('an event that fails once is retried, not thrown away', () => {
  const dir = tmp();
  let calls = 0;
  const errors = [];
  const w = new BridgeWatcher({ dir, onEvent: () => { if (++calls < 3) throw new Error('database is locked'); }, onError: f => errors.push(f) });
  fs.mkdirSync(w.inbox, { recursive: true });
  fs.writeFileSync(path.join(w.inbox, '1_000001_10000001.json'), JSON.stringify({ type: 'open', sent: T0 }));
  w.drain(); w.drain(); w.drain();
  assert.equal(calls, 3);
  assert.equal(errors.length, 0);
  assert.equal(fs.readdirSync(w.inbox).length, 0, 'archived after the third try');
  assert.equal(fs.existsSync(w.failed) ? fs.readdirSync(w.failed).length : 0, 0);
});

test('a restore that cannot read the backup leaves the journal untouched', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'ledger.db'), 'current journal');
  assert.throws(() => swapInJournal(dir, path.join(dir, 'missing.db'), null));
  assert.equal(fs.readFileSync(path.join(dir, 'ledger.db'), 'utf8'), 'current journal');
  assert.equal(fs.existsSync(path.join(dir, 'ledger.db.restore')), false);
});
