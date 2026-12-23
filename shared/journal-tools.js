// Read-only journal tools for AI analysis (spec 2.6). One definition serves both the Claude desktop
// connector (MCP) and the built-in Ask AI panel, so both see exactly the same figures.
// Every statistic carries its sample size and confidence range; figures come from shared/stats.js,
// the same code the app's screens use.
import { summarize, slices, rolling, sizing, recentVsExpected, orderTests, monteCarlo, mean, quantile, bootMeanCI, sum, riskAdjusted } from './stats.js';
import { buildDecisions, decisionOutcomes, ideasByAccount, decisionRisk, riskOf, stopsToR, concurrency, keepLastDecisions, sizingTrades } from './decisions.js';
import { SESSION_IDS, SESSION_LABEL, SESSION_HELP, sessionId, passesClock } from './sessions.js';
import { COMPARE_MODES, compareBy, headToHead } from './compare.js';
import { exposureLegs } from './symbols.js';
import { flipPlanNow, flipProgress, flipOdds, bandRisk } from './flip.js';
import { coilMatchesForIdeas } from './coils.js';
import { regimeLabelsForIdeas } from './regime.js';
import { costSummary, sharedPairs, sameIdeas, byStopSize, bySymbol } from './costs.js';
import { countedTrades, isArchived } from './journal-read.js';
import { periodReturns, periodSummary, tradeFrequency, growthRates, projectGrowth, accountPeriodReturns } from './growth.js';
import { analysePatterns, analyseOptional, CONF_BAND_LABEL } from './patterns.js';
import { riskOfRuin, defaultHorizon } from './ruin.js';
export { AI_RULES, TOOL_DEFS, SCREENSHOT_TOOL, toolDefs } from './tool-defs.js';
import { matchAlerts, setupsOf, alertStats, typicalTarget, commissionRatios, whatIfStops, stopsToCommR, takenR, isMissedReason, countedAlerts, SCANNERS, scannerOf, scannerOn } from './alerts.js';

const r3 = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v === Infinity ? 'infinite' : null);
// the closed decisions sizing uses: since the sizing date (settings.sizingFrom), else all
const sizedDecs = j => decisionOutcomes(sizingTrades(j.trades.filter(t => t.status === 'closed'), j.settings));
const iso = ms => (ms ? new Date(ms).toISOString().replace('.000Z', 'Z') : null);
const ci = (lo, hi) => (Number.isFinite(lo) && Number.isFinite(hi) ? [r3(lo), r3(hi)] : null);

// ---------- filters ----------
const lc = s => String(s ?? '').trim().toLowerCase();

function applyFilters(j, f = {}) {
  f = f || {};
  const tagIds = (kind, names) => (names || []).map(n => j.tags.find(t => t.kind === kind && lc(t.name) === lc(n))?.id ?? -1);
  const acctIds = (f.accounts || []).map(n => j.accounts.find(a => lc(a.name) === lc(n) || lc(a.login) === lc(n) || lc(`${a.broker || ''} ${a.login}`).includes(lc(n)))?.id ?? -1);
  const setupIds = tagIds('setup', f.setups), confIds = tagIds('confirmation', f.confirmations);
  const parseDate = (s, end) => {
    if (!s) return null;
    const ms = Date.parse(s + (end ? 'T23:59:59.999' : 'T00:00:00'));
    return Number.isFinite(ms) ? ms : null;
  };
  const from = parseDate(f.from, false), to = parseDate(f.to, true);
  const clock = { sessions: (f.sessions || []).map(sessionId).filter(Boolean), hourFrom: f.hour_from ?? '', hourTo: f.hour_to ?? '' };
  const out = j.trades.filter(t =>
    (!acctIds.length || acctIds.includes(t.account_id)) &&
    (!f.markets?.length || f.markets.some(m => lc(m) === lc(t.market))) &&
    (!f.symbols?.length || f.symbols.some(s => lc(s) === lc(t.symbol_norm) || lc(s) === lc(t.symbol))) &&
    (!setupIds.length || setupIds.includes(t.setup_tag_id)) &&
    (!confIds.length || confIds.every(id => t.tag_ids.includes(id))) &&
    (!f.timeframes?.length || f.timeframes.some(x => lc(x) === lc(t.timeframe))) &&
    (from == null || t.open_time >= from) && (to == null || t.open_time <= to) &&
    passesClock(t.open_time, clock));
  return keepLastDecisions(out, f.last_n_decisions);
}

const describeFilter = f => (f && Object.keys(f).length ? f : 'none: all accounts and markets combined');
const acctName = (j, id) => { const a = j.accounts.find(x => x.id === id); return a ? a.name || `${(a.broker || '').split(' ')[0] || 'Account'} ${a.login}` : '?'; };
// Accounts archived in Settings (no longer in use) and whether their trades count, for the summary.
function archivedNote(j) {
  const gone = j.accounts.filter(isArchived);
  if (!gone.length) return {};
  const counted = j.settings.archivedInStats !== false;
  return { archived_accounts: { accounts: gone.map(a => acctName(j, a.id)), fills: j.trades.filter(t => gone.some(a => a.id === t.account_id)).length,
    counted_in_statistics: counted, note: counted ? 'No longer in use; their trades still count in every statistic.' : 'No longer in use; left out of every statistic (Settings: Count archived accounts in the statistics is off).' } };
}
const tagName = (j, id) => j.tags.find(t => t.id === id)?.name ?? '?';

function sliceOut(rows, minN, label = k => k) {
  return rows.map(r => ({ group: label(r.key), n: r.n, expectancy_r: r3(r.exp), ci95_r: ci(r.lo, r.hi), insufficient: r.n < minN }));
}

function summaryOf(rs, minN) {
  const s = summarize(rs);
  return {
    decisions: s.n, wins: s.wins, losses: s.losses, min_sample: minN, insufficient: s.n < minN,
    win_rate_pct: r3(s.winRate), win_rate_ci95_pct: ci(s.winLo, s.winHi),
    expectancy_r: r3(s.exp), expectancy_ci95_r: ci(s.expLo, s.expHi),
    verdict: { confirmed: 'edge confirmed (whole 95% range above zero)', unclear: 'not yet distinguishable from zero', negative: 'negative edge (whole 95% range below zero)', none: 'not enough trades' }[s.verdict],
    avg_win_r: r3(s.avgWin), avg_loss_r: r3(s.avgLoss), payoff_ratio: r3(s.payoff), profit_factor: r3(s.pf),
    net_r: r3(s.netR), std_dev_r: r3(s.sd), sqn_100: r3(s.sqn),
    max_drawdown_r: r3(s.maxDD), current_drawdown_r: r3(s.curDD), longest_win_streak: s.maxWin, longest_loss_streak: s.maxLoss,
    decisions_needed_to_confirm: Number.isFinite(s.needed) ? s.needed : null, more_needed: Number.isFinite(s.needed) ? s.more : null,
  };
}

