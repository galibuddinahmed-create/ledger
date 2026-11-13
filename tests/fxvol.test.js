// FX volatility at entry (1.18): FXVolIndex's daily history file, each trade matched to the day it opened, and where
// the figures are used (Compare, the filter, the AI tools).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseVolCsv, serverDay, volIndex, volAt, applyVolatility, passesVol, weekKey, yearOrder, volSummary, fileSafeServer } from '../shared/fxvol.js';
import { compareBy } from '../shared/compare.js';
import { buildDecisions } from '../shared/decisions.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { VolWatcher, volDirFor } from '../electron/vol-watch.js';
import { loadJournal } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const DOT = String.fromCharCode(0xB7);   // the middle dot, as MT5 writes it in an ANSI file
const HEAD = 'date,vol_5d,vol_20d,ratio,week,year_pct,year,pairs';
const row = (d, v5, v20, week, pct, year) => `${d},${v5},${v20},${(v5 / v20).toFixed(3)},${week},${pct ?? ''},${year ?? ''},28`;
const BUSY = `Busier than the month ${DOT} rising`, QUIET = `Quieter than the month ${DOT} easing`;
const FILE = [HEAD,
  row('2026-11-05', 7.10, 6.50, BUSY, 71.2, 'Livelier than most of the year'),
  row('2026-11-06', 7.00, 6.55, BUSY, 72.0, 'Livelier than most of the year'),
  row('2026-11-09', 6.40, 6.60, QUIET, 64.3, 'About average for the year'),
  row('2026-11-10', 6.30, 6.62, QUIET, 64.8, 'About average for the year'),
  row('2026-11-11', 6.20, 6.70, QUIET, '', ''),
  '2026-11-12,6.10',                     // still being written
].join('\r\n') + '\r\n';
const UTC = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);

test('the history file: its rows by column name, the words as MT5 writes them, a half-written line left for later', () => {
  const rows = parseVolCsv(FILE, 'FusionMarkets-Demo');
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0], { server: 'FusionMarkets-Demo', day: '2026-11-05', vol_5d: 7.1, vol_20d: 6.5, ratio: 1.092, week: BUSY, year_pct: 71.2,
    year: 'Livelier than most of the year', pairs: 28 });
  assert.equal(rows[4].year_pct, null, 'no full year before it: no rank');
  assert.deepEqual(parseVolCsv('nonsense\r\n1,2,3'), []);
  assert.equal(fileSafeServer('Broker:Live/1'), 'Broker_Live_1');
});

test('server day: midnight is 17:00 New York, its daylight saving followed', () => {
  assert.equal(serverDay(UTC(2026, 11, 12, 21, 59)), '2026-11-12', 'winter: 16:59 New York');
  assert.equal(serverDay(UTC(2026, 11, 12, 22, 0)), '2026-11-13', 'winter: 17:00 New York starts the next day');
  assert.equal(serverDay(UTC(2026, 7, 15, 20, 59)), '2026-07-15', 'summer: 16:59 New York');
  assert.equal(serverDay(UTC(2026, 7, 15, 21, 0)), '2026-07-16', 'summer: 17:00 New York');
  assert.equal(serverDay(UTC(2026, 3, 9, 21, 30)), '2026-03-10', 'the Monday after the March change: 17:30 New York');
  assert.equal(serverDay(UTC(2026, 3, 6, 21, 30)), '2026-03-06', 'the Friday before it: 16:30 New York');
  assert.equal(serverDay(UTC(2026, 11, 15, 22, 5)), '2026-11-16', 'Sunday evening is Monday on the server');
});

