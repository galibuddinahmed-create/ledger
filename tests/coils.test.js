import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCoilsCsv,
  currencyBiasesFor,
  tradeCoilMatch,
  coilMatchesForIdeas,
  coilSummaryByDay,
  coilDeadlineUtc,
} from '../shared/coils.js';
import { scannerFileKind } from '../shared/alerts.js';
import { Store } from '../electron/db.js';

const utc = (d, h, m, s = 0) => Date.UTC(2026, 11, d, h, m, s);

test('scannerFileKind recognizes _coils.csv only for SmaEngulfScanner', () => {
  assert.deepEqual(scannerFileKind('FusionMarkets-Demo_coils.csv', 'ses'), {
    kind: 'coils',
    server: 'FusionMarkets-Demo',
  });
  assert.equal(scannerFileKind('FusionMarkets-Demo_coils.csv', 'other'), null);
});

test('parseCoilsCsv parses valid rows, handles BOM/delimiters, skips incomplete trailing lines', () => {
  const csv = [
    '\uFEFFcoil_utc,ccy,side,count,pairs',
    '2026-12-23 09:15:00,USD,-,4,EURUSD|GBPUSD|AUDUSD|NZDUSD',
    '2026-12-23 10:00:00,JPY,+,3,"USDJPY, EURJPY, GBPJPY"',
    '2026-12-23 11:00:00,EUR,+,3', // incomplete trailing line
    '2026-12-23 11:05:00,XYZ,+,3,XYZUSD|XYZGBP|XYZEUR', // unknown ccy
  ].join('\r\n');
  const rows = parseCoilsCsv(csv, 'FusionMarkets-Demo');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].coil_key, `FusionMarkets-Demo:${utc(23, 9, 15)}:USD:-`);
  assert.equal(rows[0].ccy, 'USD');
  assert.equal(rows[0].side, '-');
  assert.equal(rows[0].count, 4);
  assert.deepEqual(rows[0].pairs, ['EURUSD', 'GBPUSD', 'AUDUSD', 'NZDUSD']);
  assert.equal(rows[1].ccy, 'JPY');
  assert.equal(rows[1].side, '+');
  assert.deepEqual(rows[1].pairs, ['USDJPY', 'EURJPY', 'GBPJPY']);
  assert.deepEqual(parseCoilsCsv('bad,header\n1,2'), []);
});

test('currencyBiasesFor maps base/quote directions and ignores indices', () => {
  assert.deepEqual(currencyBiasesFor('EURUSD', 'long'), [
    { ccy: 'EUR', side: '+' },
    { ccy: 'USD', side: '-' },
  ]);
  assert.deepEqual(currencyBiasesFor('GBPJPY', 'short'), [
    { ccy: 'GBP', side: '-' },
    { ccy: 'JPY', side: '+' },
  ]);
  assert.deepEqual(currencyBiasesFor('XAUUSD', 'long'), [
    { ccy: 'XAU', side: '+' },
    { ccy: 'USD', side: '-' },
  ]);
  assert.deepEqual(currencyBiasesFor('US500', 'long'), []);
});

test('tradeCoilMatch matches logged COIL 3+ events strictly and falls back to inferred 3+ alert clusters', () => {
  const coils = parseCoilsCsv([
    'coil_utc,ccy,side,count,pairs',
    '2026-12-23 09:00:00,USD,-,4,EURUSD|GBPUSD|AUDUSD|NZDUSD',
  ].join('\n'), 'FusionMarkets-Demo');

  // Exact logged match: EURUSD long implies USD-, within +30m
  const hit = tradeCoilMatch({ key: '1', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(23, 9, 12) }, coils, []);
  assert.equal(hit?.kind, 'logged');
  assert.equal(hit?.label, 'USD- (4)');

  // Wrong direction (EURUSD short implies USD+, not USD-)
  assert.equal(tradeCoilMatch({ key: '2', symbol_norm: 'EURUSD', direction: 'short', open_time: utc(23, 9, 12) }, coils, []), null);
  // Outside window (+35m after)
  assert.equal(tradeCoilMatch({ key: '3', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(23, 9, 35) }, coils, []), null);
  // Pair not in coil list
  assert.equal(tradeCoilMatch({ key: '4', symbol_norm: 'USDCAD', direction: 'short', open_time: utc(23, 9, 12) }, coils, []), null);

  // Retroactive fallback from 3+ distinct SES alerts sharing USD- within 30m
  const alerts = [
    { scanner: 'ses', pair: 'EURUSD', side: 'BUY', alert_utc: utc(22, 14, 0) },
    { scanner: 'ses', pair: 'GBPUSD', side: 'BUY', alert_utc: utc(22, 14, 10) },
    { scanner: 'ses', pair: 'GBPUSD', side: 'BUY', alert_utc: utc(22, 14, 12) }, // duplicate pair: must count once
    { scanner: 'other', pair: 'AUDUSD', side: 'BUY', alert_utc: utc(22, 14, 14) }, // non-SES: ignored
  ];
  assert.equal(tradeCoilMatch({ key: '5', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(22, 14, 15) }, coils, alerts), null);

  alerts.push({ scanner: 'ses', pair: 'AUDUSD', side: 'BUY', alert_utc: utc(22, 14, 14) });
  const inf = tradeCoilMatch({ key: '5', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(22, 14, 15) }, coils, alerts);
  assert.equal(inf?.kind, 'inferred');
  assert.equal(inf?.label, 'USD- (3)');
  assert.equal(inf?.count, 3);
});

