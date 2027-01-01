// Turns EA events and imported positions into trades: derived figures (R, slippage, MAE/MFE in R),
// trade-decision grouping across accounts, and context sharing within a decision.
import { normalizeSymbol, classifyMarket, pipSize, timeframeFromComment } from '../shared/symbols.js';
import { sizing } from '../shared/stats.js';
import { decisionOutcomes, sizingTrades } from '../shared/decisions.js';
import { validateArchiveRequest } from '../shared/archive-guard.js';

// Setup timeframe of a new EA trade: the one named in the order comment (QuickLot writes e.g. "h4") wins over
// the EA's guess from the open charts. The entry prompt can still change it.
const entryTimeframe = p => timeframeFromComment(p.comment) || p.timeframe || null;

const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
// Confidence score given at entry: a whole number from 1 to 10, or null when not given.
export const confidenceScore = v => { const n = num(v); return n != null && Number.isInteger(n) && n >= 1 && n <= 10 ? n : null; };

export function exitTypeFromReason(reason) {
  switch (String(reason || '').toLowerCase()) {
    case 'sl': return 'stop';
    case 'tp': return 'target';
    case 'so': return 'stopout';
    case '': return null;
    default: return 'manual';
  }
}

// Risk in money scaled from a closed trade's own P/L and price move (exact while the conversion rate is stable).
// Used when only prices are known: imports, and an original stop entered by hand.
export function riskFromPnl(entry, sl, exit, gross) {
  if (!(sl > 0) || entry == null || exit == null || !gross || Math.abs(exit - entry) <= 0) return null;
  return Math.abs(entry - sl) / Math.abs(exit - entry) * Math.abs(gross);
}

// Commission a trade pays in and out, as a positive cost: what was charged once it is closed, the estimate made at
// entry while it is open (the EA's open event carries no commission). A rebate counts as no cost.
export function commissionCost(t) {
  const c = t.status === 'closed' && num(t.commission) != null ? -num(t.commission) : num(t.commission_est);
  return c > 0 ? c : 0;
}

// Worst / best price a position reached, widened by prices it was actually filled at (exits, partial closes).
// The bridge reads MT5's tick history on this PC, which can miss the broker quote a stop or target filled on.
export function widenByFills(t, prices) {
  const dir = t.direction === 'long' ? 1 : -1;
  let mae = num(t.mae_price), mfe = num(t.mfe_price);
  for (const p of prices.map(num).filter(v => v > 0)) {
    if (mae != null) mae = dir > 0 ? Math.min(mae, p) : Math.max(mae, p);
    if (mfe != null) mfe = dir > 0 ? Math.max(mfe, p) : Math.min(mfe, p);
  }
  return { mae_price: mae, mfe_price: mfe };
}

