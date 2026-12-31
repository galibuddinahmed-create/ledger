import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rng } from '../shared/stats.js';
import { parseAlertsCsv, matchAlerts, setupsOf, whatIfStops, stopsToCommR, commissionRatios, typicalTarget, takenR, alertStats } from '../shared/alerts.js';

const HEAD = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode';
const CSV = [HEAD,
  'EURCHF-M30-202610260330,2026-10-26 04:00:00,2026-10-26 08:00:00,2026-10-26 03:30:00,EURCHF,EURCHF,M30,BUY,engulfing,0.92449,0.92450,0.92412,97,0.92422,0.92414,15.8,0.92269,+1,+1,CSM and FMM lists',
  'GBPCAD-M10-202610261100,2026-10-26 11:10:02,2026-10-26 15:10:02,2026-10-26 11:00:00,GBPCAD,GBPCAD,M10,SELL,engulfing,1.87068,1.87167,1.87066,98,1.87099,1.87645,83.6,1.87282,-1,-1,CSM and FMM lists',
  'GBPCAD-M12-202610261100,2026-10-26 11:12:02,2026-10-26 15:12:02,2026-10-26 11:00:00,GBPCAD,GBPCAD,M12,SELL,engulfing,1.87034,1.87167,1.87034,100,1.87140,1.87644,82.6,1.87282,-1,-1,CSM and FMM lists',
  'CADCHF-M10-202610261100,2026-10-26 11:15:32,2026-10-26 15:15:32,2026-10-26 11:00:00,CADCHF,CADCHF,M10,BUY,engulfing,0.58927,0.58934,0.58895,82,0.58913,0.58712,19.3,0.58803,+1,+1,CSM and FMM lists',
  'NZDUSD-M5-202610261435,2026-10-26 14:40:01,2026-10-26 18:40:01,2026-10-26 14:35:00,NZDUSD,NZDUSD,M5,SELL,engulfing,0.56751,0.56771,0.56751,100,0.56757,0.56846,88.1,0.56943,-1,-1,CSM and FMM lists',
  'NZDUSD-M10-202610261500,2026-10-26 15:10:01,2026-10-26 19:10:01,2026-10-26 15:00:00,NZDUSD,NZDUSD,M10,SELL,engulfing,0.56777,0.56799,0.56776,96,0.56788,0.56846,83.9,0.56943,-1,-1,CSM and FMM lists',
  'NZDUSD-M12-202610261524,2026-10-26 15:36:01,2026-10-26 19:36:01,2026-10-26 15:24:00,NZDUSD,NZDUSD,M12,SELL,engulfing,0.56782,0.56805,0.56780,92,0.56794,0.56845,91.4,0.56943,-1,-1,CSM and FMM lists',
].join('\r\n') + '\r\n';
const utc = (h, m, s = 0) => Date.UTC(2026, 9, 26, h, m, s);
const trade = o => ({ id: o.id, decision_id: o.id, account_id: 1, status: 'closed', context: 'complete', ...o });
// Galib's two trades that day (times as in his journal)
const TRADES = [
  trade({ id: 80, symbol_norm: 'EURCHF', direction: 'long', open_time: utc(4, 4, 49), r_multiple: -1 }),
  trade({ id: 81, symbol_norm: 'GBPCAD', direction: 'short', open_time: utc(11, 11, 38), r_multiple: -1 }),
];

test('alert log: the scanner\'s header and lines, UTC times, a half-written last line left for later', () => {
  const rows = parseAlertsCsv(CSV + 'EURUSD-M6-202610261430,2026-10-26 14:36:02,2026-10-26 18:36', 'FusionMarkets-Demo');
  assert.equal(rows.length, 7);
  const a = rows[0];
  assert.equal(a.alert_id, 'EURCHF-M30-202610260330');
  assert.equal(a.alert_utc, utc(4, 0));
  assert.equal(a.candle_open_utc, utc(3, 30));
  assert.deepEqual([a.pair, a.tf, a.side, a.server, a.low, a.high, a.stoch, a.csm], ['EURCHF', 'M30', 'BUY', 'FusionMarkets-Demo', 0.92412, 0.9245, 15.8, 1]);
  assert.equal(parseAlertsCsv('﻿' + HEAD + '\n"X-M5-1",2026-10-26 01:00:00,,,"EUR,USD",EURUSD,M5,sell,,,,,,,,,,,,')[0].pair, 'EUR,USD', 'quotes and a byte-order mark');
  assert.deepEqual(parseAlertsCsv('not,a,log\n1,2,3'), []);
});

