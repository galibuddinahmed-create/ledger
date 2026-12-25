import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { readImportFile, positionsFromCsv } from '../electron/importer.js';
import { startCaptures } from '../electron/ses-capture.js';
import { CalendarWatcher } from '../electron/alerts-watch.js';
import { symbolCurrencies } from '../shared/regime.js';
import { ruinByRisk } from '../shared/ruin.js';

const tmpDir = (prefix = 'ledger-bf1251-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('importer parses English thousands commas without dividing by 1000 while keeping European semicolon decimals', async () => {
  const rows = [
    ['account', 'position_id', 'symbol', 'direction', 'open_time', 'close_time', 'entry_price', 'exit_price', 'profit', 'balance', 'risk_money'],
    ['10000001', '1', 'EURUSD', 'buy', '2026-01-02 10:00:00', '2026-01-02 11:00:00', '1.1000', '1.1100', '1,500', '10,000', '1,000'],
    ['10000001', '2', 'EURUSD', 'sell', '2026-01-02 12:00:00', '2026-01-02 13:00:00', '1.1100', '1.1200', '-1,250', '1,000,000', '0,50'],
  ];
  const parsed = positionsFromCsv(rows, 'utc');
  assert.equal(parsed[0].gross_profit, 1500);
  assert.equal(parsed[0].balance, 10000);
  assert.equal(parsed[0].risk_money, 1000);
  assert.equal(parsed[1].gross_profit, -1250);
  assert.equal(parsed[1].balance, 1000000);
  assert.equal(parsed[1].risk_money, 0.5);

  const dir = tmpDir();
  const file = path.join(dir, 'eu3.csv');
  fs.writeFileSync(file, [
    'account;position_id;symbol;direction;open_time;close_time;entry_price;exit_price;profit;balance',
    '10000001;1;USDJPY;long;2026-05-01 10:00:00;2026-05-01 11:00:00;150,250;151,500;12,50;10000,00',
  ].join('\n'), 'utf8');
  try {
    const { positions } = await readImportFile(file, 'utc');
    assert.equal(positions[0].entry_price, 150.25);
    assert.equal(positions[0].exit_price, 151.5);
    assert.equal(positions[0].gross_profit, 12.5);
    assert.equal(positions[0].balance, 10000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Ingestor.recommendation respects archivedInStats and onClose never shrinks MAE/MFE', () => {
  const dir = tmpDir();
  let store;
  try {
    store = new Store(dir);
    const ing = new Ingestor(store);
    const a1 = store.ensureAccount({ login: '10000001', server: 'Test', currency: 'USD', balance: 10000 });
    for (let i = 1; i <= 60; i++) {
      const r = i % 3 === 0 ? -1 : 2;
      store.insertTrade({
        account_id: a1.id, position_id: String(i), source: 'ea', status: 'closed', symbol: 'EURUSD', symbol_norm: 'EURUSD',
        direction: 'long', open_time: 1700000000000 + i * 60000, close_time: 1700000000000 + i * 60000 + 30000,
        r_multiple: r, risk_money: 100, risk_total: 100, net_pnl: r * 100,
      });
    }
    store.updateAccount({ id: a1.id, active: false });
    store.setSettings({ archivedInStats: false });
    ing.invalidate();
    const rec = ing.recommendation();
    assert.equal(rec.confirmed, false);
    assert.equal(rec.perTrade, 0.25);

    const acct = { login: '10000002', server: 'Test', currency: 'USD', balance: 10000 };
    ing.handle({ type: 'open', account: acct, position: { id: 'p1', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: 1700100000000, entry_price: 1.1, sl_initial: 1.09, sl: 1.09, risk_money: 1000, balance: 10000, digits: 5, point: 0.00001, mae_price: 1.094, mfe_price: 1.115 } });
    ing.handle({ type: 'close', account: acct, position: { id: 'p1', symbol: 'EURUSD', direction: 'long', volume: 1, open_time: 1700100000000, close_time: 1700100600000, entry_price: 1.1, exit_price: 1.108, sl_initial: 1.09, gross_profit: 800, commission: 0, swap: 0, fee: 0, exit_reason: 'client', digits: 5, point: 0.00001, mae_price: 1.098, mfe_price: 1.109, deals: [] } });
    const t = store.listTrades().find(x => x.position_id === 'p1');
    assert.equal(t.mae_price, 1.094);
    assert.equal(t.mfe_price, 1.115);
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ses-capture respects scannerOff, backs off background retries, and detaches removed alert shots', async () => {
  const dir = tmpDir();
  const dataDir = path.join(dir, 'data');
  const capDir = path.join(dir, 'caps');
  fs.mkdirSync(capDir, { recursive: true });
  let store, cap;
  try {
    store = new Store(dataDir);
    const t0 = Date.UTC(2026, 0, 1, 12);
    store.setSettings({ scannerOff: { ses: [[t0 - 60000, t0 + 60000]] } });
    store.upsertAlerts([
      { alert_id: 'off-alert', scanner: 'ses', server: 'Test', alert_utc: t0, candle_open_utc: t0 - 300000, pair: 'EURUSD', symbol: 'EURUSD', tf: 'M5', side: 'BUY' },
      { alert_id: 'on-alert', scanner: 'ses', server: 'Test', alert_utc: t0 + 120000, candle_open_utc: t0 + 60000, pair: 'GBPUSD', symbol: 'GBPUSD', tf: 'M5', side: 'BUY' },
    ]);
    let cleanupCalls = 0;
    cap = startCaptures({
      store, dir: capDir, isImage: () => true, settleMs: 0, alertGraceMs: 0,
      removeOriginal: async () => { cleanupCalls++; return 'retry'; },
    });
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const fOff = path.join(capDir, 'EURUSDM5.png');
    fs.writeFileSync(fOff, png);
    fs.utimesSync(fOff, (t0 + 10000) / 1000, (t0 + 10000) / 1000);
    const fOn = path.join(capDir, 'GBPUSDM5.png');
    fs.writeFileSync(fOn, png);
    fs.utimesSync(fOn, (t0 + 130000) / 1000, (t0 + 130000) / 1000);
    cap.scan();
    assert.equal(store.all('SELECT * FROM ses_captures WHERE alert_id=?', ['off-alert']).length, 0);
    assert.equal(store.all('SELECT * FROM ses_captures WHERE alert_id=?', ['on-alert']).length, 1);

    await cap.decision({ alertIds: ['on-alert'] });
    assert.equal(cleanupCalls, 1);
    await cap.retryCleanup({ respectBackoff: true });
    assert.equal(cleanupCalls, 1, 'background retry backs off after failure');

    const shot = store.get('SELECT id FROM alert_screenshots WHERE alert_id=?', ['on-alert']);
    store.removeAlertScreenshot(shot.id);
    await cap.retryCleanup();
    assert.equal(store.get('SELECT cleanup FROM ses_captures WHERE alert_id=?', ['on-alert']).cleanup, 'detached');
  } finally {
    cap?.stop();
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadTrades includes created_at on trade screenshots for chronological sorting', () => {
  const dir = tmpDir();
  let store;
  try {
    store = new Store(dir);
    const a = store.ensureAccount({ login: '10000001', server: 'Test', currency: 'USD', balance: 10000 });
    const tid = store.insertTrade({ account_id: a.id, position_id: '1', source: 'ea', status: 'open', symbol: 'EURUSD', symbol_norm: 'EURUSD', direction: 'long', open_time: 1000 });
    store.addScreenshot(tid, '2026-01-01_test.png', 'entry');
    const t = store.listTrades().find(x => x.id === tid);
    assert.equal(typeof t.screenshots[0].created_at, 'number');
    assert.ok(t.screenshots[0].created_at > 0);
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CalendarWatcher notifies onChange when coverage range expands with zero new events', () => {
  const dir = tmpDir();
  const dataDir = path.join(dir, 'data');
  const calDir = path.join(dir, 'SesCompanion');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(calDir, { recursive: true });
  let store, w;
  try {
    store = new Store(dataDir);
    let changes = 0;
    w = new CalendarWatcher({ dir: calDir, store, onChange: () => { changes++; } });
    const file = path.join(calDir, 'calendar-ledger.json');
    fs.writeFileSync(file, JSON.stringify({ v: 1, server: 'Test', from: 1700000000, to: 1700086400, events: [] }));
    w.poll();
    assert.equal(changes, 1);
    fs.writeFileSync(file, JSON.stringify({ v: 1, server: 'Test', from: 1700000000, to: 1700259200, events: [] }));
    const later = new Date(Date.now() + 2000);
    fs.utimesSync(file, later, later);
    w.poll();
    assert.equal(changes, 2);
  } finally {
    w?.stop();
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regime maps UKOIL to USD, ruinByRisk clamps ruinPct >= 100, and LedgerBridge supports all higher timeframes', () => {
  assert.deepEqual(symbolCurrencies('UKOIL'), ['USD']);
  const rr = ruinByRisk([-1, -1, 2, 2, 2, 2], { risks: [1, 2], ruinPct: 100, horizon: 50, edges: 10, paths: 5 });
  assert.ok(rr.every(x => Number.isFinite(x.within) && Number.isFinite(x.ever)));

  const mq5 = fs.readFileSync(new URL('../ea/LedgerBridge.mq5', import.meta.url), 'utf8');
  for (const tf of ['H3', 'H6', 'H8', 'H12', 'W1', 'MN1']) {
    assert.ok(mq5.includes(`tf == "${tf}"`), `ParseTf should support ${tf}`);
  }
  assert.ok(!mq5.includes('g_pos[k].riskMoney = RiskMoney(g_pos[k].symbol, g_pos[k].dir, vol, entry, g_pos[k].slInit)'),
    'Reconcile must not overwrite first-fill riskMoney on netting scale-in');
});