// Recompute every derived figure from the raw fields. Pure: returns a patch.
// 1R = what the trade loses if the initial stop is hit, commission included (risk_total), the way the position
// sizer budgets the risk. risk_money is only the stop distance × size. Results (R, held-to-plan, slippage) are in
// that R; MAE / MFE are price excursions in stop distances (−1 = the initial stop was reached).
export function derive(t) {
  const out = {};
  const dir = t.direction === 'long' ? 1 : -1;
  const entry = num(t.entry_price), sl = num(t.sl_initial);
  const riskDist = entry != null && sl != null && sl > 0 ? Math.abs(entry - sl) : null;
  let riskMoney = num(t.risk_money);
  if ((riskMoney == null || riskMoney <= 0) && riskDist && num(t.tick_size) && num(t.tick_value) && num(t.volume)) {
    riskMoney = riskDist / t.tick_size * t.tick_value * t.volume;
  }
  out.risk_money = riskMoney && riskMoney > 0 ? riskMoney : null;
  out.risk_total = out.risk_money ? out.risk_money + commissionCost(t) : null;
  out.risk_pct = out.risk_total && num(t.balance_at_entry) > 0 ? out.risk_total / t.balance_at_entry * 100 : null;
  const toR = out.risk_total ? out.risk_money / out.risk_total : 1;   // one stop distance in R

  const costs = (num(t.commission) || 0) + (num(t.swap) || 0) + (num(t.fee) || 0);
  if (t.status === 'closed' && num(t.gross_pnl) != null) {
    out.net_pnl = t.gross_pnl + costs;
    out.r_multiple = out.risk_total ? out.net_pnl / out.risk_total : null;
  } else { out.net_pnl = null; out.r_multiple = null; }

  if (riskDist) {
    // the exit price was traded, so the excursions reach at least that far
    const x = widenByFills(t, t.status === 'closed' ? [t.exit_price] : []);
    out.mae_r = x.mae_price != null ? Math.min(0, (x.mae_price - entry) * dir / riskDist) : null;
    out.mfe_r = x.mfe_price != null ? Math.max(0, (x.mfe_price - entry) * dir / riskDist) : null;
  } else { out.mae_r = null; out.mfe_r = null; }

  const req = num(t.requested_price);
  if (req != null && req > 0 && entry != null) {
    const slipPrice = (entry - req) * dir;          // positive = worse fill
    const pip = pipSize(t.symbol, t.digits, t.point);
    out.slippage_points = num(t.point) ? slipPrice / t.point : null;
    out.slippage_pips = pip ? slipPrice / pip : null;
    out.slippage_r = riskDist ? slipPrice / riskDist * toR : null;
  } else { out.slippage_points = null; out.slippage_pips = null; out.slippage_r = null; }

  // Held-to-plan: what the whole position would have returned left to its original stop/target.
  const costsR = out.risk_total ? costs / out.risk_total : 0;
  if (t.status === 'closed') {
    if (t.exit_type === 'manual') {
      out.held_r = ['sl', 'tp', 'timeout'].includes(t.held_status) && riskDist && num(t.held_price) != null
        ? (t.held_price - entry) * dir / riskDist * toR + costsR : null;
    } else if (t.exit_type === 'stop' || t.exit_type === 'target') {
      out.held_r = out.r_multiple;                  // already held to plan
    } else out.held_r = null;
  }
  return out;
}

// Bump when derive() changes what a stored figure means; the journal is then recomputed once at start-up.
// 1: 1R includes commission (v1.4.2). 2: MAE / MFE in stop distances and widened by the fill prices (v1.6.1).
// 3: pip size for gold and silver (slippage in pips) (v1.6.2).
export const DERIVE_VERSION = 3;

export class Ingestor {
  constructor(store, hooks = {}) {
    this.store = store;
    this.hooks = hooks;
    this._rec = null;
    this._recDirty = true;
    this._recAt = 0;
  }

  // Outcomes changed (a close, an import, a regrouping, a settings change).
  invalidate() { this._recDirty = true; }

  // Recompute every trade's derived figures with the current rules. Runs once after an upgrade.
  rederiveAll() {
    if (this.store.deriveVersion() >= DERIVE_VERSION) return 0;
    const trades = this.store.all('SELECT * FROM trades ORDER BY id');
    this.store.tx(() => {
      for (const t of trades) {
        const patch = t.status !== 'closed' && t.commission_est == null ? { commission_est: this.commissionEstimate(t.account_id, t) } : {};
        if (t.status === 'closed') {
          const fills = this.store.all("SELECT price FROM deals WHERE trade_id=? AND entry IN ('out','out_by','inout')", [t.id]).map(d => d.price);
          Object.assign(patch, widenByFills(t, [...fills, t.exit_price]));
        }
        this.store.updateTrade(t.id, { ...patch, ...derive({ ...t, ...patch }) });
      }
      this.store.setDeriveVersion(DERIVE_VERSION);
    });
    this.invalidate();
    return trades.length;
  }

  // Round-trip commission expected for a new position: the median commission per lot of this account's latest
  // closed trades on the same symbol, else the same market. null when the account has no such history yet.
  commissionEstimate(accountId, f) {
    if (!(num(f.volume) > 0)) return null;
    const rows = this.store.all(`SELECT symbol_norm, market, volume, commission FROM trades
      WHERE account_id=? AND status='closed' AND COALESCE(archived, 0)=0 AND volume > 0 AND commission IS NOT NULL ORDER BY close_time DESC LIMIT 200`, [accountId]);
    const perLot = list => {
      const v = list.slice(0, 20).map(r => Math.max(0, -r.commission) / r.volume).sort((a, b) => a - b), m = v.length >> 1;
      return v.length ? (v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) : null;
    };
    const rate = perLot(rows.filter(r => r.symbol_norm === f.symbol_norm)) ?? perLot(rows.filter(r => r.market === f.market));
    return rate == null ? null : rate * f.volume;
  }

