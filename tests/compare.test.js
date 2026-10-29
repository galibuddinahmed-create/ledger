// Compare page, session / hour / last-N filters and quick date ranges (1.11.0).
process.env.TZ = 'Asia/Dubai';   // the owner's clock; local-time checks below assume it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionOf, sessionTimes, inHours, passesClock, clockFilterText, sessionId, datePreset, presetOf } from '../shared/sessions.js';
import { compareBy, headToHead } from '../shared/compare.js';
import { keepLastDecisions } from '../shared/decisions.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { runTool } from '../shared/journal-tools.js';
import { loadJournal } from '../shared/journal-read.js';

test('sessions follow London and New York daylight saving', () => {
  assert.equal(sessionOf(Date.UTC(2026, 0, 5, 12)), 'london', 'January 12:00 UTC: New York is still at 07:00');
  assert.equal(sessionOf(Date.UTC(2026, 6, 6, 12)), 'overlap', 'July 12:00 UTC: New York 08:00 EDT, London 13:00 BST');
  assert.equal(sessionOf(Date.UTC(2026, 2, 16, 12)), 'overlap', 'mid-March: the US has moved its clocks, the UK not yet');
  assert.equal(sessionOf(Date.UTC(2026, 0, 5, 21, 30)), 'newyork');
  assert.equal(sessionOf(Date.UTC(2026, 0, 5, 3)), 'asia');
  assert.equal(sessionOf(Date.UTC(2026, 0, 5, 23)), 'late');
  assert.equal(sessionId('NY'), 'newyork');
  assert.equal(sessionId('London-NY overlap'), 'overlap');
  assert.equal(sessionId('nowhere'), null);
});

test('session hours on this computer\'s clock', () => {
  const at = t => Object.fromEntries(sessionTimes(t).map(x => [x.id, `${x.from}–${x.to}`]));
  assert.deepEqual(at(new Date(2026, 9, 29, 12).getTime()),
    { asia: '04:00–12:00', london: '12:00–16:00', overlap: '16:00–21:00', newyork: '21:00–01:00', late: '01:00–04:00' });
  assert.deepEqual(at(new Date(2026, 0, 15, 12).getTime()),
    { asia: '04:00–12:00', london: '12:00–17:00', overlap: '17:00–21:00', newyork: '21:00–02:00', late: '02:00–04:00' });
});

test('hour and session filters', () => {
  const h = hr => new Date(2026, 0, 5, hr, 10).getTime();
  assert.equal(inHours(h(23), 22, 2), true, 'wraps past midnight');
  assert.equal(inHours(h(1), 22, 2), true);
  assert.equal(inHours(h(3), 22, 2), false);
  assert.equal(inHours(h(9), 9, 13), true);
  assert.equal(inHours(h(13), 9, 13), false, 'the end hour is not included');
  assert.equal(inHours(h(11), null, 12), true);
  assert.equal(inHours(h(5), 7, 7), true, 'same hour both ends = no limit');
  const london = Date.UTC(2026, 0, 5, 10);   // 14:10 in Dubai
  assert.equal(passesClock(london, { sessions: ['london'], hourFrom: '', hourTo: '' }), true);
  assert.equal(passesClock(london, { sessions: ['asia', 'newyork'], hourFrom: '', hourTo: '' }), false);
  assert.equal(passesClock(london, { sessions: [], hourFrom: '15', hourTo: '' }), false);
  assert.equal(passesClock(london, { sessions: [], hourFrom: '0', hourTo: '15' }), true, 'midnight is "0", not empty');
  assert.equal(clockFilterText({ sessions: ['london', 'overlap'], hourFrom: '9', hourTo: '13' }), 'London +1 · 09:00–13:00');
  assert.equal(clockFilterText({ sessions: [], hourFrom: '22', hourTo: '' }), '22:00–24:00');
  assert.equal(clockFilterText({ sessions: [], hourFrom: '', hourTo: '' }), '');
});

