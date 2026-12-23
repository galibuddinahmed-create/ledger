import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAlertsCsv } from '../shared/alerts.js';
import {
  tradeRegimeLabels,
  regimeDayInfo,
  pdhRoomBucket,
  decisionLatencyBucket,
  alertsBeforeBucket,
} from '../shared/regime.js';

const utc = (y, mo, d, h, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);

test('eventProximity boundary rules: 30m before, release 0m, 60m after, clear, unknown', () => {
  const nfp = utc(2026, 6, 5, 12, 30);
  const events = [{ event_key: '1', event_utc: nfp, ccy: 'USD', country: 'US', name: 'Nonfarm Payrolls', imp: 3, mode: 0 }];
  const coverage = [[utc(2026, 6, 1, 0), utc(2026, 6, 30, 0)]];
  const base = { key: 'x', symbol_norm: 'EURUSD', direction: 'long' };

  // Exactly 30m before -> pre-event
  assert.equal(tradeRegimeLabels({ ...base, open_time: nfp - 30 * 60000 }, { events, coverage }).eventProximity, 'pre-event');
  // 31m before -> clear
  assert.equal(tradeRegimeLabels({ ...base, open_time: nfp - 31 * 60000 }, { events, coverage }).eventProximity, 'clear');
  // Exactly at release -> post-event
  assert.equal(tradeRegimeLabels({ ...base, open_time: nfp }, { events, coverage }).eventProximity, 'post-event');
  // Exactly 60m after -> post-event
  assert.equal(tradeRegimeLabels({ ...base, open_time: nfp + 60 * 60000 }, { events, coverage }).eventProximity, 'post-event');
  // 61m after -> clear
  assert.equal(tradeRegimeLabels({ ...base, open_time: nfp + 61 * 60000 }, { events, coverage }).eventProximity, 'clear');
  // Unrelated currency (GBPJPY has no USD) -> clear
  assert.equal(tradeRegimeLabels({ ...base, symbol_norm: 'GBPJPY', open_time: nfp - 10 * 60000 }, { events, coverage }).eventProximity, 'clear');
  // Outside coverage -> unknown (never clear)
  const unk = tradeRegimeLabels({ ...base, open_time: utc(2025, 1, 10, 12, 0) }, { events, coverage });
  assert.equal(unk.eventProximity, 'unknown');
  assert.equal(unk.cbWeek, null);
});

test('cbWeek counts >= 3 central-bank rate decisions in a Mon-Sun London week', () => {
  // Week of Mon 2026-06-15 to Sun 2026-06-21
  const events = [
    { event_key: '1', event_utc: utc(2026, 6, 17, 18, 0), ccy: 'USD', name: 'Fed Interest Rate Decision', imp: 3, mode: 0 },
    { event_key: '2', event_utc: utc(2026, 6, 18, 11, 0), ccy: 'GBP', name: 'BoE Interest Rate Decision', imp: 3, mode: 0 },
    { event_key: '3', event_utc: utc(2026, 6, 19, 3, 0), ccy: 'JPY', name: 'BoJ Monetary Policy Statement', imp: 3, mode: 0 },
    // Following Monday (different week!)
    { event_key: '4', event_utc: utc(2026, 6, 22, 12, 0), ccy: 'EUR', name: 'ECB Interest Rate Decision', imp: 3, mode: 0 },
  ];
  const coverage = [[utc(2026, 6, 1, 0), utc(2026, 6, 30, 0)]];
  const inCb = tradeRegimeLabels({ key: '1', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(2026, 6, 16, 10, 0) }, { events, coverage });
  assert.equal(inCb.cbWeek, true);
  assert.equal(inCb.cbWeekCount, 3);
  const nextWk = tradeRegimeLabels({ key: '2', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(2026, 6, 22, 10, 0) }, { events, coverage });
  assert.equal(nextWk.cbWeek, false);
  assert.equal(nextWk.cbWeekCount, 1);
  assert.equal(regimeDayInfo('2026-06-18', events, coverage).cbWeek, true);
  assert.equal(regimeDayInfo('2026-06-22', events, coverage).cbWeek, false);
});