  // Current recommended risk per trade, used as the trade's "planned risk" at entry.
  // The bootstrap is expensive, so it is recomputed at most every 30 seconds while outcomes keep changing.
  recommendation() {
    if (this._rec && (!this._recDirty || Date.now() - this._recAt < 30000)) return this._rec;
    const s = this.store.getSettings();
    // the closed decisions since the sizing date (Sizing page), as in the app
    const whereArchived = s.archivedInStats === false ? ' AND a.active=1' : '';
    const rows = this.store.all(`SELECT t.decision_id, t.account_id, t.r_multiple, t.net_pnl, t.risk_money, t.risk_total, t.open_time, t.id
      FROM trades t JOIN accounts a ON a.id=t.account_id
      WHERE t.status='closed' AND COALESCE(t.archived, 0)=0 AND t.r_multiple IS NOT NULL${whereArchived}
      ORDER BY t.open_time, t.id`);
    const rs = decisionOutcomes(sizingTrades(rows, s)).map(d => d.r);
    this._rec = sizing(rs, { N: s.N, testSize: s.testSize });
    this._recDirty = false;
    this._recAt = Date.now();
    return this._rec;
  }

  // ---------- decision grouping ----------
  assignDecision(tradeId) {
    const t = this.store.trade(tradeId);
    if (!t || t.decision_id || t.open_time == null) return t?.decision_id;
    // Scaling in: another fill of the same instrument and direction on the same account, open at the same
    // time as an earlier fill, is the same idea (e.g. a limit order added on a pullback).
    const scale = this.store.get(`SELECT decision_id FROM trades
      WHERE account_id=? AND symbol_norm=? AND direction=? AND id<>? AND decision_id IS NOT NULL
        AND open_time <= ? AND COALESCE(close_time, 9e15) >= ?
      ORDER BY open_time LIMIT 1`, [t.account_id, t.symbol_norm, t.direction, t.id, t.close_time ?? 9e15, t.open_time]);
    if (scale) {
      this.store.updateTrade(tradeId, { decision_id: scale.decision_id });
      this.copyContextFromDecision(tradeId, scale.decision_id);
      return scale.decision_id;
    }
    const win = this.store.getSettings().groupWindowMin * 60000;
    const cands = this.store.all(`SELECT id, decision_id, open_time FROM trades
      WHERE symbol_norm=? AND direction=? AND account_id<>? AND decision_id IS NOT NULL AND open_time BETWEEN ? AND ?
      ORDER BY ABS(open_time - ?)`, [t.symbol_norm, t.direction, t.account_id, t.open_time - win, t.open_time + win, t.open_time]);
    let decisionId = null;
    for (const c of cands) {
      const clash = this.store.get('SELECT 1 FROM trades WHERE decision_id=? AND account_id=?', [c.decision_id, t.account_id]);
      if (!clash) { decisionId = c.decision_id; break; }
    }
    if (decisionId) {
      this.store.updateTrade(tradeId, { decision_id: decisionId });
      this.copyContextFromDecision(tradeId, decisionId);
    } else {
      decisionId = this.store.newDecision(t);
      this.store.updateTrade(tradeId, { decision_id: decisionId });
    }
    return decisionId;
  }

  // A fill that joins a decision whose prompt was already completed inherits its context.
  copyContextFromDecision(tradeId, decisionId) {
    const src = this.store.get(`SELECT * FROM trades WHERE decision_id=? AND id<>? AND context='complete' ORDER BY id LIMIT 1`, [decisionId, tradeId]);
    if (!src) return;
    const me = this.store.trade(tradeId);
    if (me.context !== 'pending') return;
    this.store.updateTrade(tradeId, { setup_tag_id: src.setup_tag_id, timeframe: src.timeframe || me.timeframe, notes: src.notes,
      fundamental: src.fundamental, confidence: src.confidence, hr: src.hr, hrv: src.hrv, context: 'complete' });
    this.store.setTradeTags(tradeId, this.store.all('SELECT tag_id FROM trade_tags WHERE trade_id=?', [src.id]).map(r => r.tag_id));
    for (const s of this.store.all('SELECT file, phase FROM screenshots WHERE trade_id=?', [src.id])) this.store.addScreenshot(tradeId, s.file, s.phase);
  }

