// Historical import: MT5 "Trade History Report" (HTML or Excel/Open XML from the History tab → Report),
// or a generic CSV. Round trips come from the report's Positions table, keyed by Position ID, so
// re-importing a file or importing trades the EA already captured never creates duplicates.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { serverToUtc } from '../shared/time.js';
import { derive, riskFromPnl, widenByFills } from './ingest.js';
import { normalizeSymbol, classifyMarket, timeframeFromComment } from '../shared/symbols.js';

const numOf = (s, commaDecimal = false) => {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  let t = String(s).replace(/\s/g, '').replace(/[^\d.,\-eE]/g, '');
  if (t.includes(',') && t.includes('.')) {
    // Whichever appears last is the decimal separator; the other is thousands grouping.
    t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  } else if (t.includes(',')) {
    const parts = t.split(',');
    const thousands = !commaDecimal && parts.length === 2 && /^-?[1-9]\d{0,2}$/.test(parts[0]) && /^\d{3}$/.test(parts[1]);
    t = parts.length === 2 && !thousands ? parts[0] + '.' + parts[1] : t.replace(/,/g, '');
  }
  if (t === '' || t === '-' || t === '.') return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};
const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, '').replace(/:$/, '');

// ---------- file -> rows of cell text ----------
function decodeHtml(buf) {
  if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf[0] === 0xFE && buf[1] === 0xFF) { const b = Buffer.from(buf.slice(2)); b.swap16(); return b.toString('utf16le'); }
  // UTF-16LE without BOM: every other byte is zero for ASCII text
  if (buf.length > 4 && buf[1] === 0 && buf[3] === 0) return buf.toString('utf16le');
  return buf.toString('utf8');
}
const entities = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));

export function htmlToRows(html) {
  const rows = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(html))) {
    const cells = [];
    const tdRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let td;
    while ((td = tdRe.exec(tr[1]))) {
      const attrs = td[2];
      if (/class\s*=\s*["']?[^"'>]*\bhidden\b/i.test(attrs)) continue;
      const text = entities(td[3].replace(/<[^>]+>/g, '')).trim();
      const span = Number((attrs.match(/colspan\s*=\s*["']?(\d+)/i) || [])[1] || 1);
      cells.push(text);
      for (let i = 1; i < span; i++) cells.push('');
    }
    rows.push(cells);
  }
  return rows;
}

async function xlsxToRows(file) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: true }, row => {
    const cells = [];
    for (let c = 1; c <= ws.columnCount; c++) {
      const cell = row.getCell(c);
      if (cell.isMerged && cell.master && cell.master.address !== cell.address) { cells.push(''); continue; }
      let v = cell.value;
      if (v && typeof v === 'object') v = v instanceof Date ? v : (v.result ?? v.text ?? (v.richText ? v.richText.map(x => x.text).join('') : ''));
      cells.push(v instanceof Date ? v : String(v ?? '').trim());
    }
    rows.push(cells);
  });
  return rows;
}

function csvDelim(text) {
  const first = text.split('\n')[0] || '';
  return (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : (text.includes('\t') && !text.includes(',') ? '\t' : ',');
}

function csvToRows(text, delim = csvDelim(text)) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cur.trim()); cur = ''; }
    else if (c === '\n') { row.push(cur.trim()); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur.trim()); rows.push(row); }
  return rows;
}

// ---------- MT5 report parsing ----------
const SECTION_NAMES = ['positions', 'orders', 'deals', 'openpositions', 'workingorders', 'results', 'summary'];

function sectionTitle(cells) {
  const ne = cells.map(c => (c instanceof Date ? '' : String(c))).filter(c => c !== '');
  if (ne.length !== 1) return null;
  const n = norm(ne[0]);
  return SECTION_NAMES.includes(n) ? n : null;
}

export function parseMt5Report(rows) {
  const info = {};
  const sections = {};
  let current = null, header = null;
  for (const cells of rows) {
    const title = sectionTitle(cells);
    if (title) { current = title; header = null; sections[current] = { header: null, rows: [] }; continue; }
    // account header lines: "Account:" | "1234567 (USD, FusionMarkets-Live, real, Hedge)"
    const ne = cells.filter(c => c !== '' && c != null);
    if (!current && ne.length >= 2) {
      const k = norm(ne[0]);
      if (k === 'account') {
        const m = String(ne[1]).match(/(\d+)(?:\s*\(([A-Z]{3})?,?\s*([^,)]*)?,?\s*([^,)]*)?)?/);
        if (m) { info.login = m[1]; info.currency = m[2] || null; info.server = (m[3] || '').trim(); info.trade_mode = (m[4] || '').trim() || null; }
      } else if (k === 'company') info.company = String(ne[1]);
    }
    if (!current) continue;
    if (!header) {
      if (ne.length >= 5 && cells.some(c => norm(c) === 'symbol')) { header = cells.map(norm); sections[current].header = header; }
      continue;
    }
    if (!ne.length) { current = null; continue; }
    sections[current].rows.push(cells);
  }
  return { info, sections };
}

