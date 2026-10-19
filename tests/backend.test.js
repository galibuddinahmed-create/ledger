import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor, derive } from '../electron/ingest.js';
import { htmlToRows, parseMt5Report, positionsFromReport, importPositions } from '../electron/importer.js';
import { normalizeSymbol, classifyMarket, exposureLegs, timeframeFromComment } from '../shared/symbols.js';
import { serverToUtc } from '../shared/time.js';
import { summarize, kelly, sizing, bootMeanCI, recentVsExpected } from '../shared/stats.js';
import { buildDecisions } from '../shared/decisions.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-test-'));
const acct = (login, server = 'Demo-Server') => ({ login: String(login), server, company: 'Test Broker', currency: 'USD', balance: 10000, equity: 10000 });
const T0 = Date.UTC(2026, 8, 1, 9, 0, 0);

function openEv(login, id, { symbol = 'EURUSD', dir = 'long', t = T0, entry = 1.1, sl = 1.099, tp = 1.102, req = 1.09998 } = {}) {
  return { type: 'open', account: acct(login), position: { id: String(id), symbol, direction: dir, volume: 1, open_time: t, entry_price: entry,
    requested_price: req, sl_initial: sl, tp_initial: tp, sl, tp, risk_money: 100, balance: 10000, digits: 5, point: 0.00001,
    tick_size: 0.00001, tick_value: 1, spread_points: 6, timeframe: 'M5', chart_timeframes: ['M5', 'H1'] } };
}
function closeEv(login, id, { t = T0 + 3600000, exit = 1.102, gross = 200, reason = 'tp', mae = 1.0995, mfe = 1.1025, symbol = 'EURUSD', dir = 'long', held = false } = {}) {
  return { type: 'close', account: acct(login), position: { id: String(id), symbol, direction: dir, close_time: t, exit_price: exit, gross_profit: gross,
    commission: -7, swap: 0, fee: 0, exit_reason: reason, mae_price: mae, mfe_price: mfe, held_tracking: held,
    deals: [{ ticket: id + '1', time: T0, entry: 'in', volume: 1, price: 1.1, profit: 0, commission: -3.5 }, { ticket: id + '2', time: t, entry: 'out', volume: 1, price: exit, profit: gross, commission: -3.5, reason }] } };
}

test('symbol normalisation and classification', () => {
  assert.equal(normalizeSymbol('EURUSD.r'), 'EURUSD');
  assert.equal(normalizeSymbol('EURUSDm'), 'EURUSD');
  assert.equal(normalizeSymbol('eurusd-ecn'), 'EURUSD');
  assert.equal(normalizeSymbol('DJ30'), 'US30');
  assert.equal(normalizeSymbol('USTEC'), 'NAS100');
  assert.equal(normalizeSymbol('XAUUSD+'), 'XAUUSD');
  assert.equal(classifyMarket('XAUUSD'), 'Metals');
  assert.equal(classifyMarket('GER40'), 'Indices');
  assert.equal(classifyMarket('GBPJPY'), 'FX');
  assert.deepEqual(exposureLegs('EURUSD', 'long'), [['EUR', 1], ['USD', -1]]);
});

test('server time conversion (New York close)', () => {
  // winter: server GMT+2
  assert.equal(serverToUtc('2026.01.15 10:00:00'), Date.UTC(2026, 0, 15, 8, 0, 0));
  // summer: server GMT+3
  assert.equal(serverToUtc('2026.07.15 10:00:00'), Date.UTC(2026, 6, 15, 7, 0, 0));
  assert.equal(serverToUtc('2026.07.15 10:00:00', 'utc'), Date.UTC(2026, 6, 15, 10, 0, 0));
});

