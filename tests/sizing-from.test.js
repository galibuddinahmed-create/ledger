// The sizing date (1.20, Using it efficiently?): the recommendation uses the closed decisions from that day on,
// everywhere it is worked out (the app, the planned risk on new trades, the AI tools).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sizingTrades, sizingFromMs, decisionOutcomes } from '../shared/decisions.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { loadJournal } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const DAY = 86400000;

test('the sizing date keeps the closed trades opened on or after its local midnight; none set keeps all', () => {
  const from = new Date('2026-06-01T00:00:00').getTime();
  const trades = [{ id: 1, open_time: from - 1 }, { id: 2, open_time: from }, { id: 3, open_time: from + DAY }];
  assert.deepEqual(sizingTrades(trades, { sizingFrom: '2026-06-01' }).map(t => t.id), [2, 3]);
  assert.equal(sizingTrades(trades, { sizingFrom: '' }).length, 3);
  assert.equal(sizingTrades(trades, {}).length, 3);
  assert.equal(sizingFromMs({ sizingFrom: 'nonsense' }), null);
  assert.equal(sizingFromMs({ sizingFrom: '2026-06-01' }), from);
});

test('the recommendation everywhere uses the decisions since the date: new trades, get_sizing, the other tools', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-sizing-from-'));
  const s = new Store(dir), ing = new Ingestor(s);
  const acct = { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 };
  const T0 = new Date('2026-01-05T10:00:00').getTime();
  const trade = (i, t, win) => {
    const p = { id: String(1000 + i), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: t, entry_price: 1.1, sl_initial: 1.099,
      risk_money: 100, balance: 10000, digits: 5, point: 0.00001 };
    ing.handle({ type: 'open', account: acct, position: p });
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: t + 3600000, exit_price: win ? 1.103 : 1.099,
      gross_profit: win ? 300 : -100, commission: 0, swap: 0, fee: 0, exit_reason: win ? 'tp' : 'sl' } });
  };
  // a losing learning period, then 120 decisions of a clear edge from June
  for (let i = 0; i < 60; i++) trade(i, T0 + i * DAY, i % 4 === 0);
  const june = new Date('2026-06-01T00:00:00').getTime();
  for (let i = 0; i < 120; i++) trade(100 + i, june + i * DAY / 2 + 3600000, i % 2 === 0);

  let j = loadJournal(s.db);
  const all = runTool(j, 'get_sizing', {});
  assert.equal(all.decisions_used, 180);
  assert.match(all.decisions_from, /all closed decisions/);

  s.setSettings({ sizingFrom: '2026-06-01' });
  j = loadJournal(s.db);
  const since = runTool(j, 'get_sizing', {});
  assert.equal(since.decisions_used, 120, 'the learning period is left out');
  assert.equal(since.decisions_from, '2026-06-01');
  assert.ok(since.recommended_risk_per_trade_pct > all.recommended_risk_per_trade_pct, 'the edge since June sizes higher than one diluted by the learning period');
  assert.equal(decisionOutcomes(j.trades.filter(t => t.status === 'closed')).length, 180, 'the trades themselves are all still in the journal');
  // the risk tools default to the same recommendation
  assert.equal(runTool(j, 'get_returns', {}).risk_per_trade_pct, since.recommended_risk_per_trade_pct);

  // a new trade's planned risk (stamped at open) uses it too
  ing.invalidate(); ing._rec = null;
  ing.handle({ type: 'open', account: acct, position: { id: '9999', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: june + 200 * DAY,
    entry_price: 1.1, sl_initial: 1.099, risk_money: 100, balance: 10000, digits: 5, point: 0.00001 } });
  const fresh = s.listTrades().find(t => t.position_id === '9999');
  assert.equal(+fresh.planned_risk_rec.toFixed(3), +since.recommended_risk_per_trade_pct.toFixed(3));
  s.close();
});
