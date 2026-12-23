import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { stopsToR } from '../shared/decisions.js';
import { quantile, monteCarlo, riskAdjusted } from '../shared/stats.js';
import { growthRates, projectGrowth } from '../shared/growth.js';
import { normalizeSymbol, classifyMarket } from '../shared/symbols.js';
import { parseCoilsCsv, currencyBiasesFor, tradeCoilMatch } from '../shared/coils.js';
import { flipProblem, flipOdds, bandRisk } from '../shared/flip.js';
import { setupsOf } from '../shared/alerts.js';
import { summarizeMetric, metricDomain, MC_METRICS } from '../shared/mc-metrics.js';
import { serverToUtc } from '../shared/time.js';
import { runTool } from '../shared/journal-tools.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { inspectDb, swapInJournal } from '../electron/backup.js';
import { AlertsWatcher } from '../electron/alerts-watch.js';
import { readImportFile } from '../electron/importer.js';

const retDDSpec = MC_METRICS.find(m => m.key === 'retDD');

const tmpDir = (prefix = 'ledger-bf-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('stopsToR includes commission offset -(1 - k)', () => {
  const t = { risk_money: 90, risk_total: 100 };
  assert.ok(Math.abs(stopsToR(t, 2) - 1.7) < 1e-9);
  assert.ok(Math.abs(stopsToR(t, -1) - -1.0) < 1e-9);
  assert.ok(Math.abs(stopsToR(t, 0) - -0.1) < 1e-9);
  assert.equal(stopsToR(t, null), null);
});

test('quantile preserves Infinity without 1e9 interpolation leaks; growthRates handles -Infinity * 0', () => {
  assert.equal(quantile([100, Infinity], 0.5), Infinity);
  assert.equal(quantile([Infinity, Infinity], 0.5), Infinity);
  assert.equal(quantile(Array(1950).fill(100).concat(Array(50).fill(Infinity)), 0.975), Infinity);

  const proj = projectGrowth([-1, -1, 1.5, 2, 2], { riskPct: 0.94, perWeek: 2, sims: 200, seed: 95 });
  assert.ok(proj.medianDoubleDays === Infinity || proj.medianDoubleDays < 1e6);

  const gr = growthRates([-100, 1, 2, 3, 4], { riskPct: 2, perWeek: 0.2, rateWeeks: 1, B: 500, seed: 1 });
  assert.ok(!Number.isNaN(gr.ranges.week[1]));
  assert.ok(!Number.isNaN(gr.ranges.month[1]));
  assert.ok(!Number.isNaN(gr.ranges.year[1]));
});

test('normalizeSymbol and classifyMarket handle leading separators and avoid crypto prefix false positives', () => {
  assert.equal(normalizeSymbol('#EURUSD.r'), 'EURUSD');
  assert.equal(normalizeSymbol('.EURUSD.m'), 'EURUSD');
  assert.equal(normalizeSymbol('#US30.r'), 'US30');
  assert.equal(classifyMarket('#EURUSD.r'), 'FX');
  assert.equal(normalizeSymbol('BTCUSDT'), 'BTCUSD');
  assert.equal(classifyMarket('BTCUSD'), 'Crypto');
  assert.equal(normalizeSymbol('SOLARIS'), 'SOLARIS');
  assert.notEqual(classifyMarket('SOLARIS'), 'Crypto');
  assert.notEqual(classifyMarket('SOLE'), 'Crypto');
  assert.notEqual(classifyMarket('ADAY'), 'Crypto');
});

test('coils enforce minCount, deduplicated pair counts, and exclude crypto pairs', () => {
  assert.deepEqual(currencyBiasesFor('BTCUSD', 'long'), []);
  assert.deepEqual(currencyBiasesFor('ETHUSD', 'short'), []);

  const rows = parseCoilsCsv([
    'coil_utc,ccy,side,count,pairs',
    '2026-12-23 09:00:00,USD,+,2,EURUSD|GBPUSD',
    '2026-12-23 09:10:00,USD,+,3,EURUSD|EURUSD|GBPUSD',
    '2026-12-23 09:20:00,USD,+,4,EURUSD|GBPUSD|AUDUSD|EURUSD',
  ].join('\n'), 'Demo');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 3);
  assert.deepEqual(rows[0].pairs, ['EURUSD', 'GBPUSD', 'AUDUSD']);

  const badLogged = [{ coil_utc: Date.UTC(2026, 11, 23, 9, 0), ccy: 'USD', side: '-', count: 2, pairs: ['EURUSD', 'GBPUSD'] }];
  assert.equal(tradeCoilMatch({ key: '1', symbol_norm: 'EURUSD', direction: 'long', open_time: Date.UTC(2026, 11, 23, 9, 5) }, badLogged, []), null);
});