test('a trade gets what the panel showed that day: the last completed day before it, own server first', () => {
  const idx = volIndex(parseVolCsv(FILE, 'FusionMarkets-Demo'));
  // Monday 9 Nov, 10:00 UTC: the newest completed day is Friday 6 Nov
  let v = volAt(UTC(2026, 11, 9, 10), 'FusionMarkets-Demo', idx);
  assert.deepEqual([v.as_of, v.vol_5d, v.vol_20d, v.busier, v.week], ['2026-11-06', 7.0, 6.55, true, BUSY]);
  // Sunday evening 8 Nov (Monday on the server): Friday's too
  assert.equal(volAt(UTC(2026, 11, 8, 22, 30), 'FusionMarkets-Demo', idx).as_of, '2026-11-06');
  // Tuesday 10 Nov after 17:00 New York (Wednesday on the server): Tuesday's
  assert.equal(volAt(UTC(2026, 11, 10, 22, 30), 'FusionMarkets-Demo', idx).as_of, '2026-11-10');
  // another broker's trade: the history there is
  v = volAt(UTC(2026, 11, 10, 9), 'FTMO-Server4', idx);
  assert.deepEqual([v.as_of, v.server], ['2026-11-09', 'FusionMarkets-Demo']);
  // own server first when both have the day
  const both = volIndex([...parseVolCsv(FILE, 'FusionMarkets-Demo'), { server: 'FTMO-Server4', day: '2026-11-09', vol_5d: 9, vol_20d: 9, ratio: 1, week: BUSY, year_pct: 50, year: 'x' }]);
  assert.equal(volAt(UTC(2026, 11, 10, 9), 'FTMO-Server4', both).vol_5d, 9);
  assert.equal(volAt(UTC(2026, 11, 10, 9), 'FusionMarkets-Demo', both).vol_5d, 6.4);
  // before the history, or after a gap of more than a week: none
  assert.equal(volAt(UTC(2026, 11, 2, 9), 'FusionMarkets-Demo', idx), null);
  assert.equal(volAt(UTC(2026, 11, 25, 9), 'FusionMarkets-Demo', idx), null);
  assert.equal(volAt(UTC(2026, 11, 10, 9), 'X', volIndex([])), null);
  assert.deepEqual(volSummary(parseVolCsv(FILE, 'S')), [{ server: 'S', days: 5, first: '2026-11-05', last: '2026-11-11' }]);
});

test('Compare, the filter and the AI see the same groups; trades without a figure are left out and counted', () => {
  const rows = parseVolCsv(FILE, 'S');
  const trades = [9, 9, 10, 10, 11, 12, 2].map((d, i) => ({ open_time: UTC(2026, 11, d, 10), account_server: 'S', r: i % 2 ? 1 : -1 }));
  applyVolatility(trades, rows);
  assert.deepEqual(trades.map(t => weekKey(t.vol)), ['busier', 'busier', 'quieter', 'quieter', 'quieter', 'quieter', null]);
  const decisions = trades.map((t, i) => ({ key: i, r: t.r, open_time: t.open_time, vol: t.vol }));
  const c = compareBy(decisions, 'volWeek', { minN: 2 });
  assert.deepEqual(c.rows.map(r => [r.label, r.n]), [['Busier than the month', 2], ['Quieter than the month', 4]]);
  assert.equal(c.missing, 1);
  assert.equal(c.total, 6);
  const y = compareBy(decisions, 'volYear', { minN: 2 });
  assert.deepEqual(y.rows.map(r => r.label), ['About average for the year', 'Livelier than most of the year'], 'calmest first, by their rank');
  assert.deepEqual(yearOrder(rows), ['About average for the year', 'Livelier than most of the year']);
  assert.equal(passesVol(trades[0].vol, { volWeek: 'busier' }), true);
  assert.equal(passesVol(trades[0].vol, { volWeek: 'quieter' }), false);
  assert.equal(passesVol(null, { volWeek: '', volYears: [] }), true, 'no filter: every trade');
  assert.equal(passesVol(null, { volYears: ['About average for the year'] }), false);
});

function journal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-fxvol-'));
  const store = new Store(path.join(root, 'data'));
  const ing = new Ingestor(store);
  const acct = { login: '10000001', server: 'FusionMarkets-Demo', company: 'Broker One', currency: 'USD', balance: 10000 };
  const open = (id, t, dir) => ing.handle({ type: 'open', account: acct, position: { id, symbol: 'EURUSD', direction: dir, volume: 1, open_time: t,
    entry_price: 1.1, sl_initial: dir === 'long' ? 1.099 : 1.101, risk_money: 100, balance: 10000, digits: 5, point: 0.00001 } });
  return { root, store, open, bridgeDir: path.join(root, 'Common', 'Files', 'TradeJournal') };
}

