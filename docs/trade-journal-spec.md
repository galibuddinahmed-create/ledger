Markdown · trade-journal-spec.md

# Trade Journal — Build Spec

Consolidated requirements from planning discussion. Single source of truth for whoever (Claude Code) implements this.

## Purpose

A personal trade journal for momentum-based, multi-timeframe technical trading on timeframes from M5 to monthly. It exists to answer four questions, and every feature must serve at least one of them:

1. **Do I have an edge?** Is expectancy positive once uncertainty is accounted for, and how big is it plausibly?
2. **Am I using my edge efficiently?** Is my risk per trade and total open risk sized to grow the account without drawdowns the edge doesn't justify?
3. **How is my execution?** Am I executing the method as intended: capturing moves, sizing to plan, filling well, following rules, exiting well?
4. **Is my equity curve normal?** Are recent results and drawdowns within what this edge produces by chance, or is something wrong?

The app is organised around these four questions: one section each, in this order, followed by trade review.

**Out of scope:** Strategy Lab, what-if rule testing, simulated strategies, prop-firm rule tracking (daily loss limit, max drawdown limit), and any feature that does not serve one of the four questions.

**Design rule:** every statistic built from a sample shows its sample size and a confidence range. A number without its uncertainty is not shown alone.

**One journal, all accounts and markets:** every trade from every account (prop or personal, any broker) and every market (FX, indices, commodities, etc.) goes into one combined dataset, because the same methodology is applied everywhere. The account and market are labels for filtering, not separate journals. The default view of every statistic is all trades combined.

**R is the common unit:** account sizes and currencies differ, so dollar P/L can't be compared across accounts. All edge, variance and sizing analysis uses R multiples. Dollar figures appear only in per-account views.

**1R = what the trade loses if its initial stop is hit, commission included** (round trip), the way the position sizer budgets a trade. A full stop-out is about −1R and risk % includes the commission. Slippage and held-to-plan results use the same unit. **MAE and MFE are price excursions in stop distances** (−1 = the initial stop was reached), and always reach at least the prices the trade was filled at: MT5's tick history on the PC can miss the broker quote a stop or target filled on. Where an excursion is compared with a result (exit efficiency, profit given back, best point vs result), it is converted to R first.

**One decision, one data point:** the same trade idea placed on several accounts (same instrument, direction and setup within a short time window) is grouped as one **trade decision**. Edge and variance statistics count decisions, not fills. Otherwise one idea copied to three accounts would count as three independent trades, inflating the sample size and making the edge look more certain than it is.

## Trading context (drives design decisions)

- **Methodology:** momentum-based, multi-timeframe trading on timeframes from M5 to monthly, using technical analysis only. The same method is applied the same way on every trade, in every market and account
- **Timeframes:** M5 to monthly, including every MT5 timeframe in that range (M5, M6, M10, M12, M15, M20, M30, H1, H2, H3, H4, H6, H8, H12, D1, W1, MN1). The timeframe field accepts any MT5 timeframe, and stats can be filtered by it
- **Trade frequency:** holding times range from minutes (M5 entries) to weeks (daily to monthly entries). Higher-timeframe trades grow the sample slowly, so edge verification on them takes longer; they stay open across sessions, weekends and swap charges, and their original stops or targets can take days or weeks to be reached, so post-exit tracking needs a longer limit. Lower-timeframe trades make tight entries and exits, so MAE/MFE tracking matters more. Stats can be split by timeframe to check the method behaves the same across them
- **Correlation:** momentum often moves several pairs that share a currency at the same time (e.g. a broad USD move), so concurrent-risk analysis still matters
- **Possible future change:** fundamentals may later be added to increase bet size on some trades. To prepare for that, trades can carry an optional "fundamental alignment" tag from day one. The journal can then show whether trades aligned with fundamentals actually have a higher expectancy before any bet size is raised on that basis
- Brokers/prop firms: Fusion Markets, FundingPips, FundedNext
- No coding background — all implementation via Claude / Claude Code

## Platform — DECIDED

**A purpose-built Windows desktop app, built from scratch.** Installed from a normal `.exe` installer, with its own icon and window. No browser, no terminal, no server to start.

- Stack: Electron + React, local SQLite database (better-sqlite3), packaged as a Windows installer with electron-builder
- All data stays on the computer in one database file, with a backup/export button
- **Automatic copies** of the database in `<data folder>/backups`: one a day (made soon after start, checked hourly;
  the last 14 days and the first copy of each month for a year are kept) and one before a new version of Ledger
  first opens the journal (the newest 5 kept). Each copy is checked (SQLite `quick_check`) before it counts. At start
  the journal is checked too; if it is damaged or can't be opened, Ledger offers to put back the newest good copy,
  moving the damaged files into `backups/Damaged <time>` (never deleted). A file another program holds for a moment
  gets *Try again* instead
- **Log file** `<data folder>/logs/ledger.log`: everything the app prints, in local time, rotated at 1 MB into
  `ledger.old.log`. A screen or prompt that hits a bug shows the error in its place (with *Try again*) and logs it
