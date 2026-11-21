// A made-up journal for the screen test (tools/ui-test.mjs): enough of everything that every page has something to
// draw. Three accounts with placeholder logins (one archived), ideas copied between two of them, FX, metals and an
// index, several timeframes, entry and exit context, open trades waiting for their entry prompt, scanner alerts
// (taken, rejected with a reason, and not yet answered), diary entries and a planned risk.
// Usage on its own: node tools/ui-fixture.mjs <data folder>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';

const ACCTS = {
  prop: { login: '10000001', server: 'Prop-Server', company: 'Prop Firm Ltd', currency: 'USD', balance: 100000 },
  retail: { login: '10000002', server: 'Retail-Live', company: 'Retail Broker Pty', currency: 'USD', balance: 10000 },
  old: { login: '10000003', server: 'Old-Demo', company: 'Old Broker Inc', currency: 'EUR', balance: 5000 },
};
// symbol, price, digits, pip-ish unit, $ per unit per lot
const SYMS = [['EURUSD', 1.10, 5, 0.0001, 10], ['GBPJPY', 192.4, 3, 0.01, 6.5], ['AUDCHF', 0.565, 5, 0.0001, 11], ['XAUUSD', 2650, 2, 0.1, 10], ['US30', 43800, 1, 1, 1]];
const TFS = ['M5', 'M15', 'H1', 'H4'];