test('taken: same pair and side from 2 min before to 30 min after the alert, any timeframe; otherwise rejected', () => {
  const m = matchAlerts(parseAlertsCsv(CSV), TRADES, { now: utc(23, 0) });
  const st = Object.fromEntries(m.map(a => [a.alert_id, a.status]));
  assert.equal(st['EURCHF-M30-202610260330'], 'taken', '4.8 min after');
  assert.equal(st['GBPCAD-M10-202610261100'], 'taken', '1.6 min after the M10 alert');
  assert.equal(st['GBPCAD-M12-202610261100'], 'taken', '24 s before the M12 alert');
  assert.equal(st['CADCHF-M10-202610261100'], 'rejected');
  assert.equal(st['NZDUSD-M5-202610261435'], 'rejected');
  const live = matchAlerts(parseAlertsCsv(CSV), TRADES, { now: utc(15, 50) });
  assert.equal(live.find(a => a.alert_id === 'NZDUSD-M12-202610261524').status, 'waiting', 'inside its 30 minutes');
  const over = matchAlerts(parseAlertsCsv(CSV).map(a => (a.pair === 'CADCHF' ? { ...a, override: 'taken' } : a)), TRADES, { now: utc(23, 0) });
  assert.equal(over.find(a => a.pair === 'CADCHF').status, 'taken', 'an override wins');
  const wrongSide = matchAlerts(parseAlertsCsv(CSV), [trade({ id: 9, symbol_norm: 'CADCHF', direction: 'short', open_time: utc(11, 16) })], { now: utc(23, 0) });
  assert.equal(wrongSide.find(a => a.pair === 'CADCHF').status, 'rejected', 'the other direction does not count');
});

test('taken: an alert names the pair as the scanner does, a trade by its normalised name (oil: XTIUSD alert, USOIL trade)', () => {
  // SmaEngulfScanner's oil rows log XTIUSD / XBRUSD; Ledger stores trades on them as USOIL / UKOIL (1.20.1)
  const oil = parseAlertsCsv([HEAD,
    'XTIUSD-M6-202611231200,2026-11-23 12:06:02,2026-11-23 16:06:02,2026-11-23 12:00:00,XTIUSD,XTIUSD,M6,SELL,engulfing,58.10,58.21,58.05,90,58.15,58.40,85.0,58.30,0,+1,IMM + TODAY',
    'XBRUSD-M6-202611231200,2026-11-23 12:06:02,2026-11-23 16:06:02,2026-11-23 12:00:00,XBRUSD,XBRUSD,M6,SELL,engulfing,62.10,62.21,62.05,90,62.15,62.40,85.0,62.30,0,+1,IMM + TODAY',
    'JP225-M20-202611240320,2026-11-24 03:40:03,2026-11-24 07:40:03,2026-11-24 03:20:00,JP225,JPN225,M20,BUY,engulfing,49100,49180,49050,90,49120,48900,15.0,49000,0,+1,IMM + TODAY',
  ].join('\r\n'));
  const at = (d, h, m, s = 0) => Date.UTC(2026, 10, d, h, m, s);
  const trades = [
    trade({ id: 259, symbol: 'XTIUSD', symbol_norm: 'USOIL', direction: 'short', open_time: at(23, 12, 7, 4), r_multiple: 1 }),
    trade({ id: 260, symbol: 'JPN225', symbol_norm: 'JP225', direction: 'long', open_time: at(24, 3, 41), r_multiple: -0.4 }),
  ];
  const st = Object.fromEntries(matchAlerts(oil, trades, { now: at(24, 23, 0) }).map(a => [a.pair, a.status]));
  assert.equal(st.XTIUSD, 'taken', 'the USOIL short a minute after the XTIUSD alert answers it');
  assert.equal(st.XBRUSD, 'rejected', 'a WTI trade does not answer a Brent alert');
  assert.equal(st.JP225, 'taken', 'JPN225 on the broker, JP225 in the scanner');
  const s = setupsOf(matchAlerts(oil, trades, { now: at(24, 23, 0) }));
  assert.equal(takenR(s.find(x => x.pair === 'XTIUSD')), 1, 'its actual R comes from the trade');
  const kOf = commissionRatios([{ symbol_norm: 'USOIL', risk_money: 90, risk_total: 100 }, { symbol_norm: 'EURUSD', risk_money: 99, risk_total: 100 }]);
  assert.ok(Math.abs(kOf('XTIUSD') - 0.9) < 1e-12, 'an oil alert uses the oil trades\' commission ratio');
  assert.ok(Math.abs(kOf('USOIL') - 0.9) < 1e-12);
});

