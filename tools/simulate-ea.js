// Writes fake EA event files so the app can be tried without MT5.
//   node tools/simulate-ea.js --history 150        past trades across three accounts
//   node tools/simulate-ea.js --live               one trade opened now on two accounts, closed after --hold seconds
//   --alerts                with --history: SmaEngulfScanner's and BandReversalScanner's alert logs beside the bridge
//                           folder (alerts ahead of the FX trades plus ones not taken) and the bridge's what-if results
//                           for them (alert_track events)
//   --scanner-live [s]      a stand-in for SmaEngulfScanner 1.21: an alert every s seconds (default 20) appended to the
//                           alert log, its heartbeat every 10 s, and Ledger's ledger.txt read back as the panel shows it
//                           (runs --for seconds, default 180); add --band for BandReversalScanner 1.02 instead
//   --vol                   FXVolIndex's daily history file (FXVolIndexSim-Server_daily.csv beside the bridge folder),
//                           made-up figures for the last 400 days, so trades get their volatility at entry
//   --move-tp               with --live: halfway through, move the target half as far again (an 'update' event)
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
  const ev = { v: 1, type, ea: '2.0', sent: sentAt, terminal: 'SIM' + acc.login, account: { ...acc, equity: acc.balance, leverage: 100, tz_offset_min: 180 }, position };
  fs.writeFileSync(path.join(INBOX, name + '.tmp'), JSON.stringify(ev));
  fs.renameSync(path.join(INBOX, name + '.tmp'), path.join(INBOX, name));
}
function heartbeat() {
  for (const acc of ACCOUNTS) fs.writeFileSync(path.join(HB, `SIM${acc.login}.json`), JSON.stringify({ v: 1, type: 'heartbeat', ea: '2.0', sent: Date.now(), terminal: 'SIM' + acc.login, open_positions: 0, account: acc }));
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

// ---------- scanner alerts (--alerts) ----------
const FX = Object.keys(PAIRS).filter(s => /^[A-Z]{6}$/.test(s) && !s.startsWith('XAU'));
const ALERT_TFS = ['M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30'];
const alertRows = [], bandRows = [];
const SES_HEAD = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,sma,ema,stoch,pp,csm,fmm,list_mode\r\n';
const BRS_HEAD = 'alert_id,alert_utc,alert_pc,candle_open_utc,pair,symbol,tf,side,trigger,close,high,low,close_pct,band,width_x,stoch,csm,fmm,list_mode\r\n';
const stamp = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
// One alert line, and the bridge's result for it: taken setups reach a target of 2+ stop distances more often.
// band: a BandReversalScanner alert (its own log and columns; Ledger stores its id with "BRS:" in front).
function addAlert(t, pair, dir, taken, track = true, band = false) {
  const tf = pick(ALERT_TFS), side = dir > 0 ? 'BUY' : 'SELL', [base, digits] = PAIRS[pair];
  const id = `${pair}-${tf}-${new Date(t - 300000).toISOString().slice(0, 16).replace(/[-T:]/g, '')}`;
  const px = +(base * (0.98 + rnd() * 0.04)).toFixed(digits), span = base * 0.0012;
  const sto = (dir > 0 ? 5 + rnd() * 14 : 81 + rnd() * 18).toFixed(1);
  const head = [id, stamp(t), stamp(t + 4 * 3600000), stamp(t - 300000), pair, pair, tf, side, 'engulfing', px, +(px + span * 0.3).toFixed(digits), +(px - span).toFixed(digits), Math.round(80 + rnd() * 20)];
  if (band) bandRows.push([...head, +(px + dir * -span * 0.8).toFixed(digits), (1.5 + rnd()).toFixed(2), sto, '0', '0', 'on neither list'].join(','));
  else alertRows.push([...head, px, px, sto, px, dir > 0 ? '+1' : '-1', dir > 0 ? '+1' : '-1', 'CSM and FMM lists'].join(','));
  if (!track) return;
  const far = rnd() < (taken ? 0.5 : 0.33), mfe = +(far ? 2 + rnd() * 2 : rnd() * 0.95).toFixed(3);
  const status = t > Date.now() - 2 * 3600000 ? 'tracking' : far && rnd() < 0.4 ? 'timeout' : 'stop';
  write(ACCOUNTS[0], 'alert_track', { id: band ? 'BRS:' + id : id, server: 'Sim-Server', symbol: pair, side, entry: px, stop: +(px - dir * span).toFixed(digits), entry_time: t + 1000,
    mfe, mfe_time: t + 1800000, last: status === 'stop' ? -1 : +(mfe * 0.6).toFixed(3), status, stopped_time: status === 'stop' ? t + 3600000 : 0, until: t + 3600000 }, t + 3600000);
}

if (opt('vol')) {
  const { madeUpVolDays } = await import('./made-up-vol.mjs');
  const dir = path.join(path.dirname(DIR), 'FXVolIndex');
  fs.mkdirSync(dir, { recursive: true });
  const rows = madeUpVolDays('Sim-Server', Date.now() - 400 * 86400000, Date.now() - 86400000);
  const CRLF = String.fromCharCode(13, 10);
  fs.writeFileSync(path.join(dir, 'Sim-Server_daily.csv'), 'date,vol_5d,vol_20d,ratio,week,year_pct,year,pairs' + CRLF +
    rows.map(r => [r.day, r.vol_5d.toFixed(2), r.vol_20d.toFixed(2), r.ratio.toFixed(3), r.week, r.year_pct.toFixed(1), r.year, r.pairs].join(',') + CRLF).join(''), 'latin1');
  console.log(`Wrote ${rows.length} FXVolIndex days to ${dir}`);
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
    const fills = makeTrade(t, accs);
    for (const f of fills) {
      write(f.acc, 'open', f.pos, f.t);
      write(f.acc, 'close', f.close, f.close.close_time);
      if (f.held) write(f.acc, 'held', f.held, f.held.time);
    }
    const pair = fills[0].pos.symbol.replace(/\.r$/, '');
    if (opt('alerts') && FX.includes(pair)) {
      const dir = fills[0].pos.direction === 'long' ? 1 : -1;
      addAlert(t - (1 + rnd() * 3) * 60000, pair, dir, true);
      if (rnd() < 0.3) addAlert(t + (1 + rnd() * 4) * 60000, pair, dir, true, false);   // the same move on a neighbouring timeframe
      for (let j = 0; j < 2; j++) addAlert(t + (1 + rnd() * 20) * 3600000, pick(FX), rnd() < 0.5 ? 1 : -1, false);
      // BandReversalScanner: Asian-session reversals, now and then one Galib took
      if (rnd() < 0.15) addAlert(t - (1 + rnd() * 3) * 60000, pair, dir, true, true, true);
      if (rnd() < 0.5) { const d = new Date(t + 86400000); d.setUTCHours(0, 0, 0, 0); addAlert(d.getTime() + rnd() * 5 * 3600000, pick(FX), rnd() < 0.5 ? 1 : -1, false, true, true); }
    }
  }
  if (opt('alerts')) {
    const past = rows => rows.filter(r => new Date(r.split(',')[1] + 'Z').getTime() < Date.now()).map(r => r + '\r\n').join('');
    for (const [folder, head, rows] of [['SmaEngulfScanner', SES_HEAD, alertRows], ['BandReversalScanner', BRS_HEAD, bandRows]]) {
      const dir = path.join(path.dirname(DIR), folder);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'Sim-Server_alerts.csv'), head + past(rows));
      console.log(`Wrote ${rows.length} ${folder} alerts to ${dir}`);
    }
  }
  console.log(`Wrote ${seq} events to ${INBOX}`);
}