test('the journal keeps every day it has read, and each trade gets its figures when read, old trades included', () => {
  const j = journal();
  j.open('900', UTC(2026, 11, 9, 10), 'long');
  assert.equal(j.store.listTrades()[0].vol, null, 'no history yet');
  const dir = volDirFor(j.bridgeDir);
  assert.equal(path.basename(dir), 'FXVolIndex', 'beside the bridge folder, as MT5 Common\\Files');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'FusionMarkets-Demo_daily.csv'), FILE, 'latin1');
  let changes = 0;
  const w = new VolWatcher({ dir, store: j.store, onChange: () => changes++ });
  w.poll(); w.poll();
  assert.equal(j.store.listVolDays().length, 5);
  assert.equal(changes, 1, 'an unchanged file is not read twice');
  const t = j.store.listTrades()[0];
  assert.deepEqual([t.vol.as_of, t.vol.vol_20d, t.vol.week], ['2026-11-06', 6.55, BUSY], 'the trade from before the file now has its figures');
  const closed = j.store.listTrades().map(x => ({ ...x, status: 'closed', r_multiple: 1, close_time: x.open_time + 60000 }));   // decisions come from closed trades
  assert.equal(buildDecisions(closed)[0].vol.as_of, '2026-11-06', 'a decision takes its first fill\'s');
  // the next day's file: a new row, one revised, the oldest gone from the file but kept in the journal
  fs.writeFileSync(path.join(dir, 'FusionMarkets-Demo_daily.csv'), [HEAD, row('2026-11-06', 7.05, 6.55, BUSY, 72, 'Livelier than most of the year'),
    row('2026-11-09', 6.4, 6.6, QUIET, 64.3, 'About average for the year'), row('2026-11-12', 6.1, 6.7, QUIET, 60, 'About average for the year')].join('\r\n') + '\r\n', 'latin1');
  w.poll();
  assert.equal(changes, 2);
  assert.deepEqual(j.store.listVolDays().map(r => r.day), ['2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12']);
  assert.equal(j.store.upsertVolDays(parseVolCsv(FILE, 'FusionMarkets-Demo').slice(0, 1)), 0, 'the same row again changes nothing');
  assert.equal(loadJournal(j.store.db).trades[0].vol.vol_5d, 7.05, 'the AI connector sees it too');
  j.store.close();
});

test('AI tools: the figures on each trade, a volatility filter, and Compare by volatility', () => {
  const j = journal();
  j.open('901', UTC(2026, 11, 9, 10), 'long');
  j.open('902', UTC(2026, 11, 10, 10), 'short');
  j.store.upsertVolDays(parseVolCsv(FILE, 'FusionMarkets-Demo'));
  const jr = loadJournal(j.store.db);
  const one = runTool(jr, 'get_trade', { trade_id: jr.trades[0].id });
  assert.deepEqual(one.fx_volatility_at_entry, { five_day_pct_a_year: 7, twenty_day_pct_a_year: 6.55, ratio_5d_to_20d: 1.069, this_week: BUSY,
    year_rank_pct: 72, this_year: 'Livelier than most of the year', as_of_day: '2026-11-06', from_server: 'FusionMarkets-Demo' });
  const list = runTool(jr, 'list_trades', { filters: { volatility_week: 'quieter' } });
  assert.deepEqual(list.trades.map(t => t.fx_vol_at_entry), [{ pct_5d: 6.4, pct_20d: 6.6, week: 'quieter', year: 'About average for the year' }]);
  assert.equal(runTool(jr, 'list_trades', { filters: { volatility_year: ['livelier than most of the year'] } }).total_matching, 1, 'words in any case');
  const cmp = runTool(jr, 'get_comparison', { by: 'volWeek' });
  assert.equal(cmp.left_out_without_volatility_figure, 0);
  assert.match(cmp.volatility, /This week/);
  j.store.close();
});