test('setups: neighbouring timeframes of one move count once; a chain of alerts each within 30 min', () => {
  const s = setupsOf(matchAlerts(parseAlertsCsv(CSV), TRADES, { now: utc(23, 0) }));
  assert.deepEqual(s.map(x => [x.pair, x.alerts.length, x.status]), [['EURCHF', 1, 'taken'], ['GBPCAD', 2, 'taken'], ['CADCHF', 1, 'rejected'], ['NZDUSD', 3, 'rejected']]);
  const g = s[1];
  assert.deepEqual(g.tfs, ['M10', 'M12']);
  assert.equal(g.key, 'GBPCAD-M10-202610261100', 'keyed and judged by its first alert');
  assert.equal(g.ideas.length, 1, 'one trade answers both alerts');
  assert.equal(s[3].day, '2026-10-26');
});

test('what-if: the target before the stop, the stop first, still open, and R including commission', () => {
  assert.equal(whatIfStops({ status: 'stop', mfe: 2.4 }, 2), 2, 'reached 2 stop distances, then stopped');
  assert.equal(whatIfStops({ status: 'stop', mfe: 0.65 }, 2), -1);
  assert.equal(whatIfStops({ status: 'timeout', mfe: 1.2, last: 0.4 }, 2), 0.4);
  assert.equal(whatIfStops({ status: 'tracking', mfe: 1.2 }, 2), null, 'not known yet');
  assert.equal(whatIfStops({ status: 'invalid' }, 2), null);
  assert.equal(stopsToCommR(-1, 0.92), -1, 'a stop-out is −1R, commission included');
  assert.ok(Math.abs(stopsToCommR(2, 0.92) - (2 * 0.92 - 0.08)) < 1e-12);
  const kOf = commissionRatios([{ symbol_norm: 'EURCHF', risk_money: 45.41, risk_total: 49.33 }, { symbol_norm: 'GBPCAD', risk_money: 46.5, risk_total: 48.7 }]);
  assert.ok(Math.abs(kOf('EURCHF') - 45.41 / 49.33) < 1e-12);
  assert.ok(kOf('AUDJPY') > 0.9 && kOf('AUDJPY') < 1, 'other symbols take the median');
  assert.equal(typicalTarget([{ entry_price: 0.92451, sl_initial: 0.92408, tp_initial: 0.92568 }, { entry_price: 1.87035, sl_initial: 1.87168, tp_initial: 1.86756 }]), 2.4);
  assert.equal(typicalTarget([]), 2);
});