test('EA events: open, group across accounts, close, R and costs', () => {
  const store = new Store(tmp());
  const opened = [], closed = [];
  const ing = new Ingestor(store, { onTradeOpened: id => opened.push(id), onTradeClosed: id => closed.push(id) });
  ing.handle(openEv(111, 5001));
  ing.handle(openEv(222, 7001, { t: T0 + 2 * 60000 }));                 // same idea, other account, 2 min later
  ing.handle(openEv(333, 9001, { t: T0 + 30 * 60000 }));                // outside the 5-minute window
  ing.handle(openEv(111, 5002, { t: T0 + 60000, symbol: 'EURUSD.r' })); // same account, first fill still open: scaling in
  const byPos = id => store.listTrades().find(t => t.position_id === id);
  const a = byPos('5001'), b = byPos('7001'), c = byPos('9001'), d = byPos('5002');
  assert.equal(opened.length, 4);
  assert.equal(a.decision_id, b.decision_id, 'fills on two accounts within the window share a decision');
  assert.notEqual(a.decision_id, c.decision_id);
  assert.equal(a.decision_id, d.decision_id, 'a second fill on the same account while the first is open is the same idea');
  assert.equal(a.planned_risk_pct, 0.25, 'planned risk = test size while edge unconfirmed');
  assert.ok(Math.abs(a.slippage_pips - 0.2) < 1e-9, 'filled 0.2 pips worse than requested');

  // context entered once applies to both fills
  ing.saveEntryContext({ tradeIds: [a.id, b.id], setupTagId: 1, tagIds: [1, 2], timeframe: 'M5', notes: 'thesis', screenshots: ['x.png'] });
  // a late fill joining the decision inherits it
  ing.handle(openEv(444, 1234, { t: T0 + 3 * 60000 }));
  const late = store.listTrades().find(t => t.position_id === '1234');
  assert.equal(late.decision_id, a.decision_id);
  assert.equal(late.context, 'complete');
  assert.deepEqual(late.tag_ids, [1, 2]);
  assert.equal(late.screenshots.length, 1);

  ing.handle(closeEv(111, 5001));
  const t = store.trade(a.id);
  assert.equal(t.status, 'closed');
  assert.equal(t.exit_type, 'target');
  assert.equal(t.net_pnl, 193);
  assert.equal(t.risk_total, 107, '1R = the loss at the stop (100) + the round-trip commission (7)');
  assert.ok(Math.abs(t.risk_pct - 1.07) < 1e-9);
  assert.ok(Math.abs(t.r_multiple - 193 / 107) < 1e-9);
  assert.ok(Math.abs(t.mfe_r - 2.5) < 1e-6, 'excursions are in stop distances');
  assert.ok(Math.abs(t.mae_r + 0.5) < 1e-6);
  assert.equal(t.held_r, t.r_multiple, 'target exit is held to plan');
  assert.equal(closed.length, 1);

  // re-sent events never duplicate
  ing.handle(openEv(111, 5001));
  ing.handle(closeEv(111, 5001));
  assert.equal(store.listTrades().length, 5);
  assert.equal(store.all('SELECT COUNT(*) c FROM deals WHERE trade_id=?', [a.id])[0].c, 2);
});

test('manual exit and held-to-plan result', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  ing.handle(openEv(111, 1));
  ing.handle(closeEv(111, 1, { exit: 1.1005, gross: 50, reason: 'client', held: true }));
  let t = store.listTrades()[0];
  assert.equal(t.exit_type, 'manual');
  assert.equal(t.held_status, 'tracking');
  assert.equal(t.held_r, null);
  ing.handle({ type: 'held', account: acct(111), position: { id: '1', status: 'tp', price: 1.102, time: T0 + 7200000 } });
  t = store.listTrades()[0];
  assert.ok(Math.abs(t.held_r - (200 - 7) / 107) < 1e-9, 'held to target = 2 stop distances less costs, in R');
});

test('setup timeframe from the order comment (QuickLot writes e.g. "m20")', () => {
  assert.equal(timeframeFromComment('m20'), 'M20');
  assert.equal(timeframeFromComment('h4'), 'H4');
  assert.equal(timeframeFromComment('H12'), 'H12');
  assert.equal(timeframeFromComment('mn1'), 'MN1');
  assert.equal(timeframeFromComment('d'), 'D1');
  assert.equal(timeframeFromComment('QL h4 #2'), 'H4');
  assert.equal(timeframeFromComment('tf:h1|0.5%'), 'H1');
  assert.equal(timeframeFromComment('h4_breakout'), 'H4');
  assert.equal(timeframeFromComment('h4 entry d1 bias'), 'H4', 'the first timeframe wins');
  for (const none of [null, '', 'QuickLot', 'breakout', 'h5', 'h44', 'EURM5', '[sl 1.08500]']) assert.equal(timeframeFromComment(none), null, String(none));

  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const withComment = (id, comment) => { const e = openEv(111, id, { t: T0 + id * 3600000 }); e.position.comment = comment; return e; };
  ing.handle(withComment(1, 'm20'));      // EA guessed M5 from the open charts; the comment wins
  ing.handle(withComment(2, 'QuickLot')); // no timeframe in the comment: keep the EA's guess
  ing.handle(withComment(3, ''));
  const tf = id => store.listTrades().find(t => t.position_id === String(id)).timeframe;
  assert.equal(tf(1), 'M20');
  assert.equal(tf(2), 'M5');
  assert.equal(tf(3), 'M5');
  assert.equal(store.listTrades().find(t => t.position_id === '1').comment, 'm20');
});