test('flipProblem rejects dual-risk and negative from; flipOdds clamps equity at 0; bandRisk respects currency', () => {
  assert.ok(flipProblem({ bands: [{ from: 0, risk_money: 100, risk_pct: 2 }], start_balance: 1000, target: 2000 }));
  assert.ok(flipProblem({ bands: [{ from: -50, risk_money: 100 }], start_balance: 1000, target: 2000 }));
  assert.equal(bandRisk({ risk_money: 100 }, 'USD'), '$100');
  assert.equal(bandRisk({ risk_money: 100 }, 'EUR'), '€100');
  assert.equal(bandRisk({ risk_money: 100 }, 'GBP'), '£100');

  const o = flipOdds([-15, -1, 2, 2, 2, 2, 2], {
    balance: 1000,
    plan: { bands: [{ from: 0, risk_pct: 10 }], target: 10000 },
    perWeek: 3, horizonWeeks: 10, edges: 20, paths: 10,
  });
  assert.ok(o.atHorizon.p10 >= 0);
  assert.ok(o.fan.every(w => w.p10 >= 0));
});

test('setupsOf merges oil aliases by normalized symbol', () => {
  const t0 = Date.UTC(2026, 11, 1, 12, 0);
  const setups = setupsOf([
    { alert_id: '1', scanner: 'ses', pair: 'XTIUSD', side: 'BUY', dir: 1, alert_utc: t0, status: 'rejected', tf: 'M5' },
    { alert_id: '2', scanner: 'ses', pair: 'USOIL', side: 'BUY', dir: 1, alert_utc: t0 + 60000, status: 'rejected', tf: 'M15' },
  ]);
  assert.equal(setups.length, 1);
  assert.equal(setups[0].alerts.length, 2);
});

test('monteCarlo keeps paths for all cols; riskAdjusted preserves Infinity; metricDomain stays finite', () => {
  const mc = monteCarlo([1, 1, 1, 1, 1, 1], { sims: 5, trades: 10, riskPct: 1 });
  assert.ok(mc.cols.every(c => Array.isArray(c.path)));
  assert.ok(Number.isNaN(mc.values.sharpe[0]));
  assert.equal(mc.values.sortino[0], Infinity);

  const rs = [...Array(19).fill(1), -1];
  const ra = riskAdjusted(rs, { B: 500, seed: 81 });
  assert.equal(ra.ranges.sortino[1], Infinity);

  const dom = metricDomain(summarizeMetric([Infinity, Infinity], retDDSpec), retDDSpec);
  assert.ok(Number.isFinite(dom[0]) && Number.isFinite(dom[1]));
});

test('serverToUtc respects explicit ISO timezone suffixes', () => {
  const expected = Date.parse('2026-05-01T10:15:30.000Z');
  assert.equal(serverToUtc('2026-05-01T10:15:30.000Z', 'fixed:180'), expected);
  assert.equal(serverToUtc('2026-05-01T12:15:30+02:00', 'fixed:180'), expected);
});