test('last N decisions keeps every fill of a decision and all open trades', () => {
  const t = (id, decision_id, open_time, extra = {}) => ({ id, decision_id, open_time, status: 'closed', r_multiple: 1, account_id: id, ...extra });
  const trades = [t(1, 'd1', 1), t(2, 'd1', 2), t(3, 'd2', 10), t(4, 'd3', 20), t(5, 'd4', 30, { status: 'open', r_multiple: null }), t(6, 'd5', 5, { r_multiple: null })];
  assert.deepEqual(keepLastDecisions(trades, 2).map(x => x.id), [3, 4, 5]);
  assert.deepEqual(keepLastDecisions(trades, 3).map(x => x.id), [1, 2, 3, 4, 5], 'closed trades without R never count');
  assert.equal(keepLastDecisions(trades, 0), trades);
});

test('quick date ranges', () => {
  const thu = new Date(2026, 9, 29, 15).getTime();
  assert.deepEqual(datePreset('today', thu), { from: '2026-10-29', to: '2026-10-29' });
  assert.deepEqual(datePreset('week', thu), { from: '2026-10-26', to: '' });
  assert.deepEqual(datePreset('lastweek', thu), { from: '2026-10-19', to: '2026-10-25' });
  assert.deepEqual(datePreset('month', thu), { from: '2026-10-01', to: '' });
  assert.deepEqual(datePreset('lastmonth', thu), { from: '2026-09-01', to: '2026-09-30' });
  assert.deepEqual(datePreset('3m', thu), { from: '2026-07-29', to: '' });
  assert.deepEqual(datePreset('year', thu), { from: '2026-01-01', to: '' });
  assert.deepEqual(datePreset('lastyear', thu), { from: '2025-01-01', to: '2025-12-31' });
  assert.deepEqual(datePreset('', thu), { from: '', to: '' });
  assert.deepEqual(datePreset('week', new Date(2026, 10, 1).getTime()), { from: '2026-10-26', to: '' }, 'Sunday belongs to the week that began on Monday');
  assert.deepEqual(datePreset('lastmonth', new Date(2026, 0, 15).getTime()), { from: '2025-12-01', to: '2025-12-31' });
  assert.equal(presetOf('2026-10-26', '', thu), 'week');
  assert.equal(presetOf('2026-10-02', '', thu), '', 'a hand-picked range');
  assert.equal(presetOf('', '', thu), '');
});

// 60 London decisions around +1R, 60 New York around −1R, 6 in Asia
function sampleDecisions() {
  const out = [], day = 86400000, wob = i => (i % 3 - 1) * 0.5;
  for (let i = 0; i < 60; i++) {
    out.push({ open_time: Date.UTC(2026, 0, 5, 10) + i * day, r: 1 + wob(i) });
    out.push({ open_time: Date.UTC(2026, 0, 5, 19) + i * day, r: -1 + wob(i) });
  }
  for (let i = 0; i < 6; i++) out.push({ open_time: Date.UTC(2026, 0, 5, 3) + i * day, r: i % 2 ? 2 : -1 });
  return out.sort((a, b) => a.open_time - b.open_time);
}