test('holiday prefers calendar all-day holiday events and falls back to hardcoded UK/US table', () => {
  const calHol = [{ event_key: 'h1', event_utc: utc(2026, 8, 12, 0, 0), ccy: 'GBP', country: 'GB', name: 'Special Bank Holiday', imp: 1, mode: 1 }];
  const coverage = [[utc(2026, 8, 1, 0), utc(2026, 8, 31, 0)]];
  const hit = tradeRegimeLabels({ key: '1', symbol_norm: 'GBPUSD', direction: 'long', open_time: utc(2026, 8, 12, 9, 0) }, { events: calHol, coverage });
  assert.equal(hit.holiday, true);
  assert.equal(hit.holidaySource, 'calendar');
  // Fallback when calendar has no all-day holidays
  const fb = tradeRegimeLabels({ key: '2', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(2026, 12, 25, 9, 0) }, { events: [], coverage: [] });
  assert.equal(fb.holiday, true);
  assert.equal(fb.holidaySource, 'fallback');
});

test('alertBurst detects >= 5 SES alerts in 60m after <= 1 in prior 2h quiet stretch', () => {
  const open = utc(2026, 6, 10, 10, 0);
  const mk = (minAgo, scanner = 'ses') => ({ scanner, alert_utc: open - minAgo * 60000, pair: 'EURUSD', side: 'BUY', tf: 'M5' });
  const burstAlerts = [mk(55), mk(45), mk(30), mk(15), mk(5), mk(120)]; // 5 in 60m, 1 in quiet 2h
  const res = tradeRegimeLabels({ key: '1', symbol_norm: 'EURUSD', direction: 'long', open_time: open }, { alerts: burstAlerts });
  assert.equal(res.alertBurst.active, true);
  assert.equal(res.alertBurst.recent, 5);
  assert.equal(res.alertBurst.quiet, 1);
  assert.equal(res.alertsTodayBefore, 6);

  // Add a second alert in quiet stretch -> no burst
  const busy = [...burstAlerts, mk(150)];
  assert.equal(tradeRegimeLabels({ key: '2', symbol_norm: 'EURUSD', direction: 'long', open_time: open }, { alerts: busy }).alertBurst.active, false);
});

test('context labels and pdh_room_r CSV column parsing (20-col legacy + 21-col)', () => {
  assert.equal(pdhRoomBucket(null), 'unknown');
  assert.equal(pdhRoomBucket(0.8), '<1');
  assert.equal(pdhRoomBucket(1.2), '1-1.5');
  assert.equal(pdhRoomBucket(1.8), '1.5-2');
  assert.equal(pdhRoomBucket(2.5), '2+');
  assert.equal(pdhRoomBucket(-0.4), '2+');
  assert.equal(decisionLatencyBucket(1.5), '<2');
  assert.equal(decisionLatencyBucket(3), '2-5');
  assert.equal(decisionLatencyBucket(10), '5-15');
  assert.equal(decisionLatencyBucket(20), '15+');
  assert.equal(alertsBeforeBucket(0), '0');
  assert.equal(alertsBeforeBucket(4), '1-4');
  assert.equal(alertsBeforeBucket(9), '5-9');
  assert.equal(alertsBeforeBucket(12), '10+');

  // 21-column header with pdh_room_r
  const csv21 = [
    'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode,pdh_room_r',
    'EURUSD-M5-202612230900,2026-12-23 09:05:00,2026-12-23 13:05:00,2026-12-23 09:00:00,EURUSD,EURUSD,M5,BUY,engulfing,1.1000,1.1010,1.0990,90,1.0995,1.0980,25.0,1.0990,3,2,LIVE,1.35',
  ].join('\n');
  const a21 = parseAlertsCsv(csv21, 'Demo')[0];
  assert.equal(a21.pdh_room_r, 1.35);

  const res = tradeRegimeLabels({ key: 't1', symbol_norm: 'EURUSD', direction: 'long', open_time: a21.alert_utc + 4 * 60000 }, { alerts: [a21] });
  assert.equal(res.pdhRoomBucket, '1-1.5');
  assert.equal(res.decisionLatencyBucket, '2-5');
  assert.equal(res.csmAligned, true);
  assert.equal(res.stochBucket, '20-40');
  assert.equal(res.closePctBucket, '90+');

  // Legacy 20-col header with a 21st cell appended (SES upgrade mid-file)
  const csv20plus = [
    'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode',
    'EURUSD-M5-202612230905,2026-12-23 09:10:00,2026-12-23 13:10:00,2026-12-23 09:05:00,EURUSD,EURUSD,M5,SELL,engulfing,1.1000,1.1010,1.0990,80,1.0995,1.0980,75.0,1.0990,-2,-1,LIVE,2.40',
  ].join('\n');
  assert.equal(parseAlertsCsv(csv20plus, 'Demo')[0].pdh_room_r, 2.4);
});