test('stop added after entry becomes the initial stop', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const ev = openEv(111, 77, { sl: 0, tp: 0 });
  ev.position.sl_initial = null; ev.position.risk_money = null; ev.position.sl = 0; ev.position.tp = 0;
  ing.handle(ev);
  assert.equal(store.listTrades()[0].sl_initial, null);
  ing.handle({ type: 'update', account: acct(111), position: { id: '77', time: T0 + 5000, sl: 1.0995, tp: 1.101, sl_initial: 1.0995, tp_initial: 1.101, risk_money: 50 } });
  const t = store.listTrades()[0];
  assert.equal(t.sl_initial, 1.0995);
  assert.equal(t.risk_money, 50);
  assert.equal(store.all('SELECT COUNT(*) c FROM sltp_changes')[0].c, 1);
});

const REPORT = `<html><body><table>
<tr><td colspan="2">Trade History Report</td></tr>
<tr><td>Name:</td><td>Trader</td></tr>
<tr><td>Account:</td><td>5550001 (USD, FusionMarkets-Live, real, Hedge)</td></tr>
<tr><td>Company:</td><td>Fusion Markets Pty Ltd</td></tr>
<tr><th colspan="13">Positions</th></tr>
<tr><td>Time</td><td>Position</td><td>Symbol</td><td>Type</td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Time</td><td>Price</td><td>Commission</td><td>Swap</td><td colspan="2">Profit</td></tr>
<tr><td>2026.03.02 10:00:00</td><td>900001</td><td>EURUSD</td><td>buy</td><td>1</td><td>1.10000</td><td>1.09900</td><td>1.10200</td><td>2026.03.02 11:00:00</td><td>1.10200</td><td>-7.00</td><td>0.00</td><td colspan="2">200.00</td></tr>
<tr><td>2026.03.02 12:00:00</td><td>900002</td><td>GBPUSD</td><td>sell</td><td>1</td><td>1.30000</td><td>1.30100</td><td>1.29800</td><td>2026.03.02 12:30:00</td><td>1.30100</td><td>-7.00</td><td>0.00</td><td colspan="2">-100.00</td></tr>
<tr><td>2026.03.03 09:00:00</td><td>900003</td><td>EURUSD</td><td>buy</td><td>1</td><td>1.10000</td><td>1.10000</td><td>0.00000</td><td>2026.03.03 10:00:00</td><td>1.10050</td><td>-7.00</td><td>0.00</td><td colspan="2">50.00</td></tr>
<tr><th colspan="13">Orders</th></tr>
<tr><td>Open Time</td><td>Order</td><td>Symbol</td><td>Type</td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Time</td><td>State</td><td colspan="3">Comment</td></tr>
<tr><td>2026.03.02 10:00:00</td><td>900001</td><td>EURUSD</td><td>buy</td><td>1 / 1</td><td>1.10000</td><td>1.09900</td><td>1.10200</td><td>2026.03.02 10:00:00</td><td>filled</td><td colspan="3"></td></tr>
<tr><td>2026.03.02 12:00:00</td><td>900002</td><td>GBPUSD</td><td>sell</td><td>1 / 1</td><td>1.30000</td><td>1.30100</td><td>1.29800</td><td>2026.03.02 12:00:00</td><td>filled</td><td colspan="3">h4</td></tr>
<tr><td>2026.03.03 09:00:00</td><td>900003</td><td>EURUSD</td><td>buy limit</td><td>1 / 1</td><td>1.09990</td><td>1.09900</td><td></td><td>2026.03.03 09:00:00</td><td>filled</td><td colspan="3"></td></tr>
<tr><th colspan="13">Deals</th></tr>
<tr><td>Time</td><td>Deal</td><td>Symbol</td><td>Type</td><td>Direction</td><td>Volume</td><td>Price</td><td>Order</td><td>Commission</td><td>Fee</td><td>Swap</td><td>Profit</td><td>Balance</td><td>Comment</td></tr>
<tr><td>2026.03.01 00:00:00</td><td>1</td><td></td><td>balance</td><td></td><td></td><td></td><td></td><td>0</td><td>0</td><td>0</td><td>10 000.00</td><td>10 000.00</td><td></td></tr>
<tr><td>2026.03.02 12:30:00</td><td>5</td><td>GBPUSD</td><td>buy</td><td>out</td><td>1</td><td>1.30100</td><td>8</td><td>-3.5</td><td>0</td><td>0</td><td>-100</td><td>10 086.00</td><td>[sl 1.30100]</td></tr>
</table></body></html>`;