function colFinder(header) {
  return (name, occurrence = 1) => {
    let seen = 0;
    for (let i = 0; i < header.length; i++) if (header[i] === name && ++seen === occurrence) return i;
    return -1;
  };
}
const cell = (row, i) => (i >= 0 ? row[i] : null);
const txt = v => (v instanceof Date ? v : String(v ?? '').trim());

export function positionsFromReport(parsed, tzMode = 'nyclose') {
  const { sections } = parsed;
  const pos = sections.positions;
  if (!pos || !pos.header) throw new Error('No "Positions" table found. In MT5, open the History tab, right-click → Report → HTML or Open XML, and drop that file here.');
  const c = colFinder(pos.header);
  const iOpen = c('time', 1), iId = c('position'), iSym = c('symbol'), iType = c('type'), iVol = c('volume'),
    iEntry = c('price', 1), iSl = c('s/l'), iTp = c('t/p'), iClose = c('time', 2), iExit = c('price', 2),
    iComm = c('commission'), iSwap = c('swap'), iProfit = c('profit');
  if ([iOpen, iId, iSym, iType, iEntry, iProfit].some(i => i < 0)) throw new Error('The Positions table has unexpected columns. Is the terminal language English?');

  // opening orders: the position ID is the ticket of the order that opened it; its comment can name the
  // setup timeframe (QuickLot writes e.g. "h4")
  const orders = new Map();
  if (sections.orders?.header) {
    const o = colFinder(sections.orders.header);
    const oId = o('order'), oType = o('type'), oPrice = o('price'), oSl = o('s/l'), oTp = o('t/p'), oCom = o('comment');
    for (const r of sections.orders.rows) {
      const id = txt(cell(r, oId));
      if (id) orders.set(String(id), { type: String(txt(cell(r, oType))).toLowerCase(), price: numOf(cell(r, oPrice)), sl: numOf(cell(r, oSl)), tp: numOf(cell(r, oTp)),
        comment: String(txt(cell(r, oCom)) || '') || null });
    }
  }
  // deals: balance timeline (for risk % at entry) and close comments ("[sl 1.0850]", "[tp ...]", "so: ...")
  const balances = [], closeDeals = [];
  if (sections.deals?.header) {
    const d = colFinder(sections.deals.header);
    const dTime = d('time'), dSym = d('symbol'), dDir = d('direction'), dBal = d('balance'), dCom = d('comment'), dPrice = d('price');
    for (const r of sections.deals.rows) {
      const t = serverToUtc(cell(r, dTime), tzMode);
      const bal = numOf(cell(r, dBal));
      if (t != null && bal != null) balances.push([t, bal]);
      const dir = norm(cell(r, dDir));
      if (dir === 'out' || dir === 'in/out' || dir === 'out_by') closeDeals.push({ t, sym: txt(cell(r, dSym)), comment: String(txt(cell(r, dCom))), price: numOf(cell(r, dPrice)) });
    }
    balances.sort((a, b) => a[0] - b[0]);
  }
  const balanceAt = t => { let b = null; for (const [bt, bv] of balances) { if (bt <= t) b = bv; else break; } return b; };

  const out = [];
  for (const r of pos.rows) {
    const id = String(txt(cell(r, iId)));
    const type = String(txt(cell(r, iType))).toLowerCase();
    if (!/^\d+$/.test(id) || !/^(buy|sell)/.test(type)) continue;
    const direction = type.startsWith('buy') ? 'long' : 'short';
    const dir = direction === 'long' ? 1 : -1;
    const open_time = serverToUtc(cell(r, iOpen), tzMode), close_time = serverToUtc(cell(r, iClose), tzMode);
    const entry = numOf(cell(r, iEntry)), exit = numOf(cell(r, iExit));
    const finalSl = numOf(cell(r, iSl)) || null, finalTp = numOf(cell(r, iTp)) || null;
    const gross = numOf(cell(r, iProfit)) ?? 0;
    const ord = orders.get(id);
    // Initial stop: the opening order's S/L only. The final S/L is not used: a stop moved to breakeven or
    // tightened would give no R or an inflated R. Without one, the stop can be entered in Trade review.
    const sl = ord?.sl && (entry - ord.sl) * dir > 0 ? ord.sl : null;
    const tp = ord?.tp || finalTp || null;
    const requested = ord && /limit|stop/.test(ord.type) ? ord.price : null;
    // Risk in money, scaled from the trade's own P/L (exact while the conversion rate is stable).
    const risk = riskFromPnl(entry, sl, exit, gross);
    // Exit type from the close deal's comment, else price proximity to the final stop/target.
    const sym = String(txt(cell(r, iSym)));
    const cd = closeDeals.find(x => x.sym === sym && x.t === close_time);
    let exitReason = null;
    if (cd) { if (/\bso\b|stop ?out/i.test(cd.comment)) exitReason = 'so'; else if (/\bsl\b/i.test(cd.comment)) exitReason = 'sl'; else if (/\btp\b/i.test(cd.comment)) exitReason = 'tp'; }
    if (!exitReason && exit != null) {
      const tol = Math.max(Math.abs(entry - (sl || entry)) * 0.03, Math.abs(exit) * 3e-6);
      if (finalSl && Math.abs(exit - finalSl) <= tol) exitReason = 'sl';
      else if (finalTp && Math.abs(exit - finalTp) <= tol) exitReason = 'tp';
      else exitReason = 'client';
    }
    out.push({ id, symbol: sym, direction, volume: numOf(cell(r, iVol)), open_time, close_time, entry_price: entry, exit_price: exit,
      sl_initial: sl, tp_initial: tp, requested_price: requested, risk_money: risk, balance: open_time != null ? balanceAt(open_time) : null,
      gross_profit: gross, commission: numOf(cell(r, iComm)) ?? 0, swap: numOf(cell(r, iSwap)) ?? 0, exit_reason: exitReason,
      comment: ord?.comment ?? null, timeframe: timeframeFromComment(ord?.comment) });
  }
  return out;
}