test('coilSummaryByDay labels days with >= 2 COIL trades and >= 50% share', () => {
  const coils = parseCoilsCsv([
    'coil_utc,ccy,side,count,pairs',
    '2026-12-23 09:00:00,USD,-,4,EURUSD|GBPUSD|AUDUSD|NZDUSD',
  ].join('\n'), 'Demo');
  const ideas = [
    // Day 23: 2/3 COIL (66.7%) -> COIL day
    { key: 'a', day: '2026-12-23', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(23, 9, 5) },
    { key: 'b', day: '2026-12-23', symbol_norm: 'GBPUSD', direction: 'long', open_time: utc(23, 9, 8) },
    { key: 'c', day: '2026-12-23', symbol_norm: 'EURCHF', direction: 'short', open_time: utc(23, 15, 0) },
    // Day 24: 1/1 COIL (100%, but only 1 trade) -> NOT a COIL day
    { key: 'd', day: '2026-12-24', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(23, 9, 10) },
  ];
  const matches = coilMatchesForIdeas(ideas, coils, []);
  const byDay = coilSummaryByDay(ideas, matches);
  assert.equal(byDay.get('2026-12-23').isCoilDay, true);
  assert.equal(byDay.get('2026-12-23').coilTrades, 2);
  assert.equal(byDay.get('2026-12-23').totalTrades, 3);
  assert.equal(byDay.get('2026-12-23').loggedCount, 2);
  assert.equal(byDay.get('2026-12-23').topBias, 'USD-');
  assert.equal(byDay.get('2026-12-24').isCoilDay, false);
});

test('Store upserts and lists coils idempotently', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-coils-'));
  try {
    const store = new Store(dir);
    const rows = parseCoilsCsv('coil_utc,ccy,side,count,pairs\n2026-12-23 09:00:00,USD,-,4,EURUSD|GBPUSD|AUDUSD|NZDUSD', 'Demo');
    assert.equal(store.upsertCoils(rows), 1);
    assert.equal(store.upsertCoils(rows), 0);
    const list = store.listCoils();
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].pairs, ['EURUSD', 'GBPUSD', 'AUDUSD', 'NZDUSD']);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('COIL logged window uses next candle close strictly after coil_utc (M5/M12, exact deadline & pre-coil excluded)', () => {
  // M5 alert opened at 09:00, closed at 09:05, coil event logged at 09:05:04 -> deadline 09:10:00
  const m5Open = utc(23, 9, 0);
  const coilM5 = utc(23, 9, 5, 4);
  assert.equal(coilDeadlineUtc(coilM5, 'M5', m5Open), utc(23, 9, 10));

  // M12 alert opened at 09:12, coil event logged at 09:24:05 -> deadline 09:36:00
  const m12Open = utc(23, 9, 12);
  const coilM12 = utc(23, 9, 24, 5);
  assert.equal(coilDeadlineUtc(coilM12, 'M12', m12Open), utc(23, 9, 36));

  const coils = parseCoilsCsv([
    'coil_utc,ccy,side,count,pairs',
    '2026-12-23 09:05:04,USD,-,3,EURUSD|GBPUSD|AUDUSD',
    '2026-12-23 09:24:05,EUR,+,3,EURUSD|EURJPY|EURGBP',
  ].join('\n'), 'Demo');

  const alerts = [
    { alert_id: 'a1', scanner: 'ses', pair: 'EURUSD', side: 'BUY', tf: 'M5', alert_utc: utc(23, 9, 5, 2), candle_open_utc: m5Open },
    { alert_id: 'a2', scanner: 'ses', pair: 'EURJPY', side: 'BUY', tf: 'M12', alert_utc: utc(23, 9, 24, 2), candle_open_utc: m12Open },
  ];

  // Entry before coil (-1s) -> excluded (no -2m allowance for logged coils)
  assert.equal(tradeCoilMatch({ key: 'pre', symbol_norm: 'EURUSD', direction: 'long', open_time: coilM5 - 1000 }, coils, alerts), null);
  // Entry right at coil -> included
  const atCoil = tradeCoilMatch({ key: 'at', symbol_norm: 'EURUSD', direction: 'long', open_time: coilM5 }, coils, alerts);
  assert.equal(atCoil?.kind, 'logged');
  assert.equal(atCoil?.deadline_utc, utc(23, 9, 10));
  assert.equal(atCoil?.deadline_source, 'alert');
  // Entry 1ms before deadline -> included
  assert.equal(tradeCoilMatch({ key: 'just-in', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(23, 9, 10) - 1 }, coils, alerts)?.kind, 'logged');
  // Entry exactly at deadline -> excluded
  assert.equal(tradeCoilMatch({ key: 'dl', symbol_norm: 'EURUSD', direction: 'long', open_time: utc(23, 9, 10) }, coils, alerts), null);

  // M12 checks
  assert.equal(tradeCoilMatch({ key: 'm12-in', symbol_norm: 'EURJPY', direction: 'long', open_time: utc(23, 9, 35, 59) }, coils, alerts)?.kind, 'logged');
  assert.equal(tradeCoilMatch({ key: 'm12-dl', symbol_norm: 'EURJPY', direction: 'long', open_time: utc(23, 9, 36) }, coils, alerts), null);
});