test('upsertAlertTrack never wipes stored mfe when update sends null', () => {
  const dir = tmpDir();
  try {
    const store = new Store(dir);
    store.upsertAlerts([{ alert_id: 'a1', scanner: 'ses', server: 'Demo', symbol: 'EURUSD', pair: 'EURUSD', side: 'BUY', alert_utc: 1000, tf: 'M5', low: 1.0, high: 1.1 }]);
    store.upsertAlertTrack({ id: 'a1', entry: 1.05, stop: 1.0, entry_time: 1001, mfe: 1.8, mfe_time: 2000, last: 1.5, status: 'tracking', until: 3000 });
    store.upsertAlertTrack({ id: 'a1', entry: 1.05, stop: 1.0, entry_time: 1001, mfe: null, mfe_time: null, last: 1.2, status: 'tracking', until: 4000 });
    const row = store.get('SELECT mfe, mfe_time FROM alert_tracks WHERE alert_id=?', ['a1']);
    assert.equal(row.mfe, 1.8);
    assert.equal(row.mfe_time, 2000);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('onUpdate ignores closed-trade overwrites and only widens excursions', () => {
  const dir = tmpDir();
  let store;
  try {
    store = new Store(dir);
    const ingest = new Ingestor(store);
    const acct = { login: '10000001', server: 'Demo', company: 'Demo', currency: 'USD', balance: 10000 };
    ingest.handle({ type: 'open', account: acct, position: { id: 'p1', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: 1000, entry_price: 1.1, sl_initial: 1.09, sl: 1.09, risk_money: 1000, balance: 10000, digits: 5, point: 0.00001, mae_price: 1.098, mfe_price: 1.105 } });
    ingest.handle({ type: 'close', account: acct, position: { id: 'p1', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: 1000, close_time: 5000, entry_price: 1.1, exit_price: 1.11, sl_initial: 1.09, gross_profit: 1000, commission: -5, swap: 0, fee: 0, exit_reason: 'tp', digits: 5, point: 0.00001, mae_price: 1.095, mfe_price: 1.112, deals: [] } });
    ingest.handle({ type: 'update', account: acct, position: { id: 'p1', symbol: 'EURUSD', direction: 'long', sl: 1.099, tp: 1.12, mae_price: 1.099, mfe_price: 1.101 } });
    const t = store.listTrades()[0];
    assert.equal(t.mae_price, 1.095);
    assert.equal(t.mfe_price, 1.112);
    assert.notEqual(t.sl_current, 1.099);
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AlertsWatcher reads UTF-8 BOM scanner files properly', () => {
  const dir = tmpDir();
  const dataDir = path.join(dir, 'data');
  const scannerDir = path.join(dir, 'SmaEngulfScanner');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(scannerDir, { recursive: true });
  const csv = '\uFEFFcoil_utc,ccy,side,count,pairs\r\n2026-12-23 09:00:00,USD,-,4,EURUSD|GBPUSD|AUDUSD|NZDUSD\r\n';
  fs.writeFileSync(path.join(scannerDir, 'Demo_coils.csv'), csv, 'utf8');
  try {
    const store = new Store(dataDir);
    const w = new AlertsWatcher({ dir: scannerDir, store, watchList: { write() {} }, isOn: () => true });
    w.poll();
    assert.equal(store.listCoils().length, 1);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readImportFile parses European comma decimals in semicolon CSV', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'eu.csv');
  fs.writeFileSync(file, [
    'account;position_id;symbol;direction;volume;open_time;close_time;entry_price;exit_price;profit;commission',
    '10000001;1;EURUSD;long;1,0;2026-05-01 10:00:00;2026-05-01 11:00:00;1,0850;1,0900;12,50;-3,50',
  ].join('\n'), 'utf8');
  try {
    const { positions: rows } = await readImportFile(file, 'utc');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].entry_price, 1.085);
    assert.equal(rows[0].exit_price, 1.09);
    assert.equal(rows[0].gross_profit, 12.5);
    assert.equal(rows[0].commission, -3.5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inspectDb checks integrity and swapInJournal preserves WAL on swap failure', () => {
  const dir = tmpDir();
  try {
    const store = new Store(dir);
    store.close();
    const ok = inspectDb(path.join(dir, 'ledger.db'));
    assert.equal(ok.trades, 0);

    const bad = path.join(dir, 'bad.db');
    const db = new DatabaseSync(bad);
    db.exec('CREATE TABLE trades(open_time INTEGER); CREATE TABLE accounts(id INTEGER);');
    db.close();
    assert.equal(inspectDb(bad).trades, 0);

    const wal = path.join(dir, 'ledger.db-wal');
    fs.writeFileSync(wal, 'wal-data');
    // Force swapInJournal failure by passing a directory as dbFile source
    assert.throws(() => swapInJournal(dir, dir));
    assert.equal(fs.readFileSync(wal, 'utf8'), 'wal-data');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('get_trade_screenshot matches get_trade for archived accounts', () => {
  const journal = {
    settings: { archivedInStats: false, minSample: 30, N: 3, testSize: 0.25 },
    accounts: [{ id: 1, name: 'Old', archived_at: 123 }],
    tags: [],
    diary: [],
    alerts: [],
    trades: [{ id: 10, account_id: 1, symbol: 'EURUSD', symbol_norm: 'EURUSD', screenshots: [{ file: 'x.png', phase: 'entry' }], tag_ids: [], rule_break_ids: [], status: 'closed', open_time: 1000 }],
  };
  const out = runTool(journal, 'get_trade_screenshot', { trade_id: 10, index: 0 }, { shareScreenshots: true });
  assert.equal(out.trade_id, 10);
  assert.equal(out.screenshot.file, 'x.png');
});
