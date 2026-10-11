// Writes fake EA event files so the app can be tried without MT5.
//   node tools/simulate-ea.js --history 150        past trades across three accounts
//   node tools/simulate-ea.js --live               one trade opened now on two accounts, closed after --hold seconds
//   --comment <text>        order comment on the live trade, e.g. "h4" as the QuickLot position sizer writes it
//   --dir <bridge folder>   default: ./sandbox/bridge (never your real MT5 folder unless you pass it)
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : d; };
const DIR = path.resolve(opt('dir', 'sandbox/bridge'));
const INBOX = path.join(DIR, 'inbox'), HB = path.join(DIR, 'heartbeat');
fs.mkdirSync(INBOX, { recursive: true }); fs.mkdirSync(HB, { recursive: true });

let seed = Number(opt('seed', 42));
const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
const pick = a => a[Math.floor(rnd() * a.length)];

const ACCOUNTS = [
  { login: '10000001', server: 'FusionMarkets-Live', company: 'Fusion Markets Pty Ltd', currency: 'USD', balance: 25000, trade_mode: 'real' },
  { login: '10000002', server: 'FundingPips-Server', company: 'FundingPips Prop Trading', currency: 'USD', balance: 100000, trade_mode: 'demo' },
  { login: '10000003', server: 'FundedNext-Server', company: 'FundedNext Ltd', currency: 'USD', balance: 50000, trade_mode: 'demo' },
];
const SUFFIX = ['', '.r', ''];
const PAIRS = { EURUSD: [1.085, 5], GBPUSD: [1.27, 5], USDJPY: [149.5, 3], AUDUSD: [0.66, 5], USDCAD: [1.36, 5], EURJPY: [162.2, 3], GBPJPY: [190.1, 3], XAUUSD: [2650, 2], NAS100: [20500, 1], GER40: [19200, 1] };
const TFS = ['M5', 'M15', 'M30', 'H1', 'H2', 'H4', 'H4', 'H8', 'D1', 'D1', 'W1', 'MN1'];

let seq = 0;
function write(acc, type, position, sentAt = Date.now()) {
  seq++;
  const name = `${String(sentAt).padStart(13, '0')}_${String(seq).padStart(6, '0')}_${acc.login}.json`;
  const ev = { v: 1, type, ea: '1.0', sent: sentAt, terminal: 'SIM' + acc.login, account: { ...acc, equity: acc.balance, leverage: 100, tz_offset_min: 180 }, position };
  fs.writeFileSync(path.join(INBOX, name + '.tmp'), JSON.stringify(ev));
  fs.renameSync(path.join(INBOX, name + '.tmp'), path.join(INBOX, name));
}
function heartbeat() {
  for (const acc of ACCOUNTS) fs.writeFileSync(path.join(HB, `SIM${acc.login}.json`), JSON.stringify({ v: 1, type: 'heartbeat', ea: '1.0', sent: Date.now(), terminal: 'SIM' + acc.login, open_positions: 0, account: acc }));
}