test('compare by session: every session listed, verdicts only with enough data', () => {
  const c = compareBy(sampleDecisions(), 'session', { minN: 30 });
  assert.deepEqual(c.rows.map(r => r.key), ['asia', 'london', 'overlap', 'newyork', 'late']);
  const by = Object.fromEntries(c.rows.map(r => [r.key, r]));
  assert.equal(by.london.n, 60);
  assert.equal(by.overlap.n, 0);
  assert.equal(by.asia.enough, false);
  assert.equal(by.asia.verdict, 'insufficient');
  assert.equal(by.london.vsRest, 'better');
  assert.equal(by.newyork.vsRest, 'worse');
  assert.ok(Math.abs(by.london.exp - 1) < 1e-9);
  assert.ok(by.london.expLo < 1 && by.london.expHi > 1);
  assert.equal(by.newyork.winRate, 0);
  assert.equal(c.tested, 2);
  assert.equal(c.total, 126);
  const share = c.rows.reduce((s, r) => s + (r.share || 0), 0);
  assert.ok(Math.abs(share - 100) < 1e-9);

  const h = headToHead(sampleDecisions(), 'session', 'london', 'newyork', { minN: 30 });
  assert.equal(h.verdict, 'a');
  assert.ok(Math.abs(h.diff - 2) < 1e-9);
  assert.equal(headToHead(sampleDecisions(), 'session', 'asia', 'london', { minN: 30 }).verdict, 'insufficient');

  const hours = compareBy(sampleDecisions(), 'hour', { minN: 30 });
  assert.deepEqual(hours.rows.map(r => r.key), ['07:00', '14:00', '23:00'], 'hourly lists only hours with trades, on the local clock');
  assert.deepEqual(compareBy(sampleDecisions(), 'day').rows.slice(0, 5).map(r => r.key), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
});

test('get_comparison and the clock filters in the AI tools', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-cmp-'));
  const store = new Store(dir), ing = new Ingestor(store);
  const T0 = Date.UTC(2026, 6, 1, 1);
  for (let i = 0; i < 48; i++) {
    const acct = { login: '10000001', server: 'S', company: 'B', currency: 'USD', balance: 10000 };
    const win = i % 3 === 0;
    const p = { id: String(500 + i), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: T0 + i * 3600000 * 3, entry_price: 1.1,
      sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, timeframe: 'M5' };
    ing.handle({ type: 'open', account: acct, position: p });
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: p.open_time + 1800000, exit_price: win ? 1.102 : 1.099,
      gross_profit: win ? 200 : -100, commission: -5, swap: 0, fee: 0, exit_reason: win ? 'tp' : 'sl', mae_price: 1.0995, mfe_price: 1.1015 } });
  }
  const j = loadJournal(store.db);
  const c = runTool(j, 'get_comparison', {});
  assert.equal(c.decisions, 48);
  assert.equal(c.groups.length, 5);
  assert.equal(c.groups.reduce((s, g) => s + g.n, 0), 48);
  assert.ok(c.groups.every(g => g.insufficient), 'no session has 30 decisions');
  assert.equal(c.groups[0].differs_from_rest, 'insufficient data');
  const london = c.groups.find(g => g.group === 'London');
  assert.equal(runTool(j, 'get_summary_stats', { filters: { sessions: ['London'] } }).decisions, london.n);
  const onlyLondon = runTool(j, 'get_comparison', { filters: { sessions: ['london'] } });
  assert.deepEqual(onlyLondon.groups.filter(g => g.n > 0).map(g => g.group), ['London']);

  const manual = j.trades.filter(t => { const h = new Date(t.open_time).getHours(); return h >= 9 && h < 17; }).length;
  assert.equal(runTool(j, 'get_summary_stats', { filters: { hour_from: 9, hour_to: 17 } }).decisions, manual);
  assert.equal(runTool(j, 'get_summary_stats', { filters: { sessions: ['London'], last_n_decisions: 3 } }).decisions, Math.min(3, london.n));

  const h = runTool(j, 'get_comparison', { by: 'session', a: 'London', b: 'New York' });
  assert.equal(h.head_to_head.n_a, london.n);
  assert.match(h.head_to_head.verdict, /not enough data/);
  assert.match(runTool(j, 'get_comparison', { a: 'London', b: 'Mars' }).head_to_head.error, /Mars/);
  const blocks = runTool(j, 'get_comparison', { by: 'hour2' });
  assert.ok(blocks.groups.every(g => /^\d\d–\d\d$/.test(g.group)));
  const first = blocks.groups[0].group.replace('–', '-');
  assert.equal(runTool(j, 'get_comparison', { by: 'hour2', a: first, b: blocks.groups[1].group }).head_to_head.n_a, blocks.groups[0].n, 'a plain hyphen finds the group');
});