export function buildFixture(dataDir, { now = Date.now() } = {}) {
  const store = new Store(dataDir), ing = new Ingestor(store);
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tags = kind => store.listTags().filter(t => t.kind === kind);
  const [setups, confs, rules, reasons] = ['setup', 'confirmation', 'rule', 'reject'].map(tags);
  const T0 = now - 120 * 86400000;
  let id = 5000;

  function place(acct, { sym, t, dir, stop, outcome, riskUsd, comm, spread, close = true }) {
    const [symbol, base, digits, unit, perUnit] = sym, s = dir === 'long' ? 1 : -1;
    const entry = +(base * (1 + (rnd() - 0.5) * 0.01)).toFixed(digits);
    const lots = Math.max(0.01, +(riskUsd / (stop * perUnit)).toFixed(2));
    const point = 10 ** -digits;
    const p = { id: String(id++), symbol, direction: dir, volume: lots, open_time: t, entry_price: entry, requested_price: entry,
      sl_initial: +(entry - s * stop * unit).toFixed(digits), tp_initial: +(entry + s * 2 * stop * unit).toFixed(digits),
      risk_money: +(stop * perUnit * lots).toFixed(2), balance: acct.balance, digits, point, spread_points: Math.round(spread * unit / point),
      timeframe: TFS[Math.floor(rnd() * TFS.length)] };
    const opened = ing.handle({ type: 'open', account: acct, position: p });
    if (!close) return opened;
    const exit = +(entry + s * outcome * stop * unit).toFixed(digits);
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: t + 3600000 * (1 + rnd() * 20), exit_price: exit,
      gross_profit: +(outcome * stop * perUnit * lots).toFixed(2), commission: -+(comm * lots).toFixed(2), swap: rnd() < 0.2 ? -+(rnd() * 4).toFixed(2) : 0,
      fee: 0, exit_reason: outcome <= -0.99 ? 'sl' : outcome >= 1.99 ? 'tp' : 'client', mae: -rnd() * 0.9, mfe: rnd() * 2.5 } });
    return opened;
  }

  // 110 ideas: most on the prop account and copied to retail, some retail only, some on the old (archived) account
  for (let i = 0; i < 110; i++) {
    const sym = SYMS[i % SYMS.length], t = T0 + i * 86400000 + Math.floor(rnd() * 12) * 3600000;
    const idea = { sym, t, dir: rnd() < 0.5 ? 'long' : 'short', stop: [4, 7, 12, 20, 35][Math.floor(rnd() * 5)], outcome: rnd() < 0.38 ? 2 : rnd() < 0.2 ? 0.5 : -1 };
    const fills = [];
    if (i % 5 === 4) fills.push(place(ACCTS.old, { ...idea, riskUsd: 40, comm: 7, spread: 1.5 }));
    else {
      if (i % 4 !== 3) fills.push(place(ACCTS.prop, { ...idea, riskUsd: 130, comm: 5, spread: 1.2 }));
      fills.push(place(ACCTS.retail, { ...idea, t: t + 2000, riskUsd: 50, comm: 4.5, spread: 0.3 }));
    }
    const ids = fills.map(f => f?.id).filter(Boolean);
    if (!ids.length || i % 7 === 6) continue;   // a few stay without context
    ing.saveEntryContext({ tradeIds: ids, setupTagId: setups[i % setups.length]?.id, tagIds: confs.filter((_, k) => (i + k) % 3 === 0).map(c => c.id),
      timeframe: TFS[i % TFS.length], notes: i % 3 ? null : 'Made-up note for the screen test.', fundamental: ['aligned', 'against', 'neutral'][i % 3],
      confidence: 1 + (i % 5), hr: 60 + (i % 30), hrv: 40 + (i % 25) });
    if (i % 2) ing.saveExitContext({ tradeIds: ids, exitNotes: 'Exit as planned.', ruleBreakIds: i % 9 === 1 ? [rules[0]?.id].filter(Boolean) : [] });
  }
  // two trades still open, waiting for their entry prompt
  place(ACCTS.prop, { sym: SYMS[0], t: now - 600000, dir: 'long', stop: 8, riskUsd: 130, comm: 5, spread: 1.2, close: false });
  place(ACCTS.retail, { sym: SYMS[3], t: now - 300000, dir: 'short', stop: 30, riskUsd: 50, comm: 4.5, spread: 0.3, close: false });

  // scanner alerts: some answered by a trade, some rejected with a reason, the newest still waiting
  const trades = store.listTrades().filter(t => t.status === 'closed').slice(-30);
  const alerts = trades.filter((_, k) => k % 3 === 0).map((t, k) => ({ alert_id: `FIX-${k}`, server: 'Prop-Server', alert_utc: t.open_time + 60000,
    candle_open_utc: t.open_time - 240000, pair: t.symbol_norm, symbol: t.symbol, tf: 'M5', side: t.direction === 'long' ? 'BUY' : 'SELL', trigger: 'engulf',
    close: t.entry_price, high: t.entry_price, low: t.entry_price, stoch: 50 }));
  for (let k = 0; k < 8; k++) alerts.push({ alert_id: `FIX-R${k}`, server: 'Prop-Server', alert_utc: now - (20 - k) * 86400000 + 7200000, candle_open_utc: now - (20 - k) * 86400000,
    pair: 'NZDUSD', symbol: 'NZDUSD', tf: 'M15', side: k % 2 ? 'BUY' : 'SELL', trigger: 'engulf', close: 0.59, high: 0.591, low: 0.589, stoch: 20 + k * 8 });
  alerts.push({ alert_id: 'FIX-NOW', server: 'Prop-Server', alert_utc: now - 120000, candle_open_utc: now - 420000, pair: 'USDCAD', symbol: 'USDCAD', tf: 'M5', side: 'BUY',
    trigger: 'engulf', close: 1.39, high: 1.391, low: 1.389, stoch: 15 });
  // BandReversalScanner alerts (Asian session): kept apart from SmaEngulfScanner's, one answered by a trade
  for (let k = 0; k < 6; k++) alerts.push({ alert_id: `BRS:FIX-B${k}`, scanner: 'brs', server: 'Prop-Server', alert_utc: now - (12 - k) * 86400000 + 3600000,
    candle_open_utc: now - (12 - k) * 86400000, pair: 'AUDNZD', symbol: 'AUDNZD', tf: k % 2 ? 'M5' : 'M10', side: k % 2 ? 'BUY' : 'SELL', trigger: 'engulf',
    close: 1.09, high: 1.091, low: 1.089, band: 1.0915, width_x: 1.5 + k / 10, stoch: k % 2 ? 12 : 88, csm: 0, fmm: 0 });
  alerts.push({ alert_id: 'BRS:FIX-BT', scanner: 'brs', server: 'Prop-Server', alert_utc: trades[1].open_time - 60000, candle_open_utc: trades[1].open_time - 360000,
    pair: trades[1].symbol_norm, symbol: trades[1].symbol, tf: 'M5', side: trades[1].direction === 'long' ? 'BUY' : 'SELL', trigger: 'engulf',
    close: trades[1].entry_price, high: trades[1].entry_price, low: trades[1].entry_price, band: trades[1].entry_price, width_x: 1.7, stoch: 50, csm: 0, fmm: 0 });
  store.upsertAlerts(alerts);
  if (reasons.length) store.updateAlerts(['FIX-R0', 'FIX-R1', 'FIX-R2'], { reason_tag_id: reasons[1].id });

  // diary, planned risk, names, the archived account
  for (let d = 0; d < 6; d++) store.saveDiary({ date: new Date(now - d * 86400000).toISOString().slice(0, 10), rating: 1 + (d % 5), notes: 'Made-up diary entry.' });
  const acc = store.listAccounts(), byLogin = l => acc.find(a => a.login === l).id;
  store.updateAccount({ id: byLogin('10000001'), name: 'Prop' });
  store.updateAccount({ id: byLogin('10000002'), name: 'Retail' });
  store.updateAccount({ id: byLogin('10000003'), name: 'Old demo', active: false });
  store.setAccountRisk({ account_id: byLogin('10000001'), from_time: T0, risk_money: 125 });
  // a flip plan on the same account from a month ago: balance bands with their own risk, and a target
  store.setAccountRisk({ account_id: byLogin('10000001'), from_time: now - 30 * 86400000, start_balance: 100000, target: 300000,
    bands: [{ from: 0, risk_money: 500 }, { from: 120000, risk_pct: 1 }, { from: 200000, risk_pct: 0.5 }] });
  const summary = { trades: store.listTrades().length, open: store.openTradeCount(), alerts: alerts.length, accounts: acc.length };
  store.close();
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('usage: node tools/ui-fixture.mjs <data folder>'); process.exit(1); }
  console.log(buildFixture(path.resolve(process.argv[2])));
}