  // User moves a trade to another decision (or splits it into its own with target = null).
  setDecision(tradeId, targetDecisionId) {
    this.store.tx(() => {
      if (targetDecisionId) this.store.updateTrade(tradeId, { decision_id: targetDecisionId });
      else { const t = this.store.trade(tradeId); this.store.updateTrade(tradeId, { decision_id: this.store.newDecision(t) }); }
      this.store.pruneDecisions();
    });
    this.invalidate();
  }

  // ---------- EA events ----------
  handle(ev, fileName = '') {
    const type = ev?.type;
    if (!type) throw new Error('event has no type');
    if (type === 'heartbeat') return this.onHeartbeat(ev);
    if (type === 'alert_track') return this.onAlertTrack(ev.position || {});
    const acct = this.store.ensureAccount({ ...ev.account, live: true });
    if (acct.created) this.hooks.onAccountAdded?.(acct.id);
    const p = ev.position || {};
    let result;
    this.store.tx(() => {
      switch (type) {
        case 'open': result = this.onOpen(acct.id, p); break;
        case 'update': result = this.onUpdate(acct.id, p); break;
        case 'deal': result = this.onDeal(acct.id, p); break;
        case 'close': result = this.onClose(acct.id, p); break;
        case 'held': result = this.onHeld(acct.id, p); break;
        default: throw new Error('unknown event type ' + type);
      }
    });
    if (type === 'close' || type === 'held') this.invalidate();
    // a new trade on an archived account: it's in use again (a re-announced or closing trade doesn't count)
    if (result?.notify === 'opened' && this.store.unarchiveAccount(acct.id)) {
      this.invalidate();
      console.log('[accounts] new trade on archived account', acct.id, '- restored');
    }
    if (result?.notify === 'opened') this.hooks.onTradeOpened?.(result.id);
    if (result?.notify === 'closed') this.hooks.onTradeClosed?.(result.id);
    this.hooks.onChange?.();
    return result;
  }

  // What a scanner alert would have made with Galib's stop rule, from the bridge (2.2+). Sent while it tracks and once
  // at the end; mfe / last are in stop distances.
  onAlertTrack(p) {
    if (!p.id || !['tracking', 'stop', 'timeout', 'invalid'].includes(p.status)) throw new Error('bad alert_track event');
    const changed = this.store.upsertAlertTrack({ id: String(p.id), entry: num(p.entry), stop: num(p.stop), entry_time: num(p.entry_time),
      mfe: num(p.mfe), mfe_time: num(p.mfe_time), last: num(p.last), status: p.status, stopped_time: num(p.stopped_time) || null, until: num(p.until) });
    if (changed) this.hooks.onChange?.();
    return { alert: p.id, changed };
  }

  onHeartbeat(ev) {
    const acct = this.store.ensureAccount({ ...ev.account, live: true });
    // when the bridge wrote it, not when Ledger read it: at start-up Ledger reads every old heartbeat file once
    const sent = num(ev.sent);
    this.store.upsertTerminal({ id: String(ev.terminal || ev.account?.login), account_id: acct.id, last_seen: sent ? Math.min(sent, Date.now()) : Date.now(),
      ea_version: ev.ea || null, open_positions: num(ev.open_positions), path: ev.terminal_path || null });
    this.hooks.onHeartbeat?.();
    return { id: null };
  }

  baseFields(p) {
    return {
      symbol: p.symbol, symbol_norm: normalizeSymbol(p.symbol), market: classifyMarket(p.symbol, p.path),
      direction: p.direction === 'short' || p.direction === 'sell' ? 'short' : 'long',
      volume: num(p.volume), open_time: num(p.open_time),
      requested_price: num(p.requested_price), entry_price: num(p.entry_price),
      sl_initial: num(p.sl_initial) || null, tp_initial: num(p.tp_initial) || null,
      balance_at_entry: num(p.balance), risk_money: num(p.risk_money),
      spread_points: num(p.spread_points), digits: num(p.digits), point: num(p.point),
      tick_size: num(p.tick_size), tick_value: num(p.tick_value),
      mae_price: num(p.mae_price), mfe_price: num(p.mfe_price),
      comment: p.comment ?? null, magic: num(p.magic),
    };
  }