// ---------- tool definitions ----------
export function runTool(journal, name, input = {}, opts = {}) {
  // archived accounts' trades leave every statistic when Settings says so (as in the app); journal.trades keeps them.
  // A scanner's alerts from while it was turned off are left out too.
  const j = { ...journal, trades: countedTrades(journal.trades, journal.accounts, journal.settings), alerts: countedAlerts(journal.alerts, journal.settings) },
    S = j.settings, minN = S.minSample;
  const filters = input?.filters || {};
  const notesOn = !!opts.shareNotes;

  switch (name) {
    case 'get_summary_stats': {
      const ft = applyFilters(j, filters);
      const closed = ft.filter(t => t.status === 'closed');
      const decs = buildDecisions(closed.filter(t => t.r_multiple != null));
      const times = decs.map(d => d.open_time);
      return {
        filters: describeFilter(filters), counted_by: 'trade decision',
        ...summaryOf(decs.map(d => d.r), minN),
        fills_with_r: closed.filter(t => t.r_multiple != null).length,
        closed_without_r: closed.filter(t => t.r_multiple == null).length,
        open_trades: ft.filter(t => t.status === 'open').length,
        incomplete_context: ft.filter(t => t.context === 'pending').length,
        imported_without_context: ft.filter(t => t.context === 'none').length,
        first_decision: iso(times[0]), last_decision: iso(times[times.length - 1]),
        ...archivedNote(journal),
        risk_adjusted: (() => {
          const ra = riskAdjusted(decs.map(d => d.r), { firstTime: times[0], lastTime: times[times.length - 1], times: decs.map(d => d.close_time || d.open_time) });
          return {
            unit: 'per trade decision, in R; 95% bootstrap ranges',
            sharpe_per_trade: r3(ra.sharpe), sharpe_ci95: ci(...(ra.ranges.sharpe || [])),
            sharpe_annualised: r3(ra.sharpeAnnual), sharpe_annualised_ci95: ci(...(ra.ranges.sharpeAnnual || [])),
            sortino_per_trade: r3(ra.sortino), sortino_ci95: ci(...(ra.ranges.sortino || [])),
            sortino_annualised: r3(ra.sortinoAnnual), sortino_annualised_ci95: ci(...(ra.ranges.sortinoAnnual || [])),
            decisions_per_year: r3(ra.perYear),
            annualising_note: 'standard daily method: R summed per trading day (by close date), daily mean / sd (or downside deviation) × √252; needs 30+ days and 20+ decisions', trading_days: ra.tradingDays,
            calmar: Number.isFinite(ra.calmar) ? r3(ra.calmar) : 'needs 3+ months of history', calmar_ci95: ci(...(ra.ranges.calmar || [])), net_r_per_year: r3(ra.netRPerYear),
            sqn_100: r3(ra.sqn), sqn_ci95: ci(...(ra.ranges.sqn || [])), sqn_full_sample: r3(ra.sqnFull), sqn_rating_van_tharp: ra.sqnRating,
          };
        })(),
      };
    }

    case 'list_trades': {
      const limit = Math.min(200, Math.max(1, input.limit || 40));
      let ft = applyFilters(j, filters);
      if (input.status === 'closed') ft = ft.filter(t => t.status === 'closed');
      if (input.status === 'open') ft = ft.filter(t => t.status === 'open');
      const rows = [...ft].sort((a, b) => (b.open_time ?? 0) - (a.open_time ?? 0) || b.id - a.id).slice(0, limit).map(t => ({
        id: t.id, decision_id: t.decision_id, account: acctName(j, t.account_id), symbol: t.symbol_norm, market: t.market, direction: t.direction,
        opened: iso(t.open_time), closed: iso(t.close_time), status: t.status, exit_type: t.exit_type,
        r: r3(t.r_multiple), net_pnl: r3(t.net_pnl), currency: t.account_currency, risk_pct: r3(t.risk_pct), planned_risk_pct: r3(t.planned_risk_pct),
        mae_in_stops: r3(t.mae_r), mfe_in_stops: r3(t.mfe_r), held_to_plan_r: r3(t.held_r),
        setup: t.setup, timeframe: t.timeframe, confirmations: t.tag_ids.map(id => tagName(j, id)), confidence_1_to_10: t.confidence ?? null,
        rules_followed: t.rules_followed == null ? null : !!t.rules_followed, rules_broken: t.rule_break_ids.map(id => tagName(j, id)),
        context: t.context, screenshots: t.screenshots.length,
        ...(notesOn && t.notes ? { notes: t.notes.slice(0, 240) } : {}),
      }));
      return { filters: describeFilter(filters), total_matching: ft.length, returned: rows.length, notes_shared: notesOn, trades: rows };
    }

    case 'get_trade': {
      const t = journal.trades.find(x => x.id === input.trade_id);
      if (!t) return { error: `No trade with id ${input.trade_id}` };
      const ex = opts.extras ? opts.extras(t.id) : {};
      const siblings = t.decision_id ? journal.trades.filter(x => x.decision_id === t.decision_id && x.id !== t.id) : [];
      return {
        id: t.id, decision_id: t.decision_id, account: acctName(j, t.account_id), broker: t.account_broker, source: t.source,
        symbol: t.symbol, symbol_normalised: t.symbol_norm, market: t.market, direction: t.direction, volume: t.volume, status: t.status,
        opened: iso(t.open_time), closed: iso(t.close_time),
        requested_price: t.requested_price, entry_price: t.entry_price, exit_price: t.exit_price, exit_type: t.exit_type, partial_closes: !!t.partials,
        initial_stop: t.sl_initial, initial_target: t.tp_initial, stop_target_changes: ex.sltp,
        balance_at_entry: t.balance_at_entry, risk_to_stop: r3(t.risk_money), risk_incl_commission: r3(riskOf(t)),
        commission_estimated: t.status !== 'closed' && t.commission_est != null, risk_pct: r3(t.risk_pct), planned_risk_pct: r3(t.planned_risk_pct), planned_risk_money: t.planned_risk_money ?? null, planned_risk_from: t.planned_risk_source !== 'account' ? 'recommendation at entry' : t.planned_risk_band ? `account flip plan: band ${t.planned_risk_band.index + 1} of ${t.planned_risk_band.of} (from a balance of ${t.planned_risk_band.from}), picked by the balance at entry` : t.planned_risk_money != null ? 'account plan: fixed amount per trade (commission included), shown as a % of the balance at entry' : 'account plan',
        gross_pnl: t.gross_pnl, commission: t.commission, swap: t.swap, net_pnl: r3(t.net_pnl), currency: t.account_currency, r: r3(t.r_multiple),
        spread_points: t.spread_points, slippage_pips: r3(t.slippage_pips), slippage_r: r3(t.slippage_r),
        mae_in_stops: r3(t.mae_r), mfe_in_stops: r3(t.mfe_r), held_to_plan: t.exit_type === 'manual' ? { status: t.held_status, r: r3(t.held_r) } : 'not a manual exit',
        setup: t.setup, timeframe: t.timeframe, confirmations: t.tag_ids.map(id => tagName(j, id)),
        rules_followed: t.rules_followed == null ? 'not reviewed' : !!t.rules_followed, rules_broken: t.rule_break_ids.map(id => tagName(j, id)),
        confidence_1_to_10: t.confidence ?? null, fundamental_alignment: t.fundamental, hr: t.hr, hrv: t.hrv, context: t.context,
        screenshots: t.screenshots.map((s, i) => ({ index: i, phase: s.phase })),
        notes: notesOn ? t.notes : 'not shared (turned off in Ledger settings)', exit_notes: notesOn ? t.exit_notes : undefined,
        same_decision_on_other_accounts: siblings.map(x => ({ id: x.id, account: acctName(j, x.account_id), status: x.status, r: r3(x.r_multiple) })),
        deals: ex.deals,
      };
    }

    case 'get_edge_verification': {
      const ft = applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null);
      const decs = buildDecisions(ft);
      const rs = decs.map(d => d.r);
      const ctx = decs.filter(d => d.context === 'complete');
      const coils = coilMatchesForIdeas(decs, j.coils || [], j.alerts || []);
      const regs = regimeLabelsForIdeas(decs, { events: j.events || [], alerts: j.alerts || [], coverage: j.calendarCoverage });
      const coilKey = d => { const c = coils.get(d.key); return c?.kind === 'logged' ? 'COIL (logged)' : c?.kind === 'inferred' ? null : 'Non-COIL'; };
      const cbKey = d => { const v = regs.get(d.key)?.cbWeek; return v === true ? 'CB week' : v === false ? 'Non-CB week' : 'unknown'; };
      const burstKey = d => (regs.get(d.key)?.alertBurst?.active ? 'Burst' : 'Normal');
      return {
        filters: describeFilter(filters), counted_by: 'trade decision',
        ...summaryOf(rs, minN),
        rolling_expectancy: rolling(rs).map(r => ({ last_n: r.w, available: r.available, expectancy_r: r3(r.exp), ci95_r: ci(r.lo, r.hi) })),
        tag_slices_note: `Setup, timeframe and confirmation slices use the ${ctx.length} decisions with context; ${decs.length - ctx.length} imported or incomplete decisions are excluded from them.`,
        by_setup: sliceOut(slices(ctx, d => d.setup, d => d.r, { minN }), minN),
        by_timeframe: sliceOut(slices(ctx, d => d.timeframe, d => d.r, { minN }), minN),
        by_confirmation: sliceOut(slices(ctx, d => d.tag_ids, d => d.r, { minN }), minN, k => tagName(j, k)),
        by_instrument: sliceOut(slices(decs, d => d.symbol, d => d.r, { minN }), minN),
        by_account_fills: sliceOut(slices(ft, t => t.account_id, t => t.r_multiple, { minN }), minN, k => acctName(j, k)),
        by_market: sliceOut(slices(decs, d => d.market, d => d.r, { minN }), minN),
        by_coil: sliceOut(slices(decs, coilKey, d => d.r, { minN }), minN),
        by_event_proximity: sliceOut(slices(decs, d => regs.get(d.key)?.eventProximity || 'unknown', d => d.r, { minN }), minN),
        by_cb_week: sliceOut(slices(decs, cbKey, d => d.r, { minN }), minN),
        by_alert_burst: sliceOut(slices(decs, burstKey, d => d.r, { minN }), minN),
        by_pdh_room: sliceOut(slices(decs, d => regs.get(d.key)?.pdhRoomBucket || 'unknown', d => d.r, { minN }), minN),
        by_decision_latency: sliceOut(slices(decs, d => regs.get(d.key)?.decisionLatencyBucket || 'unknown', d => d.r, { minN }), minN),
        multiple_comparisons_warning: 'With many slices some will differ by chance alone. Treat a slice as different only if its 95% range is clearly separated and n is at least min_sample. The auto-label set (coil, event proximity, CB week, alert burst, PDH room, latency) is pre-registered.',
      };
    }

    case 'get_variance_check': {
      const ft = applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null);
      const rs = buildDecisions(ft).map(d => d.r);
      const K = S.recentK;
      const norm = recentVsExpected(rs, K);
      const ord = orderTests(rs);
      const allRs = sizedDecs(j).map(d => d.r);
      const rec = sizing(allRs, { N: S.N, testSize: S.testSize });
      const mc = monteCarlo(rs, { riskPct: rec.perTrade, trades: 100, sims: 1000 });
      return {
        filters: describeFilter(filters), counted_by: 'trade decision', decisions: rs.length,
        recent_window: norm ? {
          k: K, built_from_earlier_decisions: norm.baseN, actual_cumulative_r: r3(norm.actual[K]), percentile: r3(norm.pct),
          expected_median_r: r3(norm.p50[K]), expected_90pct_range_r: [r3(norm.p5[K]), r3(norm.p95[K])], expected_50pct_range_r: [r3(norm.p25[K]), r3(norm.p75[K])],
          verdict: { below: 'below the expected range (worse than 95% of expected outcomes): recent performance is unusually poor relative to the prior distribution and warrants investigation for possible edge decay, execution deterioration, or a change in market conditions', above: 'above the expected range (better than 95%): do not raise size on a hot streak', normal: 'within the expected range: consistent with chance' }[norm.verdict],
        } : `needs at least ${K + 20} decisions (has ${rs.length})`,
        order_tests: ord ? {
          note: 'Compared with 2,000 reshuffled versions of the full history. Above the 95th percentile: losses are clustering unusually strongly relative to the prior trade distribution. This is a warning signal for possible edge decay or execution deterioration, not proof of either.',
          max_drawdown_r: r3(ord.maxDD), max_drawdown_percentile: r3(ord.ddPct), expected_max_drawdown_5_95_r: [r3(ord.dd5), r3(ord.dd95)],
          current_drawdown_r: r3(ord.curDD), current_drawdown_percentile: r3(ord.curPct),
          longest_losing_streak: ord.maxLoss, streak_percentile: r3(ord.stPct), expected_streak_5_95: [r3(ord.st5), r3(ord.st95)],
        } : 'needs at least 20 decisions',
        monte_carlo: mc ? {
          risk_per_trade_pct: r3(rec.perTrade), trades_per_run: 100, runs: 1000,
          probability_of_profit_pct: r3(mc.probProfit), median_return_pct: r3((mc.median / mc.capital - 1) * 100),
          return_5_95_pct: [r3((mc.p5 / mc.capital - 1) * 100), r3((mc.p95 / mc.capital - 1) * 100)],
          max_drawdown_median_pct: r3(mc.ddMedian * 100), max_drawdown_95th_pct: r3(mc.dd95 * 100), max_drawdown_worst_pct: r3(mc.ddWorst * 100),
          return_over_drawdown_median_and_90pct: [r3(mc.retDD[1]), [r3(mc.retDD[0]), r3(mc.retDD[2])]], runs_ending_at_loss_pct: r3(mc.pLoss),
        } : 'needs at least 5 decisions',
      };
    }

    case 'get_returns': {
      const ft = applyFilters(j, filters);
      const closed = ft.filter(t => t.status === 'closed');
      const decs = buildDecisions(closed.filter(t => t.r_multiple != null));
      const rs = decs.map(d => d.r);
      const rec = sizing(sizedDecs(j).map(d => d.r), { N: S.N, testSize: S.testSize });
      const riskPct = Number(input.risk_pct) > 0 ? Number(input.risk_pct) : rec.perTrade;
      const endMs = filters.to ? Date.parse(filters.to + 'T23:59:59.999') : null;
      const freq = tradeFrequency(decs, { until: Number.isFinite(endMs) ? endMs : null });
      const givenPace = Number(input.decisions_per_week) > 0;
      const perWeek = givenPace ? Number(input.decisions_per_week) : freq.perWeek;
      const rateWeeks = givenPace ? null : freq.weeks;
      const period = ['week', 'month', 'year'].includes(input.period) ? input.period : 'month';
      const rows = periodReturns(decs, { riskPct, period });
      const sum = periodSummary(rows, { minN });
      const gr = growthRates(rs, { riskPct, perWeek, rateWeeks });
      const proj = projectGrowth(rs, { riskPct, perWeek, rateWeeks });
      const g = (k, d) => ({ value_pct: r3(gr[k]), ci95_pct: ci(...gr.ranges[k]) });
      return {
        filters: describeFilter(filters), counted_by: 'trade decision', decisions: rs.length, min_sample: minN, insufficient: rs.length < minN,
        risk_per_trade_pct: r3(riskPct), risk_source: Number(input.risk_pct) > 0 ? 'given' : (rec.confirmed ? 'recommended' : 'test size: edge not confirmed'),
        pace: { decisions_per_week: r3(perWeek), source: givenPace ? 'given' : 'history', history_per_week: r3(freq.perWeek),
          history_ci95: ci(...freq.range), history_weeks: r3(freq.weeks) },
        growth: gr ? {
          per_decision: g('perTrade'), per_week: g('week'), per_month: g('month'), per_year_cagr: g('year'),
          time_to_double_weeks: Number.isFinite(gr.doubleWeeks) ? r3(gr.doubleWeeks) : 'never at this edge',
          share_of_plausible_edges_growing_over_a_year_pct: r3(gr.pGrowth),
        } : 'needs 2+ decisions and a pace above zero',
        projection: proj ? {
          simulated_years: proj.sims, edge_redrawn_each_run: proj.edgeUncertainty,
          horizons: proj.horizons.map(h => ({ after: h.label, median_pct: r3(h.p50), middle50_pct: ci(h.p25, h.p75), middle90_pct: ci(h.p5, h.p95), chance_up_pct: r3(h.up) })),
          chance_to_double_within_a_year_pct: r3(proj.pDouble), chance_down_over_10pct_at_a_year_pct: r3(proj.pDown10),
        } : 'needs 5+ decisions',
        actual: {
          period, periods: rows.length, positive: sum.up, positive_ci95_pct: ci(...sum.upRange),
          average_pct: sum.insufficient ? `not enough data (${rows.length} of ${minN} ${period}s)` : r3(sum.mean),
          average_ci95_pct: sum.insufficient ? null : ci(...sum.meanRange),
          best: sum.best && { [period]: sum.best.key, return_pct: r3(sum.best.pct) }, worst: sum.worst && { [period]: sum.worst.key, return_pct: r3(sum.worst.pct) },
          rows: rows.slice(-24).map(r => ({ [period]: r.key, decisions: r.n, net_r: r3(r.sumR), return_pct: r3(r.pct) })),
        },
        per_account_real: accountPeriodReturns(closed, { period: period === 'year' ? 'month' : period }).slice(0, 12).map(r => ({
          period: r.key, accounts: Object.entries(r.byAccount).map(([id, x]) => ({ account: acctName(j, Number(id)), trades: x.n, pnl: r3(x.pnl), return_pct: x.pct == null ? null : r3(x.pct) })),
        })),
        note: 'Actual returns are certain. Growth rates and the projection are inference: they assume the future resembles these decisions; the projection redraws the edge in every run, so with few decisions its ranges are wide. Dollar P/L is per account only.',
      };
    }

    case 'get_risk_of_ruin': {
      const decs = buildDecisions(applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null));
      const rs = decs.map(d => d.r);
      const rec = sizing(sizedDecs(j).map(d => d.r), { N: S.N, testSize: S.testSize });
      const riskPct = Number(input.risk_pct) > 0 ? Number(input.risk_pct) : rec.perTrade;
      const ruinPct = Number(input.ruin_pct) > 0 && Number(input.ruin_pct) < 100 ? Number(input.ruin_pct) : S.ruinPct;
      const endMs = filters.to ? Date.parse(filters.to + 'T23:59:59.999') : null;
      const freq = tradeFrequency(decs, { until: Number.isFinite(endMs) ? endMs : null });
      const givenH = Number(input.horizon_decisions) >= 1;
      const horizon = givenH ? Math.min(5000, Math.round(Number(input.horizon_decisions))) : defaultHorizon(freq.perWeek);
      const res = riskOfRuin(rs, { riskPct, ruinPct, horizon });
      if (!res) return { filters: describeFilter(filters), decisions: rs.length, error: 'needs at least 5 closed decisions with R' };
      const c90 = x => ({ chance_pct: r3(x.p), ci90_pct: ci(...x.range) });
      const dd = x => ({ fall_pct: r3(x.value), ci90_pct: ci(...x.range) });
      const dec = v => (Number.isFinite(v) ? Math.round(v) : 'never at this edge');
      return {
        filters: describeFilter(filters), counted_by: 'trade decision', decisions: rs.length, min_sample: minN, insufficient: rs.length < minN,
        risk_per_trade_pct: r3(riskPct), risk_source: Number(input.risk_pct) > 0 ? 'given' : (rec.confirmed ? 'recommended' : 'test size: edge not confirmed'),
        ruin_level_pct_below_todays_balance: r3(ruinPct),
        horizon_decisions: horizon, horizon_source: givenH ? 'given' : (freq.perWeek > 0 ? `one year at the history's pace of ${r3(freq.perWeek)} decisions a week` : 'default 250'),
        risk_of_ruin: {
          within_horizon: c90(res.ruin), long_run_at_most: c90(res.ever),
          plausible_edges_shrinking_the_account_at_this_risk_pct: r3(res.ever.shrinking),
          full_stop_outs_in_a_row_to_ruin: res.stopOuts,
        },
        deepest_drawdown_within_horizon: { median: dd(res.maxDD.median), one_in_4_deeper_than: dd(res.maxDD.p75), one_in_20_deeper_than: dd(res.maxDD.p95), one_in_100_deeper_than: dd(res.maxDD.p99) },
        history_replayed_at_this_risk_max_drawdown_pct: r3(res.historyMaxDD),
        by_depth: res.rows.map(x => ({
          fall_pct: x.level, drawdown_from_a_high: c90(x.fromHigh), below_todays_balance: c90(x.belowStart),
          full_stop_outs_in_a_row: x.stopOuts, gain_to_recover_pct: r3(x.gainToRecover),
          decisions_to_recover_at_average_growth: dec(x.recoverDecisions), decisions_to_recover_ci90: [dec(x.recoverRange[0]), dec(x.recoverRange[1])],
        })),
        note: `Inference: ${res.edges} plausible edges (bootstrap resamples of the decisions) × ${res.paths} paths each, trades taken one at a time at a fixed % of the balance, so the account never reaches zero and ruin means the chosen fall below today's balance. Each chance is the average over plausible edges with its 90% range across them. The long-run figure is Lundberg's upper bound for trading this way indefinitely. Stop-outs in a row and gain to recover are certain arithmetic. Correlated trades held together act like one larger bet, so real risk is higher when several are open at once.`,
      };
    }
    case 'get_rejected_trades': {
      const want = SCANNERS.find(sc => sc.name === input.scanner || sc.id === input.scanner);
      const alerts = j.alerts.filter(a => !want || a.scanner === want.id);
      const scanners = SCANNERS.map(sc => ({ scanner: sc.name, finds: sc.what, on_in_ledger: scannerOn(sc.id, S), alerts: j.alerts.filter(a => a.scanner === sc.id).length }));
      if (!alerts.length) return { alerts: 0, scanners, note: `No ${want ? want.name : 'scanner'} alerts in the journal yet: Ledger reads each scanner's alert log (Common\\Files\\<scanner>\\<server>_alerts.csv) when the scanner's alert log is on and the scanner is on in Ledger (Settings → Scanner alerts).` };
      // every trade answers an alert, an archived account's too
      const setups = setupsOf(matchAlerts(alerts, journal.trades, { before: S.alertsBeforeMin, after: S.alertsAfterMin }));
      const closed = j.trades.filter(t => t.status === 'closed');
      const typical = typicalTarget(closed), kOf = commissionRatios(closed);
      const T = Number(input.target_stops) > 0 ? Number(input.target_stops) : (S.alertsTarget > 0 ? S.alertsTarget : typical);
      const reasons = j.tags.filter(t => t.kind === 'reject'), reasonOf = id => reasons.find(t => t.id === id);
      const st = alertStats(setups, { T, kOf, minN, tags: reasons });
      const grp = x => ({ setups: x.n, mean_r: r3(x.mean), ci95_r: ci(...x.range), insufficient: x.insufficient });
      const recent = Math.min(100, Math.max(1, Number(input.recent) || 20));
      return {
        scanner: want ? want.name : 'all scanners combined', scanners,
        counted_by: 'setup: alerts of one scanner, pair and side, each within 30 minutes of the previous one', min_sample: minN,
        alerts: st.alerts, setups: st.setups, waiting: st.waiting, taken: st.taken, rejected_deliberately: st.deliberate, missed: st.missed,
        take_rate_pct: r3(st.takeRate), take_rate_ci95_pct: ci(...st.takeRange), rejected_without_reason: st.unreasoned,
        what_if_rule: { target_stops: T, typical_target_stops: typical, stop_buffer_points: S.alertsStopBuffer, entry: 'first price after the alert', commission: 'included, from the trades\' own ratio per symbol' },
        selection_by_the_rule: { taken: grp(st.takenWhatIf), rejected: grp(st.deliberateWhatIf), missed: grp(st.missedWhatIf),
          difference_taken_minus_rejected_r: r3(st.diff), difference_ci95_r: ci(...st.diffRange),
          verdict: { insufficient: `not enough data: each group needs ${minN} setups with a result`, saving: 'rejections save R: taken setups did better by the same rule (95% range above zero)', costing: 'rejections cost R: rejected setups did better by the same rule (95% range below zero)', unclear: 'no clear difference yet (95% range includes zero)' }[st.verdict] },
        taken_actual_r: grp(st.takenActual),
        // each scanner on its own: two different methods, so their what-ifs shouldn't only be read pooled
        by_scanner: want ? undefined : SCANNERS.map(sc => [sc, setups.filter(s => s.scanner === sc.id)]).filter(([, list]) => list.length).map(([sc, list]) => {
          const x = alertStats(list, { T, kOf, minN, tags: reasons });
          return { scanner: sc.name, setups: x.setups, taken: x.taken, rejected_deliberately: x.deliberate, missed: x.missed,
            take_rate_pct: r3(x.takeRate), take_rate_ci95_pct: ci(...x.takeRange), by_rule_taken: grp(x.takenWhatIf), by_rule_rejected: grp(x.deliberateWhatIf),
            difference_taken_minus_rejected_r: r3(x.diff), difference_ci95_r: ci(...x.diffRange) };
        }),
        by_reason: st.byReason.map(x => ({ reason: x.name, counted_as_missed: x.missed, setups: x.count, by_rule: grp(x) })),
        recent_setups: setups.slice(-recent).reverse().map(s => ({
          first_alert: s.key, scanner: scannerOf(s.scanner).name, time_utc: iso(s.start), pair: s.pair, side: s.side, timeframes: s.tfs,
          status: s.status === 'rejected' && isMissedReason(reasonOf(s.reason_tag_id)) ? 'missed' : s.status, set_by_hand: s.overridden,
          reason: reasonOf(s.reason_tag_id)?.name ?? null, note: notesOn ? s.note || null : undefined, screenshots: s.screenshots.length,
          what_if_r: r3(stopsToCommR(whatIfStops(s.track, T), kOf(s.pair))), best_move_before_stop_stops: s.track ? r3(s.track.mfe) : null,
          tracking: s.track ? s.track.status : 'no result from the MT5 bridge yet', taken_r: r3(takenR(s)),
        })),
        note: 'Counts and actual results are certain. By-the-rule results are inference: what each setup would have made with no judgment, so taken and rejected are compared like for like.',
      };
    }

    case 'get_account_flip': {
      const want = lc(input.account);
      const flips = j.accounts.map(a => ({ a, plan: flipPlanNow(j.accountRisk, a.id) })).filter(x => x.plan
        && (!want || lc(x.a.name) === want || lc(x.a.login) === want || lc(`${x.a.broker || ''} ${x.a.login}`).includes(want)));
      if (!flips.length) return { flips: 0, note: want ? `No flip plan in force for "${input.account}".` : 'No account has a flip plan in force (Settings → Accounts → Flip plan).' };
      const allRs = sizedDecs(j).map(d => d.r);
      const pace = tradeFrequency(sizedDecs(j));
      const perWeek = Number(input.decisions_per_week) > 0 ? Number(input.decisions_per_week) : pace.perWeek;
      const weeks = Math.min(260, Math.max(4, Number(input.horizon_weeks) || 52));
      const band = (plan, b) => (b ? { band: b.index + 1, of: b.of, from_balance: b.from, risk: bandRisk(plan.bands[b.index]), risk_money_at_balance: r3(b.money), risk_pct_at_balance: r3(b.pct) } : null);
      return {
        rules: 'Each band has its own risk per trade (a fixed amount or a % of the balance, commission included like R). The band follows the balance both ways: below a level, the band under it applies again. Planned risk for each trade comes from its balance at entry.',
        flips: flips.map(({ a, plan }) => {
          const p = flipProgress({ plan, balance: a.balance, trades: journal.trades.filter(t => t.account_id === a.id) });
          const o = flipOdds(allRs, { balance: p.now, plan, perWeek, horizonWeeks: weeks, minN });
          return {
            account: acctName(j, a.id), currency: a.currency, started: iso(plan.from_time), start_balance: plan.start_balance, target: plan.target,
            bands: plan.bands.map(b => ({ from_balance: b.from, risk: bandRisk(b) })),
            progress: { balance_now: r3(p.now), multiple_of_start: r3(p.multiple), target_multiple: r3(p.targetMultiple), share_of_the_way_pct: r3(p.progress * 100), reached: p.reached,
              band_now: band(plan, p.band), next_switch: p.next ? { at_balance: p.next.level, to_go: r3(p.next.toGo), then: bandRisk(plan.bands[p.next.band.index]) } : null,
              back_down_below: p.below ? { balance: p.below.level, then: bandRisk(plan.bands[p.below.band.index]) } : null,
              since_start: { closed_trades: p.trades, decisions: p.decisions, net_pnl: r3(p.netPnl), net_r: r3(p.netR), win_rate_pct: r3(p.winRate) },
              note: 'Certain. Net P/L since the start excludes deposits and withdrawals; balance_now is the account balance from the bridge.' },
            odds: !o ? 'not enough data: needs at least 5 closed decisions with R and a known pace' : {
              decisions_used: o.n, insufficient: o.insufficient, min_sample: minN, decisions_per_week: r3(perWeek), horizon_weeks: weeks, runs: o.runs,
              reach_target_pct: r3(o.reach.pct), reach_target_ci90_pct: ci(...o.reach.range),
              weeks_to_target: o.weeksToTarget ? { median: r3(o.weeksToTarget.p50), middle_half: [r3(o.weeksToTarget.p25), r3(o.weeksToTarget.p75)] } : null,
              trades_to_target_median: o.tradesToTarget ? r3(o.tradesToTarget.p50) : null,
              runs_out_pct: r3(o.ranOut.pct), runs_out_ci90_pct: ci(...o.ranOut.range),
              balance_at_horizon: { p10: r3(o.atHorizon.p10), median: r3(o.atHorizon.p50), p90: r3(o.atHorizon.p90) },
              bands_reached_pct: o.bandsReached.map(x => ({ band: x.index + 1, risk: x.risk, pct_of_runs: r3(x.pct) })),
              note: 'Inference: every run first draws a plausible edge (the decisions resampled), then takes trades one at a time at the pace, each risking its band\'s amount at the balance then. A run stops at the target, at the horizon, or when the balance cannot cover one full stop at its band\'s risk (runs out). Ranges are 90% across plausible edges. Several trades open at once would make the swings bigger.',
            },
          };
        }),
      };
    }

    case 'get_sizing': {
      const closedAll = sizingTrades(j.trades.filter(t => t.status === 'closed'), S);
      const allRs = decisionOutcomes(closedAll).map(d => d.r);
      const rec = sizing(allRs, { N: S.N, testSize: S.testSize });
      const prevRs = decisionOutcomes(closedAll.filter(t => (t.close_time || t.open_time) < Date.now() - 30 * 86400000)).map(d => d.r);
      const prev = sizing(prevRs, { N: S.N, testSize: S.testSize });
      const measured = j.trades.filter(t => t.risk_pct != null && t.source === 'ea').slice(-50);
      const open = j.trades.filter(t => t.status === 'open');
      const conc = concurrency(j.trades);
      const overN = j.trades.filter(t => t.status === 'closed' && t.r_multiple != null && (conc.get(t.id)?.count || 0) > S.N);
      const legs = new Map();
      const openDecs = new Map();
      for (const t of open) { const k = t.decision_id ?? `t${t.id}`; if (!openDecs.has(k)) openDecs.set(k, []); openDecs.get(k).push(t); }
      for (const fills of openDecs.values()) {
        const t = fills[0], risk = decisionRisk(fills);
        for (const [c, sign] of exposureLegs(t.symbol_norm, t.direction)) { const k = `${sign > 0 ? 'long' : 'short'} ${c}`; const e = legs.get(k) || { exposure: k, from: [], risk_pct: 0 }; e.from.push(`${t.direction} ${t.symbol_norm}`); e.risk_pct += risk; legs.set(k, e); }
      }
      return {
        decisions_used: allRs.length, decisions_from: S.sizingFrom || 'all closed decisions (no sizing date set)', n_max_concurrent_per_account: S.N,
        full_kelly_pct: r3(rec.kPoint), kelly_90pct_range_pct: [r3(rec.kLo), r3(rec.kHi)], cautious_kelly_pct: r3(rec.kLo),
        edge_confirmed_for_sizing: rec.confirmed, half_kelly_budget_pct: r3(rec.budget),
        recommended_risk_per_trade_pct: r3(rec.perTrade),
        basis: rec.confirmed ? `half of cautious Kelly divided by N=${S.N}` : `fixed test size: the low end of the Kelly range is zero, so the edge is not confirmed for sizing`,
        last_month_recommendation_pct: r3(prev.perTrade),
        measured_avg_risk_pct: measured.length ? r3(mean(measured.map(t => t.risk_pct))) : null, measured_from_last_n_ea_trades: measured.length,
        open_exposure_per_account: j.accounts.filter(a => a.active).map(a => {
          const o = open.filter(t => t.account_id === a.id);
          const ideas = new Set(o.map(t => t.decision_id ?? `t${t.id}`)).size;
          return { account: acctName(j, a.id), open_trades: ideas, open_fills: o.length, open_risk_pct: r3(sum(o.map(t => t.risk_pct || 0))), over_n: ideas > S.N, over_budget: sum(o.map(t => t.risk_pct || 0)) > rec.budget };
        }).filter(x => x.open_trades > 0),
        stacked_currency_exposure: [...legs.values()].map(e => ({ ...e, risk_pct: r3(e.risk_pct) })),
        history: {
          most_open_at_once_one_account: Math.max(0, ...[...conc.values()].map(v => v.count)),
          peak_open_risk_pct: r3(Math.max(0, ...[...conc.values()].map(v => v.risk))),
          trades_taken_over_n: overN.length, their_avg_r: overN.length ? r3(mean(overN.map(t => t.r_multiple))) : null,
        },
      };
    }

    case 'get_consistency': {
      const ft = applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null);
      const decs = buildDecisions(ft);
      return {
        filters: describeFilter(filters),
        by_account_fills: sliceOut(slices(ft, t => t.account_id, t => t.r_multiple, { minN }), minN, k => acctName(j, k)),
        by_market_decisions: sliceOut(slices(decs, d => d.market, d => d.r, { minN }), minN),
        costs_per_account: j.accounts.map(a => {
          const ts = ft.filter(t => t.account_id === a.id);
          if (!ts.length) return null;
          const sl = ts.filter(t => t.slippage_pips != null);
          const costsR = ts.filter(t => riskOf(t) > 0).map(t => ((t.commission || 0) + (t.swap || 0) + (t.fee || 0)) / riskOf(t));
          return { account: acctName(j, a.id), ...(isArchived(a) ? { archived: true } : {}), broker: a.broker, fills: ts.length, avg_slippage_pips: sl.length ? r3(mean(sl.map(t => t.slippage_pips))) : null,
            slippage_n: sl.length, avg_cost_per_trade_r: r3(mean(costsR)), total_costs_r: r3(sum(costsR)) };
        }).filter(Boolean),
      };
    }

    case 'get_costs': {
      const ft = applyFilters(j, filters).filter(t => t.status === 'closed');
      const R = v => r3(v);
      const accounts = j.accounts.map(a => {
        const ts = ft.filter(t => t.account_id === a.id), s = costSummary(ts, { seed: 5 + a.id });
        if (!s.n) return null;
        return {
          account: acctName(j, a.id), ...(isArchived(a) ? { archived: true } : {}), broker: a.broker, currency: a.currency, fills: s.n,
          money: { gross_pnl: R(s.gross), commission: R(-s.commission), swap: R(-s.swap), fees: R(-s.fee), paid_costs: R(s.paid), net_pnl: R(s.net),
            winners_gross: R(s.winnersGross), spread_estimate: R(s.spread), entry_slippage_estimate: R(s.slip) },
          paid_costs_pct_of_gross_pnl: s.shareOfGross == null ? (s.n ? 'gross P/L was not a profit' : null) : R(s.shareOfGross),
          paid_costs_pct_of_winners_gross: R(s.shareOfWinners),
          per_fill_r: { n: s.nR, gross: R(s.grossR), gross_ci95: ci(s.grossLo, s.grossHi), paid_costs: R(s.paidR), net: R(s.netR), net_ci95: ci(s.netLo, s.netHi),
            spread_estimate: R(s.spreadR), spread_n: s.spreadRN, entry_slippage: R(s.slipR), slippage_n: s.slipRN },
          commission_per_fx_lot_round_trip: R(s.fxCommPerLot), fx_lots: R(s.fxLots),
          avg_spread_at_entry_pips: R(s.spreadPips), spread_pips_n: s.spreadPipsN, median_stop_pips: R(s.stopPips),
          by_stop_size: byStopSize(ts).filter(b => b.n).map(b => ({ stop: b.label, fills: b.n, median_stop_pips: R(b.stopPips), paid_costs_r: R(b.paidR), spread_r: R(b.spreadR), slippage_r: R(b.slipR) })),
          costliest_instruments: bySymbol(ts).slice(0, 8).map(x => ({ symbol: x.symbol, fills: x.n, lots: R(x.lots), paid_costs: R(x.paid), commission_per_lot: R(x.commPerLot),
            avg_spread_pips: R(x.spreadPips), paid_costs_r: R(x.paidR), spread_r: R(x.spreadR) })),
        };
      }).filter(Boolean);
      const pairs = sharedPairs(ft);
      const find = q => { const s = String(q).toLowerCase(); return j.accounts.find(a => acctName(j, a.id).toLowerCase() === s) || j.accounts.find(a => acctName(j, a.id).toLowerCase().includes(s) || (a.broker || '').toLowerCase().includes(s)); };
      let same;
      const qa = input.account_a, qb = input.account_b;
      const A = qa ? find(qa) : null, B = qb ? find(qb) : null;
      if ((qa && !A) || (qb && !B)) same = { error: `No account matches ${[qa && !A ? qa : null, qb && !B ? qb : null].filter(Boolean).join(' or ')}` };
      else {
        const pair = A && B ? { a: A.id, b: B.id } : A || B ? pairs.find(p => p.a === (A || B).id || p.b === (A || B).id) : pairs[0];
        const [ia, ib] = pair && A && !B && pair.b === A.id ? [pair.b, pair.a] : pair && B && !A && pair.a === B.id ? [pair.b, pair.a] : pair ? [pair.a, pair.b] : [];
        const h = pair ? sameIdeas(ft, ia, ib) : null;
        same = !h || !h.n ? 'no ideas closed on both accounts' : {
          account_a: acctName(j, ia), account_b: acctName(j, ib), ideas: h.n, insufficient: h.n < minN, min_sample: minN, counted_by: 'idea (fills of one idea on one account combined)',
          net_r_per_idea: { a: R(h.A.net), b: R(h.B.net) }, difference_a_minus_b_r: R(h.diff), difference_ci95: ci(h.lo, h.hi),
          gap_explained_by_r: { spread_estimate: R(h.parts.spread), entry_slippage: R(h.parts.slip), paid_costs: R(h.parts.paid), rest_exits_copy_timing_price_feed: R(h.parts.before) },
          per_idea_r: Object.fromEntries([['a', h.A], ['b', h.B]].map(([k, x]) => [k, { before_costs_estimate: R(x.before), spread_estimate: R(-x.spread), entry_slippage: R(-x.slip), paid_costs: R(-x.paid), net: R(x.net) }])),
          spread_known_on_both: h.spreadN, slippage_known_on_both: h.slipN,
        };
      }
      return {
        filters: describeFilter(filters), counted_by: 'fill', min_sample: minN,
        definitions: 'Paid costs = commission + swap + fees as booked (positive = paid; a swap credit lowers them). Gross P/L is after the spread and slippage, before paid costs; net = gross − paid costs. The spread estimate is the spread when each trade opened, paid once per round trip; the entry slippage compares the fill with the requested price. Both are already inside gross P/L, so they are estimates, not extra charges. Money is per account; compare accounts in R.',
        accounts, same_ideas: same,
        other_account_pairs: pairs.slice(1, 6).map(p => ({ a: acctName(j, p.a), b: acctName(j, p.b), shared_ideas: p.n })),
      };
    }

    case 'get_execution': {
      const T = applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null);
      const wins = T.filter(t => t.r_multiple > 0), losses = T.filter(t => t.r_multiple <= 0);
      const eff = wins.filter(t => t.mfe_r > 0 && stopsToR(t, t.mfe_r) > 0).map(t => Math.min(1, t.r_multiple / stopsToR(t, t.mfe_r)) * 100);
      const heat = wins.filter(t => t.mae_r != null).map(t => Math.abs(t.mae_r));
      const gave = losses.filter(t => t.mfe_r != null && t.mfe_r >= 1);
      const manual = T.filter(t => t.exit_type === 'manual'), md = manual.filter(t => t.held_r != null);
      const diff = md.map(t => t.r_multiple - t.held_r);
      // risk on plan per idea and account: scaled-in fills add up to the idea's risk
      const planned = ideasByAccount(T).filter(i => i.planned_risk_pct > 0 && i.risk_pct > 0);
      const dev = planned.map(i => (i.risk_pct - i.planned_risk_pct) / i.planned_risk_pct);
      const fol = T.filter(t => t.rules_followed === 1).map(t => t.r_multiple), brk = T.filter(t => t.rules_followed === 0).map(t => t.r_multiple);
      const c = (rs, seed) => (rs.length >= 2 ? ci(...bootMeanCI(rs, { B: 2000, seed })) : null);
      const exits = {};
      for (const t of T) (exits[t.exit_type || 'unknown'] = exits[t.exit_type || 'unknown'] || []).push(t.r_multiple);
      return {
        filters: describeFilter(filters), counted_by: 'fill', fills: T.length, min_sample: minN,
        exit_efficiency_winners_pct: { value: r3(mean(eff)), ci95: c(eff, 101), n: eff.length, meaning: 'share of the best point (MFE) winners captured' },
        heat_taken_by_winners_in_stops: { p90: r3(quantile(heat, 0.9)), n: heat.length, meaning: '90% of winners went no further against you than this share of the stop distance (inference for stop placement, never applied automatically)' },
        losers_that_were_up_a_full_stop_first: { count: gave.length, of_losers: losses.length, open_profit_given_back_r: r3(sum(gave.map(t => stopsToR(t, t.mfe_r) - t.r_multiple))) },
        manual_exits_vs_holding: { n: md.length, still_tracking: manual.length - md.length, avg_actual_r: r3(mean(md.map(t => t.r_multiple))), avg_held_to_plan_r: r3(mean(md.map(t => t.held_r))),
          difference_per_exit_r: r3(mean(diff)), ci95: c(diff, 102), insufficient: md.length < minN },
        expectancy_by_exit_type: Object.entries(exits).map(([k, rs], i) => ({ exit_type: k, n: rs.length, expectancy_r: r3(mean(rs)), ci95_r: c(rs, 300 + i), insufficient: rs.length < minN })),
        risk_on_plan: { n: planned.length, within_10pct: dev.filter(d => Math.abs(d) <= 0.1).length, oversized_over_10pct: dev.filter(d => d > 0.1).length },
        rules: { followed: { n: fol.length, expectancy_r: r3(mean(fol)), ci95_r: c(fol, 103) }, broken: { n: brk.length, expectancy_r: r3(mean(brk)), ci95_r: c(brk, 104) },
          discipline_cost_r: fol.length && brk.length ? r3((mean(fol) - mean(brk)) * brk.length) : null,
          label: brk.length < minN ? 'inference only: rule-break sample below min_sample' : 'based on sufficient sample' },
      };
    }

    case 'get_pattern_scan': {
      const ft = applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null);
      const a = analysePatterns(buildDecisions(ft), { minN, tagName: id => tagName(j, id), timeMode: input.time_mode || 'hour2' });
      const fam = f => ({
        slices_tested: f.tested, expected_to_look_different_by_chance: r3(f.expectedChance), differ_after_adjustment: f.flagged,
        // full detail for testable slices; small ones only show n (largest 25 per family)
        slices: [...f.rows].sort((x, y) => (y.enough - x.enough) || (y.n - x.n)).slice(0, 25).map(r => r.enough
          ? { slice: r.label, n: r.n, expectancy_r: r3(r.exp), ci95_r: ci(r.lo, r.hi), adjusted_ci_r: ci(r.adjLo, r.adjHi),
            verdict: r.verdict, differs_from_rest: r.vsRest, difference_vs_rest_r: r3(r.diff), adjusted_difference_ci_r: ci(r.dLo, r.dHi) }
          : { slice: r.label, n: r.n, expectancy_r: r3(r.exp), verdict: 'insufficient data' }),
        slices_not_shown: Math.max(0, f.rows.length - 25),
      });
      return {
        filters: describeFilter(filters), counted_by: 'trade decision', min_sample: minN, decisions: a.decisions, context_rich_decisions: a.contextRich,
        note: 'Verification only, not a search for new edges. Tag slices use context-rich decisions. Adjusted ranges are Bonferroni across each family. A few hundred context-rich decisions are needed before most slices are informative.',
        time_mode: input.time_mode || 'hour2', time_of_day: fam(a.timeOfDay), day_of_week: fam(a.dayOfWeek),
        confirmation_count: fam(a.confirmationCount), confirmation_pairs: fam(a.confirmationPairs), confirmation_combinations: fam(a.confirmationCombos),
      };
    }

    case 'get_comparison': {
      const by = COMPARE_MODES[input.by] ? input.by : 'session';
      const decs = buildDecisions(applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null));
      const c = compareBy(decs, by, { minN });
      const norm = v => lc(v).replace(/[–—]/g, '-');
      const keyOf = name => c.rows.find(r => norm(r.label) === norm(name) || norm(r.key) === norm(name) || (by === 'session' && r.key === sessionId(name)))?.key;
      const out = {
        filters: describeFilter(filters), counted_by: 'trade decision', min_sample: minN, by: c.label, decisions: c.total,
        clock: by === 'session' ? 'each session on its own city\'s clock: ' + SESSION_IDS.map(id => `${SESSION_LABEL[id]} = ${SESSION_HELP[id]}`).join('; ') : 'the journal computer\'s clock',
        groups_tested: c.tested, expected_to_look_different_by_chance: r3(c.expectedChance), differ_after_adjustment: c.flagged,
        groups: c.rows.map(r => ({
          group: r.label, n: r.n, share_pct: r3(r.share), insufficient: !r.enough,
          win_rate_pct: r3(r.winRate), win_rate_ci95_pct: ci(r.winLo, r.winHi), expectancy_r: r3(r.exp), expectancy_ci95_r: ci(r.expLo, r.expHi),
          profit_factor: r3(r.pf), net_r: r3(r.netR), avg_win_r: r3(r.avgWin), avg_loss_r: r3(r.avgLoss ? -r.avgLoss : r.avgLoss),
          max_drawdown_r: r3(r.maxDD), longest_losing_streak: r.lossStreak,
          differs_from_rest: r.enough ? r.vsRest : 'insufficient data', adjusted_difference_vs_rest_ci_r: r.enough ? ci(r.dLo, r.dHi) : null,
        })),
      };
      if (input.a && input.b) {
        const a = keyOf(input.a), b = keyOf(input.b);
        if (a == null || b == null) out.head_to_head = { error: `unknown group: ${a == null ? input.a : input.b}` };
        else {
          const h = headToHead(decs, by, a, b, { minN });
          out.head_to_head = { a: input.a, b: input.b, n_a: h.nA, n_b: h.nB, expectancy_difference_a_minus_b_r: r3(h.diff), ci95_r: ci(h.lo, h.hi),
            verdict: h.verdict === 'a' ? `${input.a} better` : h.verdict === 'b' ? `${input.b} better` : h.verdict === 'unclear' ? 'not distinguishable: the range includes zero' : `not enough data: each group needs ${minN} decisions`,
            note: 'A single chosen comparison at 95%. Picking the best and worst groups after looking makes a gap look bigger than it is; differs_from_rest already adjusts for that.' };
        }
      }
      return out;
    }

    case 'get_fundamental_and_physiology': {
      const ft = applyFilters(j, filters).filter(t => t.status === 'closed' && t.r_multiple != null);
      const o = analyseOptional(buildDecisions(ft), { minN });
      const f = o.fundamental;
      const physio = p => p.enough ? {
        decisions_with_reading: p.logged, thirds_cut_points: p.cuts.map(r3),
        rank_correlation_with_r: { rho: r3(p.corr.rho), ci95: ci(p.corr.lo, p.corr.hi), n: p.corr.n },
        by_third: p.thirds.rows.map(r => ({ third: r.key, n: r.n, expectancy_r: r3(r.exp), ci95_r: ci(r.lo, r.hi) })),
      } : `not enough data: ${p.logged} decisions have a reading, ${minN} needed`;
      const cmp = c => ({ n_aligned: c.nA, n_other: c.nB, difference_r: r3(c.diff), ci95_r: ci(c.lo, c.hi) });
      const c = o.confidence;
      return {
        filters: describeFilter(filters), counted_by: 'trade decision', min_sample: minN,
        confidence_score: c.enough ? {
          decisions_scored: c.logged,
          rank_correlation_with_r: { rho: r3(c.corr.rho), ci95: ci(c.corr.lo, c.corr.hi), n: c.corr.n },
          by_band: c.bands.rows.map(r => ({ band: CONF_BAND_LABEL[r.key], n: r.n, expectancy_r: r3(r.exp), ci95_r: ci(r.lo, r.hi), insufficient: !r.enough })),
          verdict: { higher: 'higher confidence goes with better results (correlation range above zero)', lower: 'higher confidence goes with worse results', unclear: 'confidence does not predict results yet' }[c.verdict],
          sizing_note: 'Do not raise size on high-confidence trades unless the verdict shows they earn more.',
        } : `not enough data: ${c.logged} decisions have a confidence score, ${minN} needed`,
        fundamental_alignment: {
          tagged_decisions: f.tagged, context_rich_decisions: f.contextRich,
          groups: f.groups.rows.map(r => ({ group: r.key, n: r.n, expectancy_r: r3(r.exp), ci95_r: ci(r.lo, r.hi), insufficient: !r.enough })),
          aligned_vs_neutral_and_against: cmp(f.alignedVsOtherTagged), aligned_vs_all_others: cmp(f.alignedVsAllOthers),
          verdict: { higher: 'aligned trades earn more (difference range above zero)', lower: 'aligned trades earn less', unclear: 'no difference shown', insufficient: `not enough data (${minN}+ needed in both groups)` }[f.verdict],
          sizing_note: 'Do not raise size on aligned trades unless the verdict shows they earn more.',
        },
        heart_rate: physio(o.hr), hrv: physio(o.hrv),
      };
    }

    case 'get_diary': {
      if (!notesOn) return { error: 'Diary notes are not shared (note sharing is turned off in Ledger settings).' };
      const from = input.from || '0000-00-00', to = input.to || '9999-99-99';
      const ymd = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      const entries = (j.diary || []).filter(e => e.date >= from && e.date <= to).slice(-60).map(e => {
        const day = decisionOutcomes(j.trades.filter(t => t.status === 'closed' && ymd(t.open_time) === e.date));
        return { date: e.date, rating_1_to_5: e.rating, notes: e.notes, closed_decisions: day.length, net_r: r3(sum(day.map(d => d.r))) };
      });
      return { entries, count: entries.length };
    }

    case 'get_trade_screenshot': {
      if (!opts.shareScreenshots) return { error: 'Screenshot sharing is turned off in Ledger settings.' };
      const t = journal.trades.find(x => x.id === input.trade_id);
      if (!t) return { error: `No trade with id ${input.trade_id}` };
      const s = t.screenshots[input.index || 0];
      if (!s) return { error: `Trade ${t.id} has ${t.screenshots.length} screenshot(s).` };
      return { screenshot: { file: s.file, phase: s.phase }, trade_id: t.id, symbol: t.symbol_norm };
    }

    default:
      return { error: `Unknown tool ${name}` };
  }
}

