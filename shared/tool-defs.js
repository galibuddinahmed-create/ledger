// What the AI is told: the rules every AI client is given, and the definition of each journal tool (its name,
// description and inputs). The tools themselves are in journal-tools.js, which re-exports these, so the Claude
// desktop connector and the built-in Ask AI panel describe and run exactly the same tools.
import { SESSION_IDS, SESSION_LABEL } from './sessions.js';

// Rules every AI client is given (connector instructions and panel system prompt).
export const AI_RULES = `You are analysing a personal trade journal (momentum trading on timeframes from M5 to monthly, multi-timeframe technical analysis, several prop and personal accounts combined).
Rules:
- Use the journal's own computed statistics from the tools. Do not recalculate them yourself.
- Always state the sample size (n) and the confidence range for any statistic you mention.
- Below the minimum sample (the "min_sample" field, flagged "insufficient": true), say "not enough data" instead of naming a pattern.
- Separate what the data shows (certain) from your interpretation (inference), and label which is which.
- Edge and variance questions count trade decisions, not fills: one idea placed on several accounts is one decision.
- R multiples are the common unit across accounts. Dollar figures only make sense per account.
- 1R is what a trade loses if its initial stop is hit, commission included, so a full stop-out is about -1R and risk % includes commission.
- MAE and MFE (mae_in_stops, mfe_in_stops) are price excursions in stop distances: -1 means price reached the initial stop.
- Analysis and review only: never give trade signals, market calls or predictions about instruments.
- Be concise. Lead with the answer, then the supporting numbers.`;

export const FILTER_SCHEMA = {
  type: 'object',
  description: 'Optional filters. Omit for all accounts and markets combined (the default view).',
  properties: {
    accounts: { type: 'array', items: { type: 'string' }, description: 'Account display names or login numbers' },
    markets: { type: 'array', items: { type: 'string' }, description: 'FX, Indices, Metals, Energy, Crypto, Stocks, Commodities, Other' },
    symbols: { type: 'array', items: { type: 'string' }, description: 'Normalised instruments, e.g. EURUSD, XAUUSD, NAS100' },
    setups: { type: 'array', items: { type: 'string' }, description: 'Setup tag names' },
    confirmations: { type: 'array', items: { type: 'string' }, description: 'Confirmation tag names; a trade must have all of them' },
    timeframes: { type: 'array', items: { type: 'string' }, description: 'Entry timeframes, e.g. M3, M5, M15, H1' },
    from: { type: 'string', description: 'Start date YYYY-MM-DD (by open time)' },
    to: { type: 'string', description: 'End date YYYY-MM-DD inclusive' },
    sessions: { type: 'array', items: { type: 'string', enum: SESSION_IDS.map(id => SESSION_LABEL[id]) }, description: 'Market sessions the trade opened in, each on its own city\'s clock: Asia (Tokyo 09:00 until London opens), London (08:00-17:00 London time before New York opens), London-NY overlap, New York (08:00-17:00 New York time after London closes), Late (after NY)' },
    hour_from: { type: 'integer', minimum: 0, maximum: 23, description: 'Opened at or after this hour of the journal computer\'s clock' },
    hour_to: { type: 'integer', minimum: 1, maximum: 24, description: 'Opened before this hour of the journal computer\'s clock; below hour_from wraps past midnight' },
    last_n_decisions: { type: 'integer', description: 'Keep only the most recent N trade decisions (after the other filters)' },
  },
  additionalProperties: false,
};

const filterOnly = { type: 'object', properties: { filters: FILTER_SCHEMA }, additionalProperties: false };