// Generic CSV: one row per round-trip trade (see the Import screen for the column list).
export function positionsFromCsv(rows, tzMode = 'utc', { commaDecimal = false } = {}) {
  const header = rows[0].map(norm);
  const c = name => header.indexOf(name);
  const need = ['account', 'position_id', 'symbol', 'direction', 'open_time', 'close_time', 'entry_price', 'exit_price', 'profit'];
  const missing = need.filter(n => c(n) < 0);
  if (missing.length) throw new Error('CSV is missing columns: ' + missing.join(', '));
  const out = [];
  const parseNum = v => numOf(v, commaDecimal);
  for (const r of rows.slice(1)) {
    if (!r.length || r.every(x => !x)) continue;
    const dirRaw = String(r[c('direction')]).toLowerCase();
    const direction = /^(s|short|sell)/.test(dirRaw) ? 'short' : 'long';
    const g = n => (c(n) >= 0 ? r[c(n)] : null);
    const entry = parseNum(g('entry_price')), exit = parseNum(g('exit_price')), sl = parseNum(g('sl')) || null, gross = parseNum(g('profit')) ?? 0;
    const risk = parseNum(g('risk_money')) || riskFromPnl(entry, sl, exit, gross);
    const exitType = String(g('exit_type') || '').toLowerCase();
    out.push({ account: String(g('account')), broker: g('broker'), currency: g('currency'),
      id: String(g('position_id')), symbol: String(g('symbol')), direction, volume: parseNum(g('volume')),
      open_time: serverToUtc(g('open_time'), tzMode), close_time: serverToUtc(g('close_time'), tzMode),
      entry_price: entry, exit_price: exit, sl_initial: sl, tp_initial: parseNum(g('tp')) || null, requested_price: null,
      risk_money: risk, balance: parseNum(g('balance')), gross_profit: gross, commission: parseNum(g('commission')) ?? 0, swap: parseNum(g('swap')) ?? 0,
      comment: g('comment') || null, timeframe: timeframeFromComment(g('timeframe')) || timeframeFromComment(g('comment')),
      exit_reason: exitType.startsWith('stop') || exitType === 'sl' ? 'sl' : exitType.startsWith('target') || exitType === 'tp' ? 'tp' : exitType ? 'client' : null });
  }
  return out;
}