test('MT5 HTML report import with duplicate protection', () => {
  const parsed = parseMt5Report(htmlToRows(REPORT));
  assert.equal(parsed.info.login, '5550001');
  assert.equal(parsed.info.server, 'FusionMarkets-Live');
  const pos = positionsFromReport(parsed);
  assert.equal(pos.length, 3);
  assert.equal(pos[0].exit_reason, 'tp');
  assert.equal(pos[1].exit_reason, 'sl');
  assert.ok(Math.abs(pos[0].risk_money - 100) < 1e-6);
  assert.equal(pos[0].balance, 10000);
  assert.equal(pos[2].sl_initial, 1.099, 'initial stop comes from the opening order when the final stop was moved to breakeven');
  assert.equal(pos[2].requested_price, 1.0999);

  const store = new Store(tmp());
  const ing = new Ingestor(store);
  // the EA captured the opening of position 900001 on the same account but missed its close (bridge not running);
  // it had tracked prices up to 1.1005 before it stopped
  const seen = openEv(5550001, 900001);
  Object.assign(seen.position, { mae_price: 1.0998, mfe_price: 1.1005 });
  ing.handle({ ...seen, account: { ...acct(5550001, 'FusionMarkets-Live') } });
  const r1 = importPositions(store, ing, { info: parsed.info, positions: pos, hash: 'abc', fileName: 'r.html', kind: 'mt5' });
  assert.deepEqual([r1.added, r1.skipped, r1.closed], [2, 0, 1]);
  const ea = store.listTrades().find(t => t.position_id === '900001');
  assert.equal(ea.status, 'closed', 'the report closes the trade the journal still had open');
  assert.equal(ea.source, 'ea', 'it stays the EA trade, not a duplicate');
  assert.equal(ea.exit_type, 'target');
  assert.equal(ea.close_time, serverToUtc('2026.03.02 11:00:00'));
  assert.ok(Math.abs(ea.r_multiple - 193 / 107) < 1e-9, 'R from the EA risk (100 + 7 commission) and the report P/L (200 - 7)');
  assert.equal(ea.timeframe, 'M5', 'what the EA recorded at entry is kept');
  assert.ok(Math.abs(ea.mfe_r - 2) < 1e-9, 'the exit price counts as reached');
  assert.equal(store.listTrades().filter(t => t.position_id === '900001').length, 1);
  const r2 = importPositions(store, ing, { info: parsed.info, positions: pos, hash: 'abc', fileName: 'r.html', kind: 'mt5' });
  assert.deepEqual([r2.added, r2.skipped, r2.closed, r2.reimport], [0, 3, 0, true]);
  const imported = store.listTrades().filter(t => t.source === 'import');
  assert.ok(imported.every(t => t.context === 'none'));
  const gbp = imported.find(t => t.symbol === 'GBPUSD');
  assert.ok(Math.abs(gbp.r_multiple - (-1)) < 1e-9, 'a full stop-out is -1R once commission is part of the risk');
  assert.equal(gbp.timeframe, 'H4', 'setup timeframe from the opening order comment');
  assert.equal(imported.find(t => t.position_id === '900003').timeframe, null, 'no comment: no timeframe');
});