export const TOOL_DEFS = [
  { name: 'get_summary_stats', description: 'Core statistics in R for the filtered trade decisions: win rate, expectancy with 95% bootstrap range, profit factor, net R, drawdown, streaks, plus counts of open and incomplete trades.', input_schema: filterOnly },
  { name: 'list_trades', description: 'List individual fills (one row per account), newest first, with instrument, times, exit type, R, risk, MAE/MFE, setup, timeframe, confirmations and rule breaks. Use get_trade for full detail of one trade.',
    input_schema: { type: 'object', properties: { filters: FILTER_SCHEMA, limit: { type: 'integer', description: 'Max rows, default 40, max 200' }, status: { type: 'string', enum: ['closed', 'open', 'all'], description: 'Default all' } }, additionalProperties: false } },
  { name: 'get_trade', description: 'Full detail of one trade by id: prices, stop/target and their changes, costs, R, MAE/MFE, held-to-plan result, confirmations, rule checklist, notes (if sharing is on) and the other accounts in the same decision.',
    input_schema: { type: 'object', properties: { trade_id: { type: 'integer' } }, required: ['trade_id'], additionalProperties: false } },
  { name: 'get_edge_verification', description: 'Answer "Do I have an edge?": verdict, expectancy and win rate with 95% ranges, decisions needed to confirm, rolling expectancy (last 30/50/100) vs lifetime, and expectancy by setup, timeframe, confirmation tag, instrument, account, market, plus auto-labels (logged COIL, event proximity, CB week, alert burst, PDH room, decision latency), each with n and a 95% range.', input_schema: filterOnly },
  { name: 'get_variance_check', description: 'Answer "Is my equity curve normal?": recent K decisions vs the range expected from earlier decisions (out-of-sample, percentile), drawdown and losing-streak percentiles from reshuffled histories, and a Monte Carlo range of outcomes at the recommended risk.', input_schema: filterOnly },
  { name: 'get_sizing', description: 'Answer "Am I using my edge efficiently?": Kelly with its 90% range, cautious Kelly, half-Kelly budget, recommended risk per trade (budget / N, or the test size while the edge is unconfirmed), change since last month, measured actual risk, current open exposure per account, stacked currency exposure and history of exceeding N. Uses every closed decision.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_consistency', description: 'Account and market consistency: expectancy per account (fills) and per market (decisions) side by side with n and 95% ranges, plus costs and slippage per account. A large gap with separated ranges points to execution or broker differences.', input_schema: filterOnly },
  { name: 'get_costs', description: 'Trading costs per account, counted per fill: gross P/L, commission, swap, fees and net in each account currency; the share of gross profit and of the winning fills gross that paid costs took; per-fill averages in R (gross and net expectancy with 95% ranges, paid costs); the spread at entry and entry slippage as estimates of costs already inside gross P/L; commission per FX lot; costs by stop size (FX and metals) and the costliest instruments. For ideas closed on two accounts (copied trades): the difference in net R per idea with its 95% range, split into spread, slippage, paid costs and the rest (exits, copy timing, price feed). Defaults to the pair of accounts with the most shared ideas.',
    input_schema: { type: 'object', properties: { filters: FILTER_SCHEMA,
      account_a: { type: 'string', description: 'Same-ideas comparison: first account, by name or part of it (e.g. "FTMO")' },
      account_b: { type: 'string', description: 'Same-ideas comparison: second account' } }, additionalProperties: false } },
  { name: 'get_execution', description: 'Answer "How is my execution?": exit efficiency, heat taken by winners, losers that were +1R first, manual exits vs holding to plan, expectancy by exit type, risk on plan, rules followed vs broken with the discipline cost. Counted per fill.', input_schema: filterOnly },
  { name: 'get_pattern_scan', description: 'Phase 3 pattern scan (verification only): expectancy by time of day, day of week, number of confirmations, confirmation pairs and exact combinations. Each slice has n, a 95% range and a Bonferroni-adjusted range across its family, plus whether it differs from the rest after adjustment. Report a slice as different only if differs_from_rest is "better" or "worse".',
    input_schema: { type: 'object', properties: { filters: FILTER_SCHEMA, time_mode: { type: 'string', enum: ['hour2', 'session', 'hour'], description: '2-hour local blocks (default), market sessions (each on its own city\'s clock), or hourly' } }, additionalProperties: false } },
  { name: 'get_comparison', description: 'Compare results side by side by market session (each on its own city\'s clock, so daylight saving is followed), time of day (2-hour blocks or hourly, on the journal computer\'s clock) or day of week: per group the decisions and their share, win rate and expectancy with 95% ranges, profit factor, net R, average win and loss, max drawdown, longest losing streak, and whether it differs from the rest after a Bonferroni adjustment. Optionally a head-to-head of two groups: the difference in expectancy with its 95% range. Report a group as different only if differs_from_rest is "better" or "worse".',
    input_schema: { type: 'object', properties: { filters: FILTER_SCHEMA,
      by: { type: 'string', enum: ['session', 'hour2', 'hour', 'day'], description: 'Grouping. Default session' },
      a: { type: 'string', description: 'Head-to-head: first group, as named in the groups list (e.g. "London", "14–16", "Tue")' },
      b: { type: 'string', description: 'Head-to-head: second group' } }, additionalProperties: false } },
  { name: 'get_fundamental_and_physiology', description: 'Optional analyses: whether the confidence score (1-10) given at entry predicts results (rank correlation with R and its range, expectancy for low 1-4, medium 5-7 and high 8-10), expectancy of fundamentally aligned vs neutral/against trades with the difference and its 95% range (to judge whether raising size on aligned trades is supported), and heart rate / HRV vs results (thirds of the reading and a rank correlation with its range), only when enough trades carry a reading.', input_schema: filterOnly },
  { name: 'get_returns', description: 'Answer "How fast does my account compound?": growth per decision, week, month and year (CAGR) and time to double at a risk per trade and pace of trading, each with a 95% range; a one-year projection (median, middle 50% and 90%, chance up after 1 week, 1/3/6 months and 1 year, chance to double, chance of being down over 10%) in which every run first redraws the edge itself; actual returns per week, month or year at that risk; and each account\'s real % per period against its balance at each entry. Defaults: the recommended risk and the pace of the history.',
    input_schema: { type: 'object', properties: { filters: FILTER_SCHEMA,
      risk_pct: { type: 'number', description: 'Risk per trade in %. Default: the recommended risk per trade' },
      decisions_per_week: { type: 'number', description: 'Pace of trading. Default: decisions per week in the history' },
      period: { type: 'string', enum: ['week', 'month', 'year'], description: 'Period for actual returns. Default month' } }, additionalProperties: false } },
  { name: 'get_risk_of_ruin', description: 'Answer "How likely is the account to fall a given distance?" at a fixed risk per trade: risk of ruin (falling the ruin level below today\'s balance) within a horizon of decisions and in the long run (an upper bound), the share of plausible edges that shrink the account at this risk, full stop-outs in a row to ruin, the deepest drawdown to expect (median, 1 in 4, 1 in 20, 1 in 100), and for each depth from 5% to 50%: the chance of a drawdown that deep from a high and of falling that far below today\'s balance, the gain needed to recover and the decisions that takes at the average growth. Every chance has a 90% range across plausible edges. Defaults: the recommended risk, the ruin level setting, one year of decisions at the history\'s pace.',
    input_schema: { type: 'object', properties: { filters: FILTER_SCHEMA,
      risk_pct: { type: 'number', description: 'Risk per trade in %. Default: the recommended risk per trade' },
      ruin_pct: { type: 'number', description: 'Fall below today\'s balance that counts as ruin, in %. Default: the ruin level setting' },
      horizon_decisions: { type: 'integer', description: 'Number of future decisions. Default: one year at the history\'s pace' } }, additionalProperties: false } },
  { name: 'get_rejected_trades', description: 'Scanner alerts as taken or rejected trades, from two scanners kept apart: SmaEngulfScanner (trend continuations: a pullback to the 20 SMA, then an engulfing back with the trend) and BandReversalScanner (Asian-session reversals: a close outside a wide Bollinger band, then an engulfing back). Both scanners combined by default, with each one\'s figures in by_scanner; pass scanner for one alone. Alerts of one move on neighbouring timeframes form one setup and count once. Gives the take rate with its 95% range, deliberate rejections vs missed alerts, reasons, and selection judged like for like: taken and rejected setups both by the same rule (in at the first price after the alert, stop just past the alert candle, out at T x the stop or at the stop, commission included) with 95% ranges and their difference, plus taken setups\' actual R; then the most recent setups. A what-if is inference: what the setup would have made without judgment.',
    input_schema: { type: 'object', properties: {
      scanner: { type: 'string', enum: ['SmaEngulfScanner', 'BandReversalScanner'], description: 'One scanner only. Default: both combined' },
      target_stops: { type: 'number', description: 'Target as a multiple of the stop distance. Default: the setting, else the typical target of the trades' },
      recent: { type: 'integer', description: 'How many recent setups to list, default 20, max 100' } }, additionalProperties: false } },
  { name: 'get_account_flip', description: 'Account flipping: accounts with a flip plan in force (balance bands, each with its own risk per trade as a fixed amount or a %, and a target). Per account: the bands, progress from the start balance to the target, the band in force now and the next switch, results since the start, and the odds of the plan replayed with the journal\'s own decisions (chance of reaching the target within the horizon, weeks to it, chance of running out) with 90% ranges. The odds are inference.',
    input_schema: { type: 'object', properties: {
      account: { type: 'string', description: 'One account (name or login). Default: every account with a flip plan' },
      decisions_per_week: { type: 'number', description: 'Pace for the odds. Default: the journal\'s own pace' },
      horizon_weeks: { type: 'integer', description: 'How far ahead the odds look, 4 to 260 weeks. Default 52' } }, additionalProperties: false } },
  { name: 'get_diary', description: 'Daily session review notes (diary) with a 1-5 rating of how well the plan was traded, plus the closed decisions and net R for that day. Only available when note sharing is on.',
    input_schema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD inclusive' } }, additionalProperties: false } },
];

export const SCREENSHOT_TOOL = {
  name: 'get_trade_screenshot',
  description: 'Return a chart screenshot attached to a trade (entry or exit). Use list_trades or get_trade first; their "screenshots" field gives how many exist.',
  input_schema: { type: 'object', properties: { trade_id: { type: 'integer' }, index: { type: 'integer', description: '0-based, default 0' } }, required: ['trade_id'], additionalProperties: false },
};

export function toolDefs({ screenshots = false } = {}) {
  return screenshots ? [...TOOL_DEFS, SCREENSHOT_TOOL] : TOOL_DEFS;
}

// ---------- handlers ----------
// journal: { trades, accounts, tags, settings }. opts: { shareNotes, shareScreenshots, extras(id) -> {deals, sltp} }.
// Returns a plain JSON-serialisable object, or for screenshots { screenshot: { file, phase } }.