export async function readImportFile(file, tzMode) {
  const ext = path.extname(file).toLowerCase();
  const buf = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  if (ext === '.csv' || ext === '.txt') {
    const text = decodeHtml(buf);
    const delim = csvDelim(text);
    const rows = csvToRows(text, delim);
    return { kind: 'csv', hash, info: {}, positions: positionsFromCsv(rows, tzMode === 'nyclose' ? 'utc' : tzMode, { commaDecimal: delim === ';' }) };
  }
  const rows = ext === '.xlsx' ? await xlsxToRows(file) : htmlToRows(decodeHtml(buf));
  const parsed = parseMt5Report(rows);
  if (!parsed.info.login) throw new Error('Could not find the account number in this report.');
  return { kind: 'mt5', hash, info: parsed.info, positions: positionsFromReport(parsed, tzMode) };
}

const EXIT_TYPE = { sl: 'stop', tp: 'target', so: 'stopout', client: 'manual' };

// A trade the EA saw open but whose close it missed (e.g. the bridge was removed from its chart): close it from
// the report. What the EA measured is kept (stop, risk, slippage, comment, context); missing fields are filled.
function closeFromReport(store, t, p) {
  const exitType = EXIT_TYPE[p.exit_reason] || null;
  const patch = { status: 'closed', close_time: p.close_time, exit_price: p.exit_price,
    gross_pnl: p.gross_profit, commission: p.commission, swap: p.swap, fee: t.fee ?? 0, exit_type: exitType,
    held_status: exitType === 'manual' ? 'na' : null, // held-to-plan needs the EA watching after the exit
    // the exit price was traded, so the tracked worst / best prices reach at least that far (none tracked: none)
    ...widenByFills(t, [p.exit_price]) };
  for (const [k, v] of [['sl_initial', p.sl_initial], ['tp_initial', p.tp_initial], ['risk_money', p.risk_money], ['balance_at_entry', p.balance], ['volume', p.volume]])
    if (t[k] == null && v != null) patch[k] = v;
  store.updateTrade(t.id, { ...patch, ...derive({ ...t, ...patch }) });
}

// Writes parsed positions into the journal. Returns counts.
export function importPositions(store, ingestor, { info, positions, hash, fileName, kind }) {
  let added = 0, skipped = 0, noStop = 0, closed = 0;
  const accountIds = new Set();
  const already = hash ? store.get('SELECT id FROM imports WHERE file_hash=?', [hash]) : null;
  store.tx(() => {
    for (const p of [...positions].sort((a, b) => (a.open_time ?? 0) - (b.open_time ?? 0))) {
      const acctInfo = kind === 'csv' ? { login: p.account, server: '', company: p.broker, currency: p.currency } : info;
      const { id: accountId } = store.ensureAccount(acctInfo);
      accountIds.add(accountId);
      const existing = store.tradeByPosition(accountId, p.id);
      if (existing) {
        if (existing.status === 'open' && p.close_time != null && p.exit_price != null) { closeFromReport(store, existing, p); closed++; }
        else skipped++;
        continue;
      }
      if (p.open_time == null || p.entry_price == null) { skipped++; continue; }
      const now = Date.now();
      const t = {
        account_id: accountId, position_id: p.id, source: 'import', status: 'closed',
        symbol: p.symbol, symbol_norm: normalizeSymbol(p.symbol), market: classifyMarket(p.symbol), direction: p.direction,
        volume: p.volume, open_time: p.open_time, close_time: p.close_time,
        requested_price: p.requested_price, entry_price: p.entry_price, exit_price: p.exit_price,
        sl_initial: p.sl_initial, tp_initial: p.tp_initial, balance_at_entry: p.balance, risk_money: p.risk_money,
        gross_pnl: p.gross_profit, commission: p.commission, swap: p.swap, fee: 0,
        exit_type: EXIT_TYPE[p.exit_reason] || null,
        timeframe: p.timeframe || null, comment: p.comment || null,
        context: 'none', created_at: now, updated_at: now,
      };
      Object.assign(t, derive(t));
      const id = store.insertTrade(t);
      ingestor.assignDecision(id);
      added++;
      if (t.sl_initial == null) noStop++;
    }
    if (hash && !already) store.run('INSERT INTO imports(file_name,file_hash,account_id,added,skipped,created_at) VALUES(?,?,?,?,?,?)',
      [fileName, hash, [...accountIds][0] ?? null, added, skipped, Date.now()]);
  });
  ingestor.invalidate();
  return { added, skipped, closed, noStop, reimport: !!already, accounts: accountIds.size };
}
