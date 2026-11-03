// Keep the PC awake while a trade is open (1.11.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keepAwakeState, KeepAwake } from '../electron/keep-awake.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';

test('awake only with an open trade and MT5 running (or not yet checked)', () => {
  const open = { known: true, terminals: [{ name: 'Fusion' }] }, closed = { known: true, terminals: [] };
  assert.equal(keepAwakeState({ openTrades: 1, mt5: open }).on, true);
  assert.match(keepAwakeState({ openTrades: 2, mt5: open }).text, /2 trades open/);
  assert.equal(keepAwakeState({ openTrades: 1, mt5: { known: false, terminals: [] } }).on, true, 'before the first terminal check');
  assert.equal(keepAwakeState({ openTrades: 0, mt5: open }).state, 'idle');
  assert.equal(keepAwakeState({ openTrades: 3, mt5: closed }).state, 'nomt5', 'a trade left open in the journal never keeps a PC without MT5 up');
  assert.equal(keepAwakeState({ enabled: false, openTrades: 1, mt5: open }).on, false);
});

test('one blocker held at a time, released when done', () => {
  const calls = [], started = new Set();
  let next = 7;
  const blocker = {
    start: type => { calls.push(['start', type]); const id = next++; started.add(id); return id; },
    stop: id => { calls.push(['stop', id]); started.delete(id); },
    isStarted: id => started.has(id),
  };
  const k = new KeepAwake(blocker);
  assert.equal(k.set(true), true);
  assert.equal(k.set(true), true);
  assert.equal(k.set(false), false);
  assert.equal(k.set(false), false);
  assert.deepEqual(calls, [['start', 'prevent-app-suspension'], ['stop', 7]]);
});

test('open trades are counted from the journal', () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-awake-')));
  const ing = new Ingestor(store);
  const acct = { login: '10000001', server: 'S', company: 'B', currency: 'USD', balance: 10000 };
  const p = { id: '900', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: Date.UTC(2026, 10, 2, 9), entry_price: 1.1,
    sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, timeframe: 'M5' };
  assert.equal(store.openTradeCount(), 0);
  ing.handle({ type: 'open', account: acct, position: p });
  assert.equal(store.openTradeCount(), 1);
  ing.handle({ type: 'close', account: acct, position: { ...p, close_time: p.open_time + 600000, exit_price: 1.099,
    gross_profit: -100, commission: -5, swap: 0, fee: 0, exit_reason: 'sl', mae_price: 1.099, mfe_price: 1.1005 } });
  assert.equal(store.openTradeCount(), 0);
  store.close();
});