test('statistics: setups decided, take rate with its range, taken vs rejected by the same rule, missed kept apart', () => {
  const r = rng(3), tags = [{ id: 1, kind: 'reject', name: 'Missed (not at the screen)' }, { id: 2, kind: 'reject', name: "Didn't like the chart" }];
  const setups = Array.from({ length: 120 }, (_, i) => {
    const taken = i % 3 === 0;
    const mfe = taken ? (r() < 0.5 ? 3 : 0.3) : (r() < 0.3 ? 3 : 0.3);   // taken setups go further
    return { pair: 'EURUSD', status: i === 119 ? 'waiting' : taken ? 'taken' : 'rejected', reason_tag_id: taken ? null : (i % 3 === 1 ? 1 : 2),
      track: { status: 'stop', mfe }, ideas: taken ? [{ key: i, r: 1 }] : [], alerts: [{}, {}] };
  });
  const s = alertStats(setups, { T: 2, minN: 30, tags });
  assert.equal(s.setups, 120); assert.equal(s.alerts, 240); assert.equal(s.waiting, 1);
  assert.equal(s.taken, 40); assert.equal(s.rejected, 79); assert.equal(s.missed, 40); assert.equal(s.deliberate, 39);
  assert.ok(s.takeRange[0] < s.takeRate && s.takeRate < s.takeRange[1]);
  assert.equal(s.takenActual.mean, 1);
  assert.ok(s.takenWhatIf.mean > s.deliberateWhatIf.mean);
  assert.ok(s.diffRange[0] <= s.diff && s.diff <= s.diffRange[1]);
  assert.equal(s.verdict, 'saving', 'rejected setups by the same rule did clearly worse');
  assert.deepEqual(s.byReason.map(x => [x.name, x.count, x.missed]), [['Missed (not at the screen)', 40, true], ["Didn't like the chart", 39, false]]);
  const few = alertStats(setups.slice(0, 20), { T: 2, minN: 30, tags });
  assert.equal(few.verdict, 'insufficient');
  assert.ok(Math.abs(takenR({ ideas: [{ r: 1.2 }, { r: -1 }] }) - 0.2) < 1e-12, 'a setup traded twice adds both results');
  assert.equal(takenR({ ideas: [{ r: 1 }, { r: null }] }), null, 'not until every trade of it has closed');
});

test('multiple rejection reasons: unioned across a setup, counted under each reason, missed if any reason is missed', () => {
  const tags = [
    { id: 1, kind: 'reject', name: 'Missed (not at the screen)' },
    { id: 2, kind: 'reject', name: "Didn't like the chart" },
    { id: 3, kind: 'reject', name: 'Spread / news' },
  ];
  // Two neighbouring alerts in one setup carrying overlapping + distinct reasons
  const matched = matchAlerts(parseAlertsCsv(CSV), TRADES, { now: utc(23, 0) }).map(a => {
    if (a.alert_id === 'NZDUSD-M5-202610261435') return { ...a, reason_tag_ids: [2, 3], reason_tag_id: 2 };
    if (a.alert_id === 'NZDUSD-M10-202610261500') return { ...a, reason_tag_ids: [3], reason_tag_id: 3 };
    if (a.alert_id === 'CADCHF-M10-202610261100') return { ...a, reason_tag_ids: [1, 2], reason_tag_id: 1 };
    return a;
  });
  const setups = setupsOf(matched);
  const nzd = setups.find(x => x.pair === 'NZDUSD');
  const cad = setups.find(x => x.pair === 'CADCHF');
  assert.deepEqual(nzd.reason_tag_ids, [2, 3], 'deduplicated union across alerts in the setup');
  assert.equal(nzd.reason_tag_id, 2);
  assert.deepEqual(cad.reason_tag_ids, [1, 2]);
  const s = alertStats([
    { pair: 'NZDUSD', status: 'rejected', reason_tag_ids: [2, 3], track: { status: 'stop', mfe: 0.4 }, ideas: [], alerts: [{}] },
    { pair: 'CADCHF', status: 'rejected', reason_tag_ids: [1, 2], track: { status: 'stop', mfe: 2.5 }, ideas: [], alerts: [{}] },
    { pair: 'AUDUSD', status: 'rejected', reason_tag_ids: [], track: { status: 'stop', mfe: 0.2 }, ideas: [], alerts: [{}] },
  ], { T: 2, minN: 1, tags });
  assert.equal(s.rejected, 3);
  assert.equal(s.missed, 1, 'CADCHF has a Missed reason among its tags');
  assert.equal(s.deliberate, 2, 'NZDUSD and unreasoned AUDUSD are deliberate');
  assert.equal(s.unreasoned, 1, 'only AUDUSD has no reasons');
  const byName = Object.fromEntries(s.byReason.map(x => [x.name, x.count]));
  assert.deepEqual(byName, {
    "Didn't like the chart": 2,
    'Spread / news': 1,
    'Missed (not at the screen)': 1,
    'No reason given': 1,
  }, 'a setup with several reasons counts under each');
});