test('stats: summary, kelly, sizing, decisions', () => {
  const rs = [];
  const r = (i => () => ((i = (i * 9301 + 49297) % 233280) / 233280))(5);
  for (let i = 0; i < 400; i++) rs.push(r() < 0.5 ? 1.8 : -1);
  const s = summarize(rs);
  assert.equal(s.n, 400);
  assert.ok(s.expLo < s.exp && s.exp < s.expHi);
  assert.equal(s.verdict, 'confirmed');
  const k = kelly(rs);
  assert.ok(k > 10 && k < 40, 'kelly for a 50% / 1.8:1 edge is ~22%: got ' + k);
  const sz = sizing(rs, { N: 5 });
  assert.ok(sz.confirmed && sz.perTrade > 0 && sz.perTrade < k / 10);
  const [lo, hi] = bootMeanCI([1, -1, 1, -1], { B: 500 });
  assert.ok(lo <= 0 && hi >= 0);
  const decs = buildDecisions([{ id: 1, decision_id: 9, r_multiple: 1, open_time: 1 }, { id: 2, decision_id: 9, r_multiple: 1.2, open_time: 2 }, { id: 3, decision_id: 10, r_multiple: -1, open_time: 3 }]);
  assert.equal(decs.length, 2);
  assert.ok(Math.abs(decs[0].r - 1.1) < 1e-12);
  const norm = recentVsExpected(rs, 30);
  assert.equal(norm.actual.length, 31);
});

test('derive handles missing stop gracefully', () => {
  const d = derive({ status: 'closed', direction: 'long', entry_price: 1.1, sl_initial: null, gross_pnl: 10, commission: -1 });
  assert.equal(d.r_multiple, null);
  assert.equal(d.net_pnl, 9);
});

test('risk-adjusted: Sharpe, Sortino, Calmar, SQN with ranges', async () => {
  const { riskAdjusted, rng, mean, sd } = await import('../shared/stats.js');
  const r = rng(4), rs = [];
  for (let i = 0; i < 300; i++) rs.push(r() < 0.5 ? 1.8 : -1);
  const t0 = Date.UTC(2026, 0, 1), t1 = Date.UTC(2026, 8, 1);
  const x = riskAdjusted(rs, { firstTime: t0, lastTime: t1 });
  assert.ok(Math.abs(x.sharpe - mean(rs) / sd(rs)) < 1e-12);
  assert.ok(x.sortino > x.sharpe, 'losses capped at -1R: downside deviation below total sd');
  assert.ok(x.ranges.sharpe[0] < x.sharpe && x.sharpe < x.ranges.sharpe[1]);
  assert.ok(Math.abs(x.sqn - x.sharpe * 10) < 1e-12, 'SQN uses at most 100 trades');
  assert.ok(x.calmar > 0 && Number.isFinite(x.ranges.calmar[0]));
  const { dailySeries } = await import('../shared/stats.js');
  // annualised from daily R: two trades on Monday, none Tuesday, one Wednesday, one Saturday
  const mon = new Date(2026, 0, 5, 10).getTime(), day = 86400000;
  assert.deepEqual(dailySeries([1, -1, 2, 0.5], [mon, mon + 3600000, mon + 2 * day, mon + 5 * day]), [0, 0, 2, 0, 0, 0.5]);
  const times = rs.map((_, i) => t0 + Math.floor(i / 2) * day);
  const y = riskAdjusted(rs, { firstTime: t0, lastTime: times.at(-1), times });
  const d = dailySeries(rs, times), dm = mean(d), dsd = sd(d);
  assert.ok(Math.abs(y.sharpeAnnual - dm / dsd * Math.sqrt(252)) < 1e-9, 'daily Sharpe × √252');
  assert.ok(y.ranges.sortinoAnnual[0] < y.sortinoAnnual && y.sortinoAnnual < y.ranges.sortinoAnnual[1]);
  assert.ok(Number.isNaN(x.sharpeAnnual), 'no annualised figure without trade times');
  const short = riskAdjusted(rs.slice(0, 40), { firstTime: t0, lastTime: t0 + 20 * 86400000, times: times.slice(0, 40) });
  assert.ok(Number.isNaN(short.calmar), 'no Calmar from under three months');
  assert.ok(Number.isNaN(short.sharpeAnnual) && Number.isNaN(short.sortinoAnnual), 'no annualising from under 30 days');
  const mt = rs.slice(0, 40).map((_, i) => t0 + Math.floor(i * 45 / 40) * day);
  const month = riskAdjusted(rs.slice(0, 40), { firstTime: t0, lastTime: t0 + 45 * 86400000, times: mt });
  assert.ok(Number.isFinite(month.sortinoAnnual) && Number.isNaN(month.calmar), '45 days: Sharpe/Sortino annualised, Calmar not yet');
  assert.ok(Number.isNaN(riskAdjusted([1]).sharpe));
});