  onOpen(accountId, p) {
    const existing = this.store.tradeByPosition(accountId, p.id);
    const f = this.baseFields(p);
    if (existing) {
      // EA restarted and re-announced an open position: refresh raw fields only.
      const patch = {};
      for (const [k, v] of Object.entries(f)) if (v != null && existing[k] == null) patch[k] = v;
      if (existing.commission_est == null) patch.commission_est = this.commissionEstimate(accountId, { ...existing, ...patch });
      if (p.sl != null) patch.sl_current = num(p.sl);
      if (p.tp != null) patch.tp_current = num(p.tp);
      this.store.updateTrade(existing.id, { ...patch, ...derive({ ...existing, ...patch }) });
      return { id: existing.id };
    }
    const rec = this.recommendation();
    const now = Date.now();
    const t = { ...f, account_id: accountId, position_id: String(p.id), source: 'ea', status: 'open',
      commission_est: this.commissionEstimate(accountId, f), sl_current: num(p.sl), tp_current: num(p.tp),
      timeframe: entryTimeframe(p), chart_timeframes: JSON.stringify(p.chart_timeframes || []),
      planned_risk_pct: rec.perTrade, context: 'pending', created_at: now, updated_at: now };
    Object.assign(t, derive(t));
    const id = this.store.insertTrade(t);
    if (p.sl || p.tp) this.store.run('INSERT OR IGNORE INTO sltp_changes(trade_id,time,sl,tp) VALUES(?,?,?,?)', [id, t.open_time || now, num(p.sl), num(p.tp)]);
    this.assignDecision(id);
    const after = this.store.trade(id);
    return { id, notify: after.context === 'pending' ? 'opened' : null };
  }

  onUpdate(accountId, p) {
    let t = this.store.tradeByPosition(accountId, p.id);
    if (!t) { this.onOpen(accountId, p); t = this.store.tradeByPosition(accountId, p.id); }
    const patch = {};
    if (p.time && (p.sl !== undefined || p.tp !== undefined)) {
      this.store.run('INSERT OR IGNORE INTO sltp_changes(trade_id,time,sl,tp) VALUES(?,?,?,?)', [t.id, num(p.time), num(p.sl), num(p.tp)]);
    }
    if (num(p.sl_initial) && !t.sl_initial) {
      patch.sl_initial = num(p.sl_initial);
      if (num(p.risk_money) != null) patch.risk_money = num(p.risk_money);
    }
    if (num(p.tp_initial) && !t.tp_initial) patch.tp_initial = num(p.tp_initial);
    // Out-of-order updates after a close must not overwrite final SL/TP or shrink MAE/MFE.
    if (t.status !== 'closed') {
      if (p.sl !== undefined) patch.sl_current = num(p.sl);
      if (p.tp !== undefined) patch.tp_current = num(p.tp);
    }
    const mae = num(p.mae_price), mfe = num(p.mfe_price);
    const short = t.direction === 'short';
    if (mae != null && (t.mae_price == null || (short ? mae > t.mae_price : mae < t.mae_price))) patch.mae_price = mae;
    if (mfe != null && (t.mfe_price == null || (short ? mfe < t.mfe_price : mfe > t.mfe_price))) patch.mfe_price = mfe;
    if (!Object.keys(patch).length) return { id: t.id };
    this.store.updateTrade(t.id, { ...patch, ...derive({ ...t, ...patch }) });
    return { id: t.id };
  }

  onDeal(accountId, p) {
    let t = this.store.tradeByPosition(accountId, p.id);
    if (!t) { this.onOpen(accountId, p); t = this.store.tradeByPosition(accountId, p.id); }
    if (p.deal) this.insertDeal(t.id, p.deal);
    if (p.deal && (p.deal.entry === 'out' || p.deal.entry === 'out_by' || p.deal.entry === 'inout')) this.store.updateTrade(t.id, { partials: 1 });
    return { id: t.id };
  }