- Starts with Windows (setting, on by default) and sits in the system tray, so it is always ready to catch trades from MT5

Why not fork TradeSlate: this spec's core (trade decisions across accounts, R-first stats with confidence ranges, half Kelly ÷ N sizing, the EA bridge) would mean rewriting most of its data model anyway, while also stripping out features not wanted here (AI coaching, affirmations, trade cards). Building lean is less total work and leaves a smaller codebase for Claude to maintain.

## Settings (all user-editable)

- **N — max concurrent trades per account** (used for half Kelly ÷ N sizing). Any whole number
- **Confirmation tags** — create, rename, reorder, archive. These appear as click-to-select buttons in the trade entry prompt. Archived tags stay on old trades but stop appearing in the prompt
- **Setup tags** — same management as confirmation tags
- **Trade decision grouping window** — default **5 minutes** (same instrument and direction across accounts)
- **Accounts** — auto-registered by the EA; user sets a display name and can **archive** an account no longer in use. An archived account leaves the account lists (Settings, the Accounts page table, the Account filter, live exposure); its trades stay in the journal and count in every statistic by default, because leaving out the accounts that went badly would flatter the results. **Count archived accounts in the statistics** (on by default, shown once an account is archived) leaves them out of every page, Ask AI and the connector when off; the Accounts page still shows an archived account's own history, a single trade can still be looked up, and its trades still answer scanner alerts. **Restore** brings an account back, and so does a new live trade on it (not a re-announced or closing one, nor an import). Archived is `accounts.active = 0`, so no journal upgrade
- **Planned risk per trade, per account** — optional and dated, either a % of the balance at entry or a fixed amount in the account's currency (commission included, like R; checked as a % of each trade's balance at entry): a value (e.g. 0.13% or $125 for a prop account sized smaller) applies to trades opened from its day on, until the next value; earlier trades keep what they had. Without one, a trade's planned risk is the recommendation stored when it opened. R is always measured from the trade's own stop; the plan is only what its risk is checked against (entry prompt warning, open trades, Trade review, risk on plan)
- **Flip plan** (1.19, account flipping: a small account grown into a large one) — a dated plan of **balance bands**, each with its own risk per trade (a fixed amount or a % of the balance, at most 20%), plus a start balance and a target (`account_risk.bands` / `target` / `start_balance`, `shared/flip.js`). A trade's planned risk is the band its balance at entry falls in, both ways (after a drawdown below a level, the band under it applies again); without a balance at entry it has none and isn't checked. The checks above name the band.
  - **Accounts → Account flip** (the selected account, while a flip plan is in force): progress from start to target (in money and as a multiple), the band now with its risk in $ and %, the next switch and the level where the band below returns, results since the start (net $, net R, decisions, win rate), and the balance path (start balance + each closed trade's net P/L since the plan's day; deposits and withdrawals aren't in it, today's balance is) with the band levels and the target
  - **Odds of the flip** (inference): the plan replayed from today's balance with the journal's closed decisions. Each run first draws a plausible edge (the decisions resampled), then takes trades one at a time at the pace (Poisson per weekday; default the journal's own, editable), each risking its band's amount at the balance then, P/L = R × that amount (R includes commission). A run stops at the target, at the horizon (3 months to 2 years), or when the balance can't cover one full stop at its band's risk ("runs out"). Shows the chance of reaching the target with its 90% range across plausible edges, weeks and trades to the target (median, middle half), the chance of running out, the balance at the end (10 / 50 / 90%), the share of runs reaching each band and a fan of balance by week; "not enough data" below the minimum sample. Several trades open at once would make the swings bigger
  - The same is available to the AI as `get_account_flip`
- **Minimum sample size** for showing a sliced statistic — default 30
- **Test size** — risk per trade used while the edge is not confirmed, default 0.25%
- **Recent window K** for the equity-curve normality check — default 30 trades
- **Ruin level** — the fall below today's balance that counts as ruin, default 10% (e.g. the room a prop account has left before its maximum loss)
- **Post-exit tracking limit** for held-to-plan results — default 7 days (up to 90)
- Start with Windows on/off, data folder location, backup/export
- **Keep the PC awake while a trade is open** — default on. Windows doesn't go to sleep from idle while the journal has an open trade and MT5 is running, so the bridge keeps recording (closes, MAE/MFE) and a trade copier can close its copies when a trade is closed from the phone. The screen may still turn off; a closed lid or Sleep chosen by hand still sleeps. Never with MT5 closed, so a trade left open in the journal can't keep the PC up for good

## Data model (per trade)

- Account (broker, account ID, user-given name, account currency), market/asset class, instrument, direction
- Trade decision ID (links the same idea placed on several accounts; assigned automatically, editable)
- Entry: requested price, filled price, time. Exit: filled price, time, **exit type** (stop / target / manual / partial)
- Original stop loss and take profit at entry, plus every later stop/target change with its time
- Risk at entry (% of account and $, commission included: the loss to the stop plus the commission charged, or while the trade is open, the commission per lot of the account's recent trades on that symbol), **planned risk** (the recommended risk per trade at that moment), R multiple, $ P/L
- Costs: spread at entry, commission, swap, **slippage** (requested vs. filled, in pips and in R)
- MAE / MFE (from EA, tick-by-tick while open)
- **Held-to-plan result** for manual exits: what the trade would have returned if left to its original stop or target (EA keeps tracking after exit)
- Setup tag, setup timeframe, confirmation tags (user-defined lists)
- Confidence score at entry, 1 (low) to 10 (high), optional
- Screenshot(s), manually attached at entry and optionally at exit
- Notes / rationale
- Rule checklist state (followed plan? which rules broken)
- Optional: fundamental alignment tag, HR (bpm), HRV (ms)

---

# Phase 1 — The journal itself

Goal: capture every trade with full context, and review it. Without this, no later module has trustworthy data.

## 1.1 MT5 real-time bridge (MQL5 service)

- **Runs as an MT5 service, not on a chart:** added once per terminal (Navigator → Services → Add service), it has no chart to close or template to lose, and MT5 restarts it with the terminal. (Until 1.5 it was a chart EA, and closing its chart or applying a template silently stopped it.)
- Polls the terminal every 250 ms: detects opens, partial closes, closes, SL/TP modifications
- Every tick of each open position, from tick history → MAE/MFE reported at close
- On start it reports trades that opened and closed while it was not running (e.g. a pending order filled and stopped out while MT5 was closed)
- Reads the setup timeframe from the order comment when it names one (the QuickLot position sizer writes e.g. "h4"), otherwise guesses it from the lowest open chart of the symbol; the entry prompt can change it. MT5 report imports read the opening order's comment the same way
- Reads account ID, risk at entry (from SL distance and lot size; the app adds the commission), requested vs. filled price (requested = the order's price for pending orders, the quote when the order reached the server for market orders), spread, commission and swap
- Records every stop/target modification
- **After a manual exit, keeps tracking the price** until the original stop or target would have been hit (or a time limit, default 7 days), and reports the held-to-plan result
- **Connection method — DECIDED: shared folder.** The EA writes each event as a small file into MT5's shared Common Files folder (`%APPDATA%\MetaQuotes\Terminal\Common\Files\TradeJournal\`). The app watches that folder, picks up each file within a second, imports it, and archives it
  - Every MT5 terminal on the computer shares this folder, so all accounts work with no per-terminal setup
  - No MT5 settings to change (no allowed-URL whitelist), no network ports
  - **Nothing is lost if the app is closed:** files wait in the folder and are imported the next time the app starts
  - The bridge also writes a heartbeat file every 30 seconds. The app checks every minute which MT5 terminals are open; one that is open with no heartbeat for 2 minutes gets a Windows notification (at most hourly) and shows red in the sidebar
- The same bridge runs on every MT5 terminal/account. Each payload carries the account ID and broker, so all accounts feed one journal
- New accounts are registered automatically the first time they send a trade
- Non-MT5 platforms are covered by file import (1.5) until a bridge exists for them
- No chart UI and no screenshot capture. The bridge only detects and sends data; all human input happens in the app

## 1.2 Quick-entry prompt (app)

- Triggered by the EA's "trade opened" event: in-app modal, or Windows notification if the app is in the background (clicking it opens the prompt)
- Confirmation and setup tags come from Settings and appear as click-to-select buttons
- Confidence score: one click on a 1–10 row; optional
- If the same idea opens on several accounts within the grouping window, one prompt covers them all: tags, screenshot and note are entered once and applied to every account's fill
- Must take under \~15 seconds: click confirmation tags + attach screenshot (drag-drop or paste). Short note optional
- Can be dismissed and completed later; incomplete trades are flagged in the log
- Exit prompt on close: optional exit notes, rule-break flags

## 1.3 Trade review

- Screenshot as the centerpiece
- Detail panel: entry/exit, R, $P/L, MAE, MFE, confirmations, rule checklist, rationale
- Opened by clicking any row in the trade log

## 1.4 Core stats (with sample-size display)

- Trade count, win rate, avg win/loss (R), payoff ratio, expectancy (R), profit factor, net R
- Equity curve in R, current and max drawdown
- R-multiple distribution
- Default: all accounts and markets combined, counted by trade decision
- Trade log, filterable by account, market, instrument, setup, confirmation tag, timeframe, date range (with one-click ranges: today, this/last week, this/last month, last 3 months, this/last year), market session and hours of the day, and "last 50 / last 100" decisions (the most recent decisions that pass the other filters). Every analysis page follows the same filter
- Per-account view: dollar P/L, balance curve, and that account's own R stats
- Consistency check: expectancy per account and per market side by side (with n and confidence intervals), to confirm the methodology performs the same everywhere. A large gap points to execution or broker differences (spread, slippage), not a different edge

## 1.5 Historical import

- Drag-drop history export from any account, grouped into round-trip trades by Position ID, tagged with the account it came from
- Imported trades are grouped into decisions with live and other imported trades using the same matching rule
- Duplicate protection: re-importing a file, or importing trades already captured by the EA, never creates duplicates
- Missed closes: a trade the EA recorded as opened but never saw close (e.g. the EA was removed from its chart) is closed from the report, keeping what the EA recorded at entry. When the EA itself catches up after a restart, MAE/MFE stop at the close time, never after it
- Imported trades are marked "no context" (no confirmations/screenshot) and kept separate from context-rich trades in any analysis that depends on tags

---

# Phase 2 — The four questions

Each section of the app answers one question, gives a plain-language verdict, and labels what is certain (what the data shows) separately from inference (interpretation).

## 2.1 Do I have an edge?

- **Verdict:** "edge confirmed / not yet distinguishable from zero / negative", based on whether the 95% confidence interval for expectancy excludes zero
- Expectancy with its **95% confidence interval** (bootstrap from own R outcomes, net of costs)
- Win rate with its confidence interval
- **Trades needed to confirm:** at the current average and spread, how many trades are needed for the interval to exclude zero, and how many more that is
- Ratios: avg win/loss, payoff ratio, std dev of R, SQN, longest win/loss streaks
- **Expectancy by slice** — setup, entry timeframe, pair, confirmation tag, account, market. Each slice is drawn as its confidence interval against a zero line, shows n, and is greyed out as "insufficient data" below the minimum sample (default 30). Confirms the method works the same everywhere rather than mining for patterns
- Equity curve in R and the R-multiple distribution
- Rolling expectancy (last 30 / 50 / 100 trades) vs. lifetime, to spot edge decay

## 2.2 Am I using my edge efficiently?

### Sizing rule

- Kelly % shown with its 90% range from bootstrapping. **Cautious Kelly** = the low end of that range
- Total risk budget = half of cautious Kelly. Risk per trade = budget ÷ N (N = max concurrent trades, a setting)
- If the edge is not confirmed (cautious Kelly ≤ 0), Kelly can't size anything: the journal shows a fixed small **test size** (setting, default 0.25%) until it is
- Recommended risk per trade is recalculated as new trades come in, with the change since last month shown
- **Decisions used** (1.20): every closed decision, or only those opened from a date the user picks on this page (*Use decisions from*, setting `sizingFrom`; *All trades* clears it), so a learning period or an older version of the method can be left out. Not the filter bar: sizing is a property of the method. The same window feeds the recommendation everywhere: the sidebar, the entry prompt warning, the planned risk stored on new trades, the default risk on Returns and Risk of ruin, the account flip's odds and pace, and the AI tools (`get_sizing` reports the date). Fewer decisions since the date than the minimum sample are flagged

### Growth vs. drawdown

- Two charts across a range of risk-per-trade values (one measure per chart, no dual axes):
  - Expected growth per 100 trades
  - Median max drawdown per 100 trades
- Both mark your recommended risk per trade and full Kelly
- Plain-language summary: share of full-Kelly growth captured at one trade, and with all N slots filled; median drawdown at each
- Your **measured** average risk per trade (from the EA) shown against the recommendation

### Returns and compounding (own page, *Returns & compounding*)

How fast the account grows at a given risk per trade and pace of trading. Inputs: risk per trade (default the recommendation), decisions per week (default the history's pace, with its 95% Poisson range), starting capital for the $ figures, and whether to include uncertainty about the edge (default on). Follows the page filters.
- **Growth rate:** compounded growth per decision, week, month and year (CAGR), from the mean log growth per decision at that risk, and time to double; each with a 95% bootstrap range that also redraws the pace when it comes from the history. Plain reading: what 0.1R more or less per decision is worth in a year at this risk and pace, and how precisely the average result is known with n decisions
- **Projection:** 2,000 simulated years, day by day (weekends have no trades; each weekday draws a Poisson number of trades). With edge uncertainty on, every run first redraws a plausible edge (a bootstrap resample of the decisions) and pace, so the spread covers not knowing the edge, not only luck. Fan chart of account value by month (log scale, middle 50% and 90%), and for 1 week, 1/3/6 months and 1 year: median, middle 50% and 90%, chance of being up, median value; chance to double within a year; chance of being down over 10% at a year
- **Actual returns:** the real decisions per week, month or year at the chosen risk (all accounts combined in R, compounded within the period), empty periods shown as 0; bar chart and a month-by-year grid with yearly totals; positive periods with a Wilson range; average per period with a bootstrap range, or "not enough data" below the minimum sample of periods; best and worst period
- **Each account's real %:** per account and week or month, dollar P/L and the % from each trade's P/L against the balance when it was entered, compounded, so deposits and withdrawals don't count as gains or losses
- Actual returns are labelled certain; growth rates and the projection are inference. The same figures are available to the AI as `get_returns`

### Risk of ruin and drawdown (own page, *Risk of ruin & drawdown*)

How far could the account fall, and how likely is it, at a fixed risk per trade? Every trade risks the same % of the balance at the time, so the account never reaches zero: **ruin** is falling the ruin line (setting) below today's balance, and a **drawdown** is a drop from the highest point so far. Written for plain reading: "trades" rather than decisions (with one note that a trade on several accounts counts once), chances also as natural frequencies ("about 2 in 100"), and the technical parts folded away. Follows the page filters. Top to bottom:
- **Your settings:** risk per trade (default the recommendation; one click to the full budget of N trades at once), the ruin line, and look ahead as 3 months / 6 months / 1 year / 2 years at the history's pace (or a number of trades; default one year)
- **What the words mean:** a small picture of an example account line (today's balance, the ruin line, the highest point, a drawdown) and one-line definitions of ruin, drawdown and losing streak
- **The short answer:** chance of hitting the ruin line in the period, with a rule-of-thumb label (Very low under 1%, Low under 5%, Moderate under 15%, High under 30%, Very high; stated as a convention, not a test) and its likely range; the typical worst drop from a peak and the 1-in-20 one; losing trades in a row to reach the ruin line next to the longest losing streak so far
- **What if I risk more or less?** A table of 0.25%, 0.5%, 1%, 2%, 3%, the chosen risk, the recommendation, the full budget and full Kelly: chance of ruin with its range and label, typical and 1-in-20 worst drop, losses in a row to ruin. Clicking a row selects that risk
- **How deep can drops get?** For 5% to 50% and the ruin line's size: chance of that drop from a peak with its range, losses in a row that cause it, the gain needed to get back, trades to get back at the average result (with its range); and the history's own worst drop replayed in order at this risk
- **More detail** (folded): ruin ever if traded this way indefinitely (Lundberg's upper bound (1 − L)^γ per plausible edge, averaged), the share of plausible edges that shrink the account at this risk, the deepest drawdown so far in R, a chart of ruin chance against risk per trade (log scale) and a chart of the chance of falling at least each depth, and how it is worked out
- **Method:** 200 plausible edges (bootstrap resamples of the decisions) × enough runs each for about 8 million simulated trades, one at a time; the what-if rows use a lighter run with the same random draws so they stay in order. Each chance is the share of all runs, with the **middle 90% across plausible edges** as its likely range (widened to hold the chance itself when a rare event comes from the weakest few edges), so the uncertainty about the edge itself is shown, not only luck
- Chances are inference; losses in a row, the gain to get back and the replayed history are certain. Notes that trades held together that move together act like one larger bet. The same figures are available to the AI as `get_risk_of_ruin`

### Concurrent exposure

- Risk is a percentage of each account, so the budget and N apply **per account**
- Live: open trades vs. N and total open risk vs. the half-Kelly budget, per account
- Warning in the trade entry prompt if a new trade would exceed N or the budget, or if its actual risk is above the per-trade amount
- Currency grouping: open trades sharing a currency in the same direction (e.g. long EURUSD + long GBPUSD = double short USD) are grouped so stacked exposure is visible
- Cross-account view: open trade decisions, so one idea held on several accounts shows as one exposure
- Historical: most trades open at once (per day chart, red where N was exceeded), peak open risk, days over N, and the R result of trades taken over N

## 2.3 How is my execution?

All from EA data; every figure shows n, and comparisons show confidence intervals.

- **Exit efficiency:** share of the best point (MFE) that winners actually captured
- **Heat taken by winners:** how far against you 90% of winners went (MAE) before working — informs stop placement *(inference; never applied automatically)*
- **Given-back trades:** losers that were +1R or more in profit first, and the total open profit given back
- **Manual exits vs. holding:** average result of manual exits compared with their held-to-plan result. Shows whether stepping in adds or costs R
- **Expectancy by exit type:** stop / target / manual
- **Risk on plan:** share of trades sized within ±10% of the planned risk; count of oversized trades
- **Slippage and costs:** average slippage (pips and R), and total costs in R, per account and broker
- **Rules followed vs. broken:** expectancy of each with confidence intervals, and the discipline cost in R over the period. Marked as inference while the rule-break sample is below the minimum
- **Scatter chart:** MFE vs. result in R for every trade, with the "perfect exit" diagonal

### Scanner alerts: taken vs rejected (own page, *Rejected trades*)

The method is discretionary and judged on live trading only. **SmaEngulfScanner** (1.20+, trend continuations: a pullback to the 20 SMA, then an engulfing back with the trend) writes one line per alert it sends to `Common\Files\SmaEngulfScanner\<server>_alerts.csv` (`alert_id` = pair, timeframe and the signal candle's open in UTC; times in UTC). Ledger watches that folder and records every alert as a taken or a rejected trade within about a second of it being sent (a 10-second poll backs the watch up). The "alert" rows of the scanner's older every-signal log (`<server>.csv`, before 1.20) are read too, converted to the same ids, so a copy of the scanner MT5 hasn't reloaded loses nothing.
- **On or off** (Settings → MT5 & Scanners, on by default): off, Ledger stops reading its folder and writing its `ledger.txt`, asks nothing and warns about nothing for it, and leaves its alerts from while it was off (`scannerOff` periods) out of every figure, the AI tools and the bridge's watch list. Earlier alerts stay
- **The link (SmaEngulfScanner 1.21+):** both sides write a heartbeat into the scanner's folder. The scanner's `<server>_scanner.json` (every 10 s and after each alert: version, terminal, last alert, whether its alert log is on) and Ledger's `ledger.txt` (every 10 s and as soon as it reads new alerts: its version, the newest alert it holds per server, and the newest scanner version installed in the MT5 terminals). The scanner shows Ledger's state on its info line: *Ledger OK*, *LEDGER OFF* (no word for a minute), *LEDGER BEHIND* (the last alert isn't in Ledger after 30 s) or *RESTART MT5* (a newer version is installed than the one running)
- **Ledger's side:** a sidebar line under the MT5 one (*SMA engulf · live · n today*). It turns red, with a Windows notification at most once an hour (setting), when the scanner stops reporting while its MT5 is open, when an old copy without the link is still writing the logs, when it runs with its alert log off, or when a newer version is installed than the one running. An installed indicator or service only changes when MT5 restarts, so the fix is "close and reopen MT5". The bridge gets the same check: a terminal running an older bridge than this Ledger installs shows in the sidebar and in Settings → MT5 & Scanners
- **Why not taken?** When a setup's window passes with no trade, a prompt asks for one or more reasons, a note and a screenshot (pasted with Ctrl+V); a Windows notification opens it when Ledger is in the background. Only setups seen waiting while Ledger runs prompt, so alerts read from the log later never cause a burst. *Later* leaves the setup in the gold count beside *Rejected trades*; *I took it* marks it taken. Setting: Settings → Scanner alerts
- **Taken or rejected, automatically:** an alert is taken when a trade idea on the same pair and direction opens from 2 minutes before to 30 minutes after it (settings), on any timeframe; otherwise rejected, or *waiting* while that window runs. Any alert can be set by hand
- **Setups, not alerts:** alerts of the same scanner, pair and direction, each within 30 minutes of the previous one, are the same move on neighbouring timeframes and form one setup, counted once (like one idea on several accounts). A setup is taken if any of its alerts is
- **Reasons:** a rejected setup can carry one or more reasons from an editable list (Settings → Tags & rules) and an optional note (stored in `alert_reason_tags`, schema 14). If any selected reason starts with "Missed" (default *Missed (not at the screen)*), the setup counts as **missed**, kept apart from deliberate rejections. In *By rejection reason*, a setup with several reasons counts under each
- **What it would have made (inference):** the MT5 bridge (2.2+) follows price after each alert with Galib's stop rule: in at the first price after the alert (ask for a buy, bid for a sell), stop a few points past the alert candle's low / high (setting, default 2), checked like a real stop. It reports the furthest move in his favour before the stop, in stop distances, until the stop is hit or the post-exit limit. At a target of T stop distances (default: the median planned target of his own trades) the result is +T if reached before the stop, −1 if stopped first, or the last distance at the limit; converted to R including commission with the ratio of his own trades on that symbol. This is like held-to-plan: what the market did, not rule testing
- **Do my rejections save R?** Taken and rejected setups compared like for like, both by the same rule, each with n and a 95% bootstrap range, plus their difference with its range; verdict (saving / costing / no clear difference), "not enough data" below the minimum sample per group. Taken setups' actual R shown beside them. Take rate with a Wilson range; missed separately; results by reason, greyed below the minimum sample
- **The list:** every setup (newest first, filter by status and reason) with its timeframes, stochastic, status, reasons (multi-select picker in the row and chips when expanded), note, screenshots, what-if, and the trade that answered it (opens Trade review). The day view in *Trade review & diary* shows that day's setups the same way
- The same figures are available to the AI as `get_rejected_trades`, both scanners combined with each one's figures or one alone (notes only when note sharing is on; the number of screenshots per setup, not the images)

## 2.4 Is my equity curve normal?

### Recent results vs. expected range (out-of-sample)

- Recent window: the last K trades (setting, default 30)
- Expected range is built **only from the trades before the window** (2,000 bootstrap paths of K trades), so recent results are not tested against themselves
- Fan chart: 50% and 90% bands, the expected median, and the actual recent cumulative R
- Verdict: within normal range / below (worse than 95% of expected outcomes) / above (better than 95%), with the percentile
- Below the expected range: recent performance is unusually poor relative to the prior distribution and warrants investigation for possible edge decay, execution deterioration, or a change in market conditions
- Above the expected range: warns against raising size on a hot streak

### Drawdowns and streaks (order-based)

- Thousands of reshuffled versions of the full trade history (bootstrap)
- Actual max drawdown, current drawdown and longest losing streak, each with its percentile and expected 5th–95th range
- Above the 95th percentile: losses are clustering unusually strongly relative to the prior trade distribution. This is a warning signal for possible edge decay or execution deterioration, not proof of either
- These tests use the order of trades, not their total, so they are valid on the full history

### Range of outcomes and stability of returns

- Monte Carlo at the recommended risk per trade: sample paths with the **best, median and worst** of 1,000 runs highlighted; final capital distribution; probability of profit; median, 95th percentile and worst max drawdown
- **One card per metric** (stability, return ÷ max drawdown, max drawdown, Ulcer index, Sharpe and Sortino per trade, total return, longest losing streak, longest time underwater): what it measures in plain words; the median run, the middle 90% of runs and the best/worst run; a range bar against rule-of-thumb zones (e.g. stability: falling / choppy / moderate / smooth) with the share of runs in each zone; and a plain reading of the numbers, labelled as inference. The zones are conventions for reading the numbers, not statistical tests. The section states how many decisions the runs are built from and that the true edge is uncertain, so real outcomes can spread wider
- Comparison table of five whole runs ranked by final capital (worst / 5th pct / median / 95th pct / best), with a note that a column's numbers belong to one run and so differ from the per-metric ranges
- Note: best and worst are single extreme runs that change on every re-run; the percentile columns are the reliable comparison. The gap between them shows how much of a result is down to trade order alone

## 2.5 Trade review and diary (one page, *Trade review & diary*)

Built for reviewing trades one by one, on a screen as small as 1280×672 (a 1080p laptop at 150% scaling). One row and one review per **trade idea**: the same idea on several accounts is one row (marked ×3), with account tabs inside it. Follows the page filters.
- **Day view** (opens on the latest trading day): a calendar where every day is clickable, coloured by that day's net R per idea (not summed across accounts), with a dot on days that have a diary entry and the month's total; beside it, the chosen day: its trades (time, instrument, direction, accounts, timeframe and setup, R, flags, a screenshot thumbnail) and its **diary** (1–5 rating of how well the plan was traded, session notes). Previous / next day with trades or notes, and Today. Unsaved diary notes are saved automatically on leaving the day
- **All trades:** the full log, one row per idea, sortable, with All / Incomplete / Open / No context / Archived. Top-bar page filters are saved in the journal (`settings.savedFilter`) and restored automatically across Ledger and PC restarts (relative presets such as *This month* and *3M* roll forward with the clock; custom From/To dates stay exact)
- **Trade view** (from either list, or from a trade on another page): a sticky bar with back, Previous / Next ("trade 2 of 4"), Add confirmations, Exit review and Edit; ← → and Esc on the keyboard; a strip of the day's trades to jump between them. Archiving a trade is deliberately absent from Trade review and lives behind a collapsed-by-default **Archive trades** integrity guard in **Settings → App & Backups** (non-performance category, 20+ character written audit justification, two honesty checks, 10-second pause, and typed confirmation with paste disabled, enforced in `Ingestor.editTrade()` and permanently stamped onto exit notes; restoring an archived trade remains one confirmation away). The **screenshot sits beside the details** and stays in view while they scroll (click to enlarge; screenshots added here go to every account of the idea, like the entry prompt). Details: result, exit (with planned R: the latest target in R against the stop at entry, with the target at entry beside it once the TP has moved), time held; account tabs, each with its own R; badges and confirmations; rationale, exit notes, rule checklist; plan and result (entry/requested, exit, stop/target at entry and, once moved, the latest ones, MAE/MFE, held to plan); risk and costs (actual vs planned risk, commission, swap, slippage, spread); stop/target changes; and that day's diary, folded, at the bottom

## 2.6 AI analysis

Two ways to use AI on the journal's data. Both are read-only: AI never changes trades or settings.

**A. Use your Claude subscription from the Claude desktop app (connector)**

- The journal includes a small local connector (an MCP server) that the Claude desktop app can talk to. Turned on with one switch in Settings; the app writes the Claude desktop configuration automatically
- Then, in the Claude desktop app, you ask questions in normal chat: "How has my expectancy on M5 entries changed over the last 100 trades?" Claude pulls the numbers from the journal and answers
- Uses your existing Claude plan; no extra API cost
- Tools the connector exposes: summary stats (with n and confidence ranges), trade list with filters, single trade detail (including notes and confirmations), edge verification results, variance/drawdown check, sizing numbers, returns and compounding, risk of ruin and drawdown, account/market consistency view, comparison by session, time of day or day of week. Every tool's filters match the app's, including sessions, hours and the last N decisions
- ChatGPT: its desktop app doesn't currently connect to local connectors the same way, so ChatGPT use goes through option B

**B. Built-in AI panel inside the journal (your own API key)**

- An "Ask AI" panel and a "Generate review" button (weekly/monthly) inside the app
- Provider set in Settings: Anthropic (Claude) or OpenAI (ChatGPT), with your own API key from that provider's developer console. Billed by the provider per use, separately from any chat subscription; light personal use is typically a few dollars a month
- API key stored encrypted on the computer
- Settings show which data is sent: stats and trade records, with screenshots and notes each optional

**Rules the AI is given (both options)**

- Use the journal's own computed statistics; do not recalculate them
- Always state sample size and confidence range; say "not enough data" below the minimum sample setting instead of naming a pattern
- Separate what the data shows (certain) from interpretation (inference), and say which is which
- Counts trade decisions, not fills, for edge and variance questions
- Analysis and review only: no trade signals or market calls

---

# Phase 3 — After a few hundred context-rich trades

## 3.1 Pattern scan (verification only)

- Expectancy sliced by time of day, day of week, confirmation combinations
- Same rules as 2.1: n and interval on every slice, minimum-n threshold, no slice reported as "an edge" unless its interval excludes zero
- Multiple-comparison warning when many slices are tested at once

### Compare sessions & times (own page)

Results side by side by market session, time of day (2-hour blocks or hourly, this computer's clock) or day of week, counted by trade decision and following the page filters.
- **Sessions** follow each market's own clock, so they stay right through daylight saving: London 08:00–17:00 London time, New York 08:00–17:00 New York time, Asia from Tokyo 09:00. A moment belongs to one session: the London–NY overlap first, then London, New York, Asia, and the late hours after New York closes. The page shows today's hours on the user's clock. The pattern scan's session view and the filter bar use the same definition
- **Table**, one row per group: decisions and share, win rate (Wilson 95% range), expectancy (bootstrap 95% range), profit factor, net R, average win and loss, max drawdown, and "against the rest": better or worse only when the Bonferroni-adjusted difference from all other decisions excludes zero, as in 3.1. Groups under the minimum sample are greyed and say "not enough data"
- **Charts:** net R per group (green/red), expectancy with its 95% range per group
- **Head to head:** any two groups, both columns of the table plus each one's equity curve, and the difference in expectancy with its 95% range (better only when the range excludes zero, "not enough data" below the minimum sample). A note warns that picking the best and worst after looking inflates the gap; the table's adjusted verdict allows for that
- The same figures are available to the AI as `get_comparison`

### Trading costs (own page)

What it costs to trade on each account and how much of the gross result it takes, counted per fill (costs are charged on each account) and following the page filters.
- **Paid costs** are what the broker booked: commission + swap + fees (a swap credit lowers them). Gross P/L is after the spread and slippage, before paid costs; net = gross − paid costs, so every R in the journal is already net of them
- **Estimated costs inside gross:** the spread when each trade opened, paid once per round trip, in money = spread × the trade's money per unit of price (its risk to the stop ÷ the stop distance); and the entry slippage against the requested price. Shown separately and labelled as estimates, never subtracted a second time
- **Accounts side by side:** per account (and all accounts, money only when they share a currency): gross P/L, commission, swap, fees, paid costs, net and the spread estimate in money; paid costs ÷ gross P/L (only when gross was a profit) and ÷ the winning fills' gross; per fill in R: gross and net expectancy with bootstrap 95% ranges, paid costs, spread and slippage, and the all-in cost; commission per FX lot (round trip), average spread at entry and median stop in pips (FX and metals). One plain sentence per account says what paid costs did to its gross result
- **Charts:** all-in cost per trade stacked by component; expectancy before costs (estimate), after the spread (gross) and after paid costs (net)
- **Same ideas on two accounts:** ideas closed on both (copied trades, or one idea placed twice), each account's fills of an idea combined as in the decision's R. Per idea: before costs (estimate), spread, slippage, paid costs and net R on each side, the difference in each and the gap in net R with a bootstrap 95% range ("not enough data" below the minimum sample). The lines add up to the gap, so it splits into what costs explain and the rest (exits, copy timing, each broker's prices). Defaults to the pair with the most shared ideas; any pair can be chosen and swapped
- **Details for one account:** cumulative gross vs net P/L (the gap is the paid costs); costs per trade by stop size (FX and metals: under 5, 5–10, 10–20, 20–40, 40+ pips), since commission per lot is fixed and a tighter stop makes it a bigger share of 1R; costs by instrument (fills, lots, gross, paid costs, commission per lot, spread, per-trade R)
- The same figures are available to the AI as `get_costs`

## 3.2 Optional

- Confidence score: does the score given at entry predict results? Rank correlation with R and its 95% range, and expectancy for low (1–4), medium (5–7) and high (8–10) confidence, each with n and a range ("insufficient data" below the minimum sample). Like fundamental alignment, it must show higher expectancy before any bet size is raised on high-confidence trades
- Fundamental alignment: expectancy of aligned vs. non-aligned trades, before any bet size is raised on that basis
- HR/HRV analysis, only if logged on enough trades to compare
- Diary / session review notes: one entry per day, inside *Trade review & diary* (2.5)

---

## Decisions log

1. Platform: purpose-built Windows desktop app (Electron + React + SQLite), from scratch
2. EA → app connection: shared MT5 Common Files folder, watched by the app
3. N (max concurrent trades): user setting
4. Confirmation tags: user-managed in Settings, selected in the trade entry prompt
5. Trade decision grouping window: 5 minutes (user setting)
6. Operating system: Windows
7. AI analysis: connector for the Claude desktop app (uses existing Claude plan) + optional built-in panel with your own Anthropic or OpenAI API key

Phase 1 is fully specified and ready to build.