if (opt('scanner-live')) {
  const every = (Number(opt('scanner-live')) || 20) * 1000, runFor = Number(opt('for', 180)) * 1000;
  const band = !!opt('band');   // --band: BandReversalScanner 1.02 instead of SmaEngulfScanner 1.21
  const dir = path.join(path.dirname(DIR), band ? 'BandReversalScanner' : 'SmaEngulfScanner');
  const log = path.join(dir, 'Sim-Server_alerts.csv'), beat = path.join(dir, 'Sim-Server_scanner.json');
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(log)) fs.writeFileSync(log, band ? BRS_HEAD : SES_HEAD);
  const started = Date.now();
  let last = { id: '', t: 0 }, today = 0;
  const sendBeat = () => {
    fs.writeFileSync(beat + '.tmp', JSON.stringify({ v: 1, scanner: band ? '1.02' : '1.21', server: 'Sim-Server', terminal: 'SIMTERMINAL', started, sent: Date.now(), last_scan: Date.now(),
      alerts_today: today, last_alert_id: last.id, last_alert_utc: last.t, alert_log: true }));
    fs.renameSync(beat + '.tmp', beat);
    let led = {};
    try { led = Object.fromEntries(fs.readFileSync(path.join(dir, 'ledger.txt'), 'latin1').split(/\r?\n/).filter(Boolean).map(l => l.split('='))); } catch { /* no Ledger yet */ }
    const fresh = Date.now() - Number(led.sent || 0) < 60000, has = Number(led['Sim-Server.last_alert_utc'] || 0);
    const state = !fresh ? 'LEDGER OFF' : last.id && has < last.t && Date.now() - last.t > 30000 ? 'LEDGER BEHIND' : 'Ledger OK';
    console.log(`${new Date().toISOString().slice(11, 23)}  panel: ${state}${fresh ? ` (Ledger ${led.ledger}, newest ${led['Sim-Server.last_alert'] || '-'})` : ''}`);
  };
  const sendAlert = () => {
    alertRows.length = 0; bandRows.length = 0;
    const t = Math.floor(Date.now() / 1000) * 1000;
    addAlert(t, pick(FX), rnd() < 0.5 ? 1 : -1, false, false, band);
    const row = (band ? bandRows : alertRows)[0].split(',');
    row[3] = stamp(t - 5 * 60000); row[0] = `${row[4]}-${row[6]}-${stamp(t - 5 * 60000).replace(/[- :]/g, '').slice(0, 12)}`;
    fs.appendFileSync(log, row.join(',') + '\r\n');
    last = { id: row[0], t }; today++;
    console.log(`${new Date().toISOString().slice(11, 23)}  alert ${row[0]} ${row[7]}`);
    sendBeat();
  };
  sendBeat();
  const a = setInterval(sendAlert, every), b = setInterval(sendBeat, 10000);
  setTimeout(() => { clearInterval(a); clearInterval(b); console.log('Scanner stand-in stopped.'); }, runFor);
}

if (opt('live')) {
  heartbeat();
  const hold = Number(opt('hold', 20)) * 1000;
  const fills = makeTrade(Date.now(), ACCOUNTS.slice(0, 2));
  for (const f of fills) { f.pos.open_time = Date.now(); if (opt('comment')) f.pos.comment = String(opt('comment')); write(f.acc, 'open', f.pos); }
  console.log(`Opened ${fills[0].pos.symbol} ${fills[0].pos.direction} on 2 accounts; closing in ${hold / 1000}s…`);
  if (opt('move-tp')) setTimeout(() => {
    for (const f of fills) {
      const q = f.pos, tp = +(q.tp + (q.tp - q.entry_price) * 0.5).toFixed(q.digits);
      write(f.acc, 'update', { ...q, tp, time: Date.now() });
    }
    console.log('Target moved.');
  }, hold / 2);
  setTimeout(() => {
    for (const f of fills) { f.close.open_time = f.pos.open_time; f.close.close_time = Date.now(); f.close.deals[1].time = Date.now(); write(f.acc, 'close', f.close); }
    console.log('Closed.');
  }, hold);
  const hb = setInterval(heartbeat, 10000);
  setTimeout(() => clearInterval(hb), hold + 500);
}