  insertDeal(tradeId, d) {
    this.store.run(`INSERT OR IGNORE INTO deals(trade_id,ticket,time,entry,volume,price,profit,commission,swap,fee,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [tradeId, String(d.ticket), num(d.time), d.entry || null, num(d.volume), num(d.price), num(d.profit), num(d.commission), num(d.swap), num(d.fee), d.reason || null]);
  }

  onClose(accountId, p) {
    let t = this.store.tradeByPosition(accountId, p.id);
    let isNew = false;
    if (!t) {
      // Close without a recorded open (e.g. the app was installed mid-trade): build the trade from the summary.
      const now = Date.now();
      const f = this.baseFields(p);
      const id = this.store.insertTrade({ ...f, account_id: accountId, position_id: String(p.id), source: 'ea', status: 'open',
        timeframe: entryTimeframe(p), chart_timeframes: JSON.stringify(p.chart_timeframes || []),
        planned_risk_pct: this.recommendation().perTrade, context: 'pending', created_at: now, updated_at: now });
      this.assignDecision(id);
      t = this.store.trade(id); isNew = true;
    }
    for (const d of p.deals || []) this.insertDeal(t.id, d);
    const outs = (p.deals || []).filter(d => d.entry === 'out' || d.entry === 'out_by' || d.entry === 'inout');
    const f = this.baseFields(p);
    // A close can arrive twice (the bridge re-reports after a restart, or two bridges ran at once): the second
    // one refreshes the figures but keeps a held-to-plan result already received and doesn't prompt again.
    const again = t.status === 'closed';
    const manual = exitTypeFromReason(p.exit_reason) === 'manual';
    const patch = { status: 'closed', close_time: num(p.close_time), exit_price: num(p.exit_price),
      gross_pnl: num(p.gross_profit), commission: num(p.commission), swap: num(p.swap), fee: num(p.fee),
      exit_type: exitTypeFromReason(p.exit_reason), partials: outs.length > 1 ? 1 : t.partials,
      held_status: again && manual && t.held_status ? t.held_status : manual ? (p.held_tracking ? 'tracking' : 'na') : null };
    // fill raw fields the open event did not have; never overwrite what is known
    for (const k of ['entry_price', 'requested_price', 'sl_initial', 'tp_initial', 'risk_money', 'balance_at_entry', 'volume', 'open_time',
      'digits', 'point', 'tick_size', 'tick_value', 'spread_points']) if (t[k] == null && f[k] != null) patch[k] = f[k];
    const short = (t.direction || f.direction) === 'short';
    if (f.mae_price != null && (t.mae_price == null || (short ? f.mae_price > t.mae_price : f.mae_price < t.mae_price))) patch.mae_price = f.mae_price;
    if (f.mfe_price != null && (t.mfe_price == null || (short ? f.mfe_price < t.mfe_price : f.mfe_price > t.mfe_price))) patch.mfe_price = f.mfe_price;
    Object.assign(patch, widenByFills({ ...t, ...patch }, outs.map(d => d.price)));   // partial closes included
    if (p.volume_total) patch.volume = num(p.volume_total);
    const scaled = this.scaledRisk(t, { ...t, ...patch }, p.deals || [], num(p.risk_money) ?? t.risk_money);
    if (scaled != null) patch.risk_money = scaled;
    const merged = { ...t, ...patch };
    this.store.updateTrade(t.id, { ...patch, ...derive(merged) });
    return { id: t.id, notify: again ? null : 'closed', isNew };
  }

  // One position added to over time (netting accounts): the risk recorded at the open covers the first fill only.
  // Total risk = the first fill's risk (as the EA reports it) scaled by each entry's distance to the stop in force
  // when it filled. Always from the EA's figure, so a re-sent close event gives the same result.
  scaledRisk(t, merged, deals, firstRisk) {
    const ins = deals.filter(d => d.entry === 'in' && num(d.volume) > 0 && num(d.price) != null).sort((a, b) => num(a.time) - num(b.time));
    if (ins.length < 2 || !(firstRisk > 0) || !(merged.sl_initial > 0)) return null;
    const changes = this.store.all('SELECT time, sl FROM sltp_changes WHERE trade_id=? AND sl > 0 ORDER BY time', [t.id]);
    const stopAt = time => { let sl = merged.sl_initial; for (const c of changes) { if (c.time <= time) sl = c.sl; else break; } return sl; };
    const dist = d => Math.abs(num(d.price) - stopAt(num(d.time))) * num(d.volume);
    const first = dist(ins[0]);
    if (!(first > 0)) return null;
    return firstRisk * ins.reduce((a, d) => a + dist(d), 0) / first;
  }

  onHeld(accountId, p) {
    const t = this.store.tradeByPosition(accountId, p.id);
    if (!t) return { id: null };
    const patch = { held_status: p.status, held_price: num(p.price), held_time: num(p.time) };
    this.store.updateTrade(t.id, { ...patch, ...derive({ ...t, ...patch }) });
    return { id: t.id };
  }

  // ---------- user context ----------
  // Context from the entry prompt applies to every fill in the decision.
  saveEntryContext({ tradeIds, setupTagId, tagIds, timeframe, notes, fundamental, confidence, hr, hrv, screenshots = [] }) {
    this.store.tx(() => {
      for (const id of tradeIds) {
        this.store.updateTrade(id, { setup_tag_id: setupTagId ?? null, timeframe: timeframe || null, notes: notes || null,
          fundamental: fundamental || null, confidence: confidenceScore(confidence), hr: num(hr), hrv: num(hrv), context: 'complete' });
        this.store.setTradeTags(id, tagIds);
        for (const file of screenshots) this.store.addScreenshot(id, file, 'entry');
      }
    });
    this.hooks.onChange?.();
  }

  saveExitContext({ tradeIds, exitNotes, ruleBreakIds = [], screenshots = [] }) {
    this.store.tx(() => {
      for (const id of tradeIds) {
        this.store.updateTrade(id, { exit_notes: exitNotes || null, rules_followed: ruleBreakIds.length ? 0 : 1, exit_reviewed: 1 });
        this.store.setRuleBreaks(id, ruleBreakIds);
        for (const file of screenshots) this.store.addScreenshot(id, file, 'exit');
      }
    });
    this.hooks.onChange?.();
  }

  // Original stop entered by hand (imported trades whose report had no stop on the opening order).
  // Applies to this fill only; risk and R are recomputed from it.
  setOriginalStop(t, value) {
    // empty clears the stop; anything else must be a price (a comma decimal such as 1,0850 is accepted)
    const text = value == null ? '' : String(value).trim().replace(',', '.');
    const sl = text === '' ? null : num(text);
    if (text !== '' && !(sl > 0)) throw new Error(`"${value}" is not a price. Enter the stop like 1.0850.`);
    if (sl != null && t.entry_price != null && (t.entry_price - sl) * (t.direction === 'long' ? 1 : -1) <= 0) {
      throw new Error('The original stop must be on the losing side of the entry price.');
    }
    const risk = sl == null ? null
      : (num(t.tick_size) && num(t.tick_value) && num(t.volume)) ? Math.abs(t.entry_price - sl) / t.tick_size * t.tick_value * t.volume
        : riskFromPnl(t.entry_price, sl, t.exit_price, t.gross_pnl);
    const patch = { sl_initial: sl, risk_money: risk };
    this.store.updateTrade(t.id, { ...patch, ...derive({ ...t, ...patch }) });
  }

  // Edit from the review panel. `applyToDecision` mirrors context edits to sibling fills.
  editTrade(id, patch, { applyToDecision = true } = {}) {
    const allowed = ['setup_tag_id', 'timeframe', 'notes', 'exit_notes', 'fundamental', 'confidence', 'hr', 'hrv', 'market', 'rules_followed', 'context', 'archived'];
    const t = this.store.trade(id);
    if (!t) throw new Error(`No trade with id ${id}.`);
    if ('confidence' in patch) patch = { ...patch, confidence: confidenceScore(patch.confidence) };
    let archiveStamp = null;
    if ('archived' in patch) {
      const wantArchived = !!patch.archived;
      if (wantArchived) {
        const check = validateArchiveRequest(t, patch.archiveGuard);
        if (!check.ok) throw new Error(check.error);
        archiveStamp = check.stamp;
      }
      patch = { ...patch, archived: wantArchived ? 1 : 0 };
    }
    const ids = applyToDecision && t.decision_id ? this.store.decisionTrades(t.decision_id).map(x => x.id) : [id];
    this.store.tx(() => {
      if ('sl_initial' in patch) this.setOriginalStop(t, patch.sl_initial);
      for (const tid of ids) {
        const p = {};
        for (const k of allowed) if (k in patch) p[k] = patch[k];
        if (archiveStamp) {
          const cur = tid === t.id ? t : this.store.trade(tid);
          const existing = String(p.exit_notes ?? cur?.exit_notes ?? '').trim();
          p.exit_notes = existing ? `${existing}\n${archiveStamp}` : archiveStamp;
        }
        if (Object.keys(p).length) this.store.updateTrade(tid, p);
        if (patch.tag_ids) this.store.setTradeTags(tid, patch.tag_ids);
        if (patch.rule_break_ids) {
          this.store.setRuleBreaks(tid, patch.rule_break_ids);
          if (!('rules_followed' in patch)) this.store.updateTrade(tid, { rules_followed: patch.rule_break_ids.length ? 0 : 1 });
        }
      }
    });
    this.invalidate();
    this.hooks.onChange?.();
  }
}
