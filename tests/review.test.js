import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewIdeas, ideasByDay, dayKey, targetR } from '../shared/decisions.js';

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();   // local time, like the app
let id = 0;
const fill = (o) => ({ id: ++id, decision_id: null, account_id: 1, status: 'closed', r_multiple: 1, context: 'complete', symbol_norm: 'EURUSD', direction: 'long', ...o });

test('review ideas: one idea on three accounts is one row, its R is not summed', () => {
  const t0 = at(2026, 10, 21, 9, 12);
  const trades = [
    fill({ decision_id: 7, account_id: 1, open_time: t0, r_multiple: 1.2 }),
    fill({ decision_id: 7, account_id: 2, open_time: t0 + 60000, r_multiple: 1.2 }),
    fill({ decision_id: 7, account_id: 3, open_time: t0 + 30000, r_multiple: 1.2 }),
    fill({ decision_id: 8, account_id: 1, open_time: at(2026, 10, 21, 11, 40), r_multiple: -1, symbol_norm: 'XAUUSD', direction: 'short' }),
  ];
  const ideas = reviewIdeas(trades);
  assert.equal(ideas.length, 2);
  assert.equal(ideas[0].key, 7);
  assert.equal(ideas[0].accounts, 3);
  assert.ok(Math.abs(ideas[0].r - 1.2) < 1e-12, 'averaged across accounts, not 3.6');
  assert.deepEqual(ideas[0].fills.map(f => f.account_id), [1, 3, 2], 'fills in the order they opened');
  assert.equal(ideas[0].first.account_id, 1);
  const day = ideasByDay(ideas).get('2026-10-21');
  assert.equal(day.ideas.length, 2);
  assert.ok(Math.abs(day.r - 0.2) < 1e-12);
  assert.equal(day.closed, 2);
});

test('review ideas: open, incomplete and imported flags; an idea with an open fill has no R yet', () => {
  const t0 = at(2026, 10, 22, 10);
  const ideas = reviewIdeas([
    fill({ decision_id: 1, account_id: 1, open_time: t0, r_multiple: 2 }),
    fill({ decision_id: 1, account_id: 2, open_time: t0, status: 'open', r_multiple: null, context: 'pending' }),
    fill({ open_time: t0 + 3600000, context: 'none' }),
  ]);
  assert.equal(ideas[0].status, 'open');
  assert.equal(ideas[0].r, null);
  assert.equal(ideas[0].incomplete, true);
  assert.equal(ideas[1].key, `t${ideas[1].first.id}`, 'a fill without a decision is its own idea');
  assert.equal(ideas[1].noContext, true);
  const day = ideasByDay(ideas).get(dayKey(t0));
  assert.equal(day.closed, 1, 'only closed ideas count towards the day');
  assert.equal(day.r, 1);
});

test('days are local calendar days, the same key the diary uses', () => {
  assert.equal(dayKey(at(2026, 10, 21, 23, 59)), '2026-10-21');
  assert.equal(dayKey(at(2026, 10, 22, 0, 1)), '2026-10-22');
  assert.equal(dayKey(at(2026, 1, 5)), '2026-01-05');
  const late = reviewIdeas([fill({ open_time: at(2026, 3, 9, 23, 30) }), fill({ open_time: at(2026, 3, 10, 0, 30) })]);
  assert.deepEqual([...ideasByDay(late).keys()], ['2026-03-09', '2026-03-10']);
});

test('planned target in R follows TP moves and keeps the first one', () => {
  // EURAUD short like 2 Nov: 31.1-pip stop, $120.01 to the stop + $2.76 commission
  const t = { direction: 'short', entry_price: 1.59743, sl_initial: 1.60054, tp_initial: 1.59143, tp_current: 1.59143, digits: 5, risk_money: 120.01, risk_total: 122.77 };
  const first = targetR(t);
  assert.equal(first.moved, false);
  assert.ok(Math.abs(first.now - (600 / 311 * 120.01 / 122.77 - 2.76 / 122.77)) < 1e-9, 'net of commission');
  const moved = targetR({ ...t, tp_current: 1.58843 });
  assert.equal(moved.moved, true);
  assert.ok(moved.now > first.now);
  assert.ok(Math.abs(moved.first - first.now) < 1e-12, 'the first target is kept');
  assert.equal(targetR({ ...t, tp_current: 0 }).removed, true, 'TP taken off');
  assert.equal(targetR({ ...t, tp_current: null }).moved, false, 'older rows without a current target use the first one');
  const long = targetR({ direction: 'long', entry_price: 1.1, sl_initial: 1.099, tp_initial: 1.102, tp_current: 1.103, digits: 5 });
  assert.ok(Math.abs(long.now - 3) < 1e-6 && Math.abs(long.first - 2) < 1e-6, 'no commission figures: plain stop distances');
  assert.equal(targetR({ direction: 'long', entry_price: 1.1, sl_initial: null, tp_initial: 1.102 }), null, 'no stop, no R');
});