function makeTrade(t0, accounts, { open = false } = {}) {
  const sym = pick(Object.keys(PAIRS));
  const [base, digits] = PAIRS[sym];
  const point = 10 ** -digits, pip = digits === 3 || digits === 5 ? point * 10 : point;
  const dir = rnd() > 0.5 ? 1 : -1;
  const entry = +(base * (0.98 + rnd() * 0.04)).toFixed(digits);
  const stopPips = digits === 5 ? 6 + rnd() * 10 : digits === 3 ? 7 + rnd() * 12 : digits === 2 ? 30 + rnd() * 60 : 15 + rnd() * 30;
  const riskDist = stopPips * pip;
  const sl = +(entry - dir * riskDist).toFixed(digits), tp = +(entry + dir * riskDist * (1.5 + rnd() * 1.5)).toFixed(digits);
  const plannedR = Math.abs(tp - entry) / riskDist;
  const followed = rnd() < 0.82;
  const win = rnd() < (followed ? 0.5 : 0.3);
  let exitReason, exitR;
  if (win) { if (rnd() < 0.55) { exitReason = 'tp'; exitR = plannedR; } else { exitReason = 'client'; exitR = 0.4 + rnd() * plannedR; } }
  else { if (rnd() < 0.75) { exitReason = 'sl'; exitR = -1; } else { exitReason = 'client'; exitR = -(0.2 + rnd() * 0.7); } }
  const mfeR = Math.max(exitR, 0) + rnd() * (win ? 0.8 : 1.3), maeR = win ? -rnd() * 0.75 : Math.min(exitR, -rnd() * 0.3) - rnd() * 0.05;
  const hold = (4 + rnd() * rnd() * 360) * 3600000; // 4 hours to ~15 days
  const tf = pick(TFS);
  const heldR = exitReason === 'client' ? (rnd() < 0.42 ? plannedR : -1) : null;
  const fills = accounts.map((acc, i) => {
    const t = t0 + i * (20000 + rnd() * 90000);
    const riskPct = 0.25 * (0.9 + rnd() * 0.3);
    const riskMoney = acc.balance * riskPct / 100;
    const slip = (rnd() - 0.35) * 0.5 * pip;
    const fill = +(entry + dir * slip).toFixed(digits);
    const comm = -(riskMoney * 0.035);
    const gross = exitR * riskMoney;
    const exitPx = +(fill + dir * exitR * riskDist).toFixed(digits);
    const id = String(Math.floor(1e8 + rnd() * 8e8));
    const sym2 = sym + SUFFIX[ACCOUNTS.indexOf(acc)];
    const pos = { id, symbol: sym2, path: sym.length === 6 && !sym.startsWith('XAU') ? 'Forex\\Majors\\' + sym2 : (sym.startsWith('XAU') ? 'Metals\\' : 'Indices\\') + sym2,
      direction: dir > 0 ? 'long' : 'short', volume: +(riskMoney / (riskDist / point) / 1).toFixed(2), open_time: t, entry_price: fill, requested_price: entry,
      sl_initial: sl, tp_initial: tp, sl, tp, risk_money: +riskMoney.toFixed(2), balance: acc.balance, digits, point, tick_size: point, tick_value: 1,
      spread_points: Math.round(2 + rnd() * 10), timeframe: tf, chart_timeframes: [tf, 'D1'],
      mae_price: +(fill + dir * maeR * riskDist).toFixed(digits), mfe_price: +(fill + dir * mfeR * riskDist).toFixed(digits) };
    const close = { ...pos, close_time: t + hold, exit_price: exitPx, gross_profit: +gross.toFixed(2), commission: +comm.toFixed(2), swap: 0, fee: 0,
      exit_reason: exitReason, held_tracking: exitReason === 'client',
      deals: [{ ticket: id + '1', time: t, entry: 'in', volume: pos.volume, price: fill, profit: 0, commission: +(comm / 2).toFixed(2), swap: 0, fee: 0, reason: 'client' },
        { ticket: id + '2', time: t + hold, entry: 'out', volume: pos.volume, price: exitPx, profit: +gross.toFixed(2), commission: +(comm / 2).toFixed(2), swap: 0, fee: 0, reason: exitReason }] };
    const held = heldR != null ? { id, symbol: sym2, status: heldR > 0 ? 'tp' : 'sl', price: heldR > 0 ? tp : sl, time: t + hold + 3600000 } : null;
    acc.balance += gross + comm;
    return { acc, pos, close, held, t };
  });
  return fills;
}

if (opt('history')) {
  const n = Number(opt('history')) || 150;
  let t = Date.now() - 365 * 86400000;
  heartbeat();
  for (let i = 0; i < n; i++) {
    t += (rnd() < 0.35 ? rnd() * 0.03 : 0.25 + rnd() * 0.6) * 86400000 * (365 / n) * 1.6;
    if (t > Date.now() - 3600000) break;
    const k = rnd() < 0.5 ? 3 : rnd() < 0.6 ? 2 : 1;
    const accs = [...ACCOUNTS].sort(() => rnd() - 0.5).slice(0, k);
    for (const f of makeTrade(t, accs)) {
      write(f.acc, 'open', f.pos, f.t);
      write(f.acc, 'close', f.close, f.close.close_time);
      if (f.held) write(f.acc, 'held', f.held, f.held.time);
    }
  }
  console.log(`Wrote ${seq} events to ${INBOX}`);
}

if (opt('live')) {
  heartbeat();
  const hold = Number(opt('hold', 20)) * 1000;
  const fills = makeTrade(Date.now(), ACCOUNTS.slice(0, 2));
  for (const f of fills) { f.pos.open_time = Date.now(); if (opt('comment')) f.pos.comment = String(opt('comment')); write(f.acc, 'open', f.pos); }
  console.log(`Opened ${fills[0].pos.symbol} ${fills[0].pos.direction} on 2 accounts; closing in ${hold / 1000}s…`);
  setTimeout(() => {
    for (const f of fills) { f.close.open_time = f.pos.open_time; f.close.close_time = Date.now(); f.close.deals[1].time = Date.now(); write(f.acc, 'close', f.close); }
    console.log('Closed.');
  }, hold);
  const hb = setInterval(heartbeat, 10000);
  setTimeout(() => clearInterval(hb), hold + 500);
}
