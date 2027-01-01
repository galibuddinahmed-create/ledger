# Changelog

## 1.30.0 — 2027-01-01
- **High-friction trade archiving moved to Settings (`shared/archive-guard.js`, `TradeArchiver.jsx`):**
  - Removed the one-click **Archive / Unarchive** button from **Trade review** so losing trades or mistakes cannot be casually hidden from the equity curve and statistics.
  - Moved trade archiving into a collapsed-by-default **Archive trades** card under **Settings → App & Backups**, protected by a 2-step integrity modal: a losing-trade warning callout, a mandatory non-performance category (*Retired / different strategy*, *Broker / import duplicate or data error*, or *Accidental order / non-strategy test*), a 20+ character written audit justification, two honesty acknowledgements, a mandatory 10-second cool-down timer, and typing the exact confirmation phrase (`ARCHIVE <SYMBOL> <YYYY-MM-DD>`) with paste disabled.
  - Mechanically enforced in `Ingestor.editTrade()` — casual archive attempts are rejected by the backend, and approved archives stamp `[Archived YYYY-MM-DD · Category]: <reason>` onto `exit_notes` across all fills of the decision. Unarchiving remains straightforward in Settings so restoring trades to active statistics has zero friction.
- **Remembered top-bar trade filters (`shared/filter.js`, `settings.savedFilter`):**
  - All top-bar trade filters (quick windows, accounts, markets, instruments, setups, confirmations, timeframes, hours, and custom date ranges) now persist in `ledger.db` across Ledger and PC restarts.
  - Relative date presets (*This month*, *3M*, *Today*, *This week*, etc.) re-evaluate against the current date on startup, while custom From/To dates remain exact.

## 1.29.0 — 2026-12-31
- **Multiple rejection reasons per setup (schema 14):**
  - **Multi-select everywhere:** the **“Why didn’t you take it?”** prompt now lets you toggle multiple reason chips (just like confirmations on trades taken); the **Rejected trades** and **Trade review** alert tables use a multi-select checkbox picker in the **Reasons** column (with a **clear** button and full hover list), and expanding any rejected setup row also exposes the full **Reasons** chip selector above the note.
  - **Database migration (`alert_reason_tags`, schema 14):** stores multiple rejection reason tags per alert while keeping legacy `alerts.reason_tag_id` synced and automatically migrating every previously saved single rejection reason with zero data loss.
  - **Statistics & AI/MCP (`shared/alerts.js`, `get_rejected_trades`):** a multi-reason setup counts once in total rejected / deliberate / missed setups (counted as **missed** if any selected reason starts with `"Missed"`), and counts under **each** of its selected reasons in **By rejection reason**; `get_rejected_trades` exposes both `reasons` (list) and `reason` (comma-joined) on `recent_setups`.

## 1.28.0 — 2026-12-25
- **Visual-first, plain-English UX redesign across Ledger:**
  - Added color-coded plain-English takeaway banners (`VerdictBanner`) and aligned tabular numbers (`tabular-nums`) across analytics pages so every screen answers *"What does this mean for me?"* in one sentence before showing charts and tables.
  - **Risk of ruin & drawdown (`Ruin.jsx`) complete overhaul:** added an interactive Risk Size slider + quick buttons, natural-frequency odds (`"less than 1 in 1,000"`, `"about 3 in 100"`), traffic-light safety pills (`Safe`, `Caution`, `Danger`), side-by-side **Danger vs Risk Size** curve (with Safe 5% / Danger 15% lines) and **How likely is a dip?** visual probability bars, clickable risk comparison rows, visual **How hard is it to bounce back?** recovery bars, and a collapsible plain-English guide & long-run odds drawer.
  - **Best times & days (`Compare.jsx`, renamed from Compare sessions & times):** removed all Asia / London / New York session buckets everywhere (Compare, Pattern scan, top filter bar, and AI/MCP tools) in favor of your local clock — **2-hour blocks** (default), **Hourly**, **Day of week**, and a new color-coded **Day × Time Heatmap**.
  - **Removed Confidence & Fundamentals page (`Optional.jsx`):** removed the sidebar page, the `get_fundamental_and_physiology` AI/MCP tool, and Confidence / Fundamental / HR / HRV fields from the Entry prompt and Trade review editor (existing SQLite columns remain untouched so zero historical data is lost).
  - **Clarity upgrades across Overview, Edge, Sizing, Execution, Equity Curve Normality, and Returns:** added visual Win-Rate vs Break-Even meters (`BreakEvenBar`), a large visual Edge Confidence Gauge against break-even (`0R`), a **Winner Heat (stop-loss room)** scatter toggle on Execution alongside Profit Kept, plain-English Monte Carlo future-simulator outcome cards, and a 4-card *"What could the next year look like?"* strip on Returns.

## 1.27.0 — 2026-12-25
- **Removed BandReversalScanner & archived legacy reversal-pattern trades (schema 13):**
  - Removed `BandReversalScanner` from scanner watchers, sidebar status, **Settings → MT5 & Scanners**, **Rejected trades**, AI/MCP tools (`get_rejected_trades`), simulator, and UI fixtures — Ledger now tracks **SmaEngulfScanner** cleanly.
  - Added per-trade archiving (`trades.archived`, schema 13): upgrading automatically archives all `reversal pattern` trades (and any legacy `brs`-matched trades), deletes legacy `brs` alerts/tracks and `scannerOff.brs`, and keeps archived trades excluded from every statistic, chart, sizing recommendation, risk of ruin, account P&L/balance curve, flip tracker, alert match, and AI/MCP tool.
  - Archived trades remain preserved in your journal for reference under **Trade review → All trades → Archived**, with one-click **Archive / Unarchive** inside the trade viewer.

## 1.26.2 — 2026-12-25
- **Trade review → All trades layout fix:**
  - Expanded **All trades** to full page width (instead of squeezing it beside the 320px calendar), so the `R` column and COIL/regime badges fit cleanly without clipping on the right edge.
  - Replaced the cramped filter segmented bar with wrapping single-line pills (`.tab-bar`) so filter labels like `COIL (21)` and `No context` no longer wrap onto two lines, and kept row badges single-line for uniform row height.

## 1.26.1 — 2026-12-25
- **One-click restore directly from Google Drive (`Settings → App & Backups → Google Drive backup`):**
  - Click **Restore from Drive…** to list your latest `ledger.db` backup, all `history/Auto YYYY-MM-DD.db` daily/monthly snapshots, and screenshot count directly from Google Drive (works even on a brand-new PC with no local sync state).
  - Restores either the latest backup or any chosen historical date snapshot, verifies SQLite integrity (`checkJournalFile` + `PRAGMA quick_check`), skips screenshots already present locally with the same size, saves a pre-restore safety `.zip` of your current journal to `backups/`, asks for confirmation showing trade/account counts, swaps atomically, and restarts Ledger.
  - Added end-to-end tests in `tests/drive-backup.test.js` covering read-only listing, brand-new PC latest restore, point-in-time snapshot restore, incremental screenshot skipping, path-traversal filtering, and corrupt database rejection.

## 1.26.0 — 2026-12-25
- **Automatic daily incremental Google Drive backups (`Settings → App & Backups`):**
  - **Native Google OAuth 2.0 Desktop flow (`electron/drive-auth.js`):** uses PKCE S256 over a local loopback callback with the least-privilege `drive.file` scope (Ledger can only access the `Ledger Backups/` folder it creates). OAuth credentials and tokens are stored encrypted via Windows DPAPI (`safeStorage`) outside `ledger.db` and backups.
  - **Smart incremental sync (`electron/drive-backup.js`):**
    - Uploads a verified SQLite `VACUUM INTO` snapshot to `Ledger Backups/ledger.db` (updated in place) and `Ledger Backups/history/Auto YYYY-MM-DD.db`, skipping unchanged databases via SHA-256.
    - Uploads only new or changed trade/alert screenshots into `Ledger Backups/screenshots/` (append-only — never deletes screenshots from Drive; uses resumable uploads for files over 4 MB).
    - Keeps 14 daily snapshots plus 12 monthly snapshots in `history/` and moves older copies to Google Drive Trash.
    - Downloading `Ledger Backups/` from Google Drive produces a folder directly restorable via **Restore from a folder (or Drive download)…**.
  - **Daily schedule with wake catch-up:** defaults to **23:00 (11:00 PM)** local time; if the PC was asleep at 23:00, Ledger catches up automatically on wake/start and still runs again at the next 23:00 slot.
  - **Tests:** added `tests/drive-backup.test.js` covering OAuth PKCE loopback, token refresh/`invalid_grant`, schedule & catch-up logic, incremental screenshots, resumable upload, retention pruning, and self-healing state rebuild.

## 1.25.1 — 2026-12-25
- **Audit fixes across bridge (`LedgerBridge 2.32`), backend, SES capture, analytics, and UI:**
  - **MT5 bridge (`LedgerBridge 2.32`):** stopped overwriting first-fill `riskMoney` on netting scale-ins so `Ingestor.scaledRisk()` no longer double-scales risk and R on close; added `H3`, `H6`, `H8`, `H12`, `W1`, and `MN1` to `ParseTf()` so multi-candle what-if stops work on higher timeframes.
  - **Import & backend accuracy:** fixed English thousands-separator parsing (`10,000`, `1,500`) in CSV/HTML imports while keeping European semicolon comma-decimals; `Ingestor.recommendation()` now excludes archived accounts when `archivedInStats` is off and invalidates on account changes; `onClose()` no longer shrinks MAE/MFE captured by `onUpdate()`; `restoreNewestCopy()` retries transient file locks and returns errors cleanly instead of crashing startup; `CalendarWatcher` notifies the UI when coverage expands with zero new events.
  - **SES screenshot capture & cleanup:** saving the Reject prompt without picking a reason no longer triggers OneDrive original deletion; `ses-capture` now filters alerts through `countedAlerts()` (honouring `scannerOff`), backs off background cleanup retries instead of spawning PowerShell every 4 seconds, and marks detached rows when an alert screenshot is removed; trade screenshots now include `created_at` so shared SES screenshots sort chronologically in Trade review.
  - **UI & analytics polish:** fixed `regimeCount` tab count on **Edge**, fallback COIL/regime badges when viewing a trade outside the active filter in **Trade review**, end-of-day `.999` ms filter timestamps (`lib.js`, `Returns`, `Ruin`), `Import` stop-loss help text, `UKOIL` currency mapping (`USD`) in `regime.js`, and `ruinPct` clamping in `ruinByRisk()`.

## 1.25.0
- **SES screenshots.** The Windows app watches OneDrive Pictures/Screenshots for MT5 PNGs such as `UK100M12.png`. Existing files are skipped on first use. New or overwritten images match by symbol and timeframe within five minutes of an alert. Review ambiguous matches in **Rejected trades → SES capture inbox**. Unmatched files stay untouched.
- The gallery keeps distinct images and shares them with linked trades. A manual Taken, Rejected, Missed or journal save can remove the verified original from OneDrive, including synced devices. Automatic decisions and Later leave it alone. If MT5 overwrites a file before Ledger reads it, only the surviving version can be recovered.
- For an isolated test, set `LEDGER_DATA_DIR`, `LEDGER_BRIDGE_DIR` and `LEDGER_SCREENSHOT_DIR` to separate disposable directories. Development builds leave screenshot monitoring off unless an absolute test folder is supplied.

## 1.24.0 — 2026-12-23
- **Auto-labeling spec (schema 12):** mechanical read-time labels with zero manual tagging (frozen definitions: `2026-12-23`):
  - **COIL window fix (`shared/coils.js`):** logged COIL trades now require `coil_utc <= open_time < deadline`, where `deadline` is the first candle close boundary of the matched SES alert's signal timeframe strictly after `coil_utc` (aligned via `candle_open_utc`; no `-2m` pre-alert allowance). Inferred pre-2.07 fallback remains separate (`kind: 'inferred'`).
  - **MT5 economic calendar (`events` table + `shared/events.js` + `CalendarWatcher`):** ingests `calendar-ledger.json` written by `SesCompanion 1.22+` (all 10 SES currencies, `-35/+14` days + one-time `InpLedgerBackfillDays` seed). Configurable folder in **Settings → Scanner alerts**. Idempotent upsert by `event_key`; updates actuals when released; tracks explicit coverage windows so uncovered dates return `unknown` (never `clear`).
  - **Regime & context labels (`shared/regime.js`):** derives `eventProximity` (`pre-event` 0–30m before, `post-event` 0–60m after, `clear`, `unknown`), `eventName`, `cbWeek` (≥3 central-bank rate decisions in London Mon–Sun week), `holiday` (calendar all-day UK/US holidays with fallback table), `alertBurst` (≥5 SES alerts in 60m after ≤1 in prior 2h), `alertsTodayBefore`, `csmAligned`, `decisionLatencyBucket`, `stochBucket`, `closePctBucket`, and `pdhRoomBucket` (from new nullable `alerts.pdh_room_r`, logged by `SmaEngulfScanner 2.09+`; legacy 20-column headers with appended 21st column are supported).
  - **UI & AI tools:** muted regime badges, filters, and CB-week/holiday calendar markers in **Trade review & diary**; **Regime & labels** slice tab in **Edge** (COIL slice counts logged events only, keeping `minN` guards); `get_edge_verification` exposes `by_coil`, `by_event_proximity`, `by_cb_week`, `by_alert_burst`, `by_pdh_room`, and `by_decision_latency`.
  - **Tests:** added `tests/events.test.js`, `tests/regime.test.js`, real public `tests/fixtures/calendar-ledger.json`, and extended `tests/coils.test.js` with M5/M12 deadline boundary checks.
  - Note: Phase 2 (correlated open risk snapshot in `LedgerBridge`) is intentionally deferred per the spec's rollout order.

## 1.23.1 — 2026-12-23
- **Bug-fix release across analytics, backend, UI, and MT5 bridge (`LedgerBridge 2.31`):**
  - **Backup & restore safety:** `swapInJournal()` and `restoreNewestCopy()` move `ledger.db`, `-wal`, and `-shm` aside before swapping and restore them on failure; `inspectDb()` runs `PRAGMA quick_check`; backup temp files are always cleaned up; zip allowlist rejects `screenshots/.` and `screenshots/..`.
  - **Data accuracy:** fixed SQLite scalar `MAX()` wiping alert `mfe` to `NULL` on partial updates; `onUpdate()` no longer overwrites closed trades or shrinks MAE/MFE; `onDeal()` handles `inout`; `onClose()` falls back to saved `risk_money` for netting scale-ins; `AlertsWatcher` reads scanner CSV/JSON files with BOM-aware UTF-8/UTF-16LE decoding instead of `latin1`; European semicolon CSV comma-decimals and ISO `Z`/`±HH:MM` timezone suffixes now import correctly.
  - **Analytics & statistics:** `stopsToR()` includes the commission offset `-(1 - k)`; `growthRates()` and `projectGrowth()` preserve `Infinity` without `1e9` interpolation leaks or `-Infinity * 0` `NaN` CIs; `normalizeSymbol()` / `classifyMarket()` strip leading broker prefixes and avoid crypto prefix false positives; `coils.js` enforces `minCount` and excludes crypto 6-char pairs from inferred clusters; `setupsOf()` merges oil/index aliases by normalised symbol; `flipProblem()` rejects dual-risk and negative `from` bands; `flipOdds()` clamps equity at `0`; `bandRisk()` formats non-USD account currencies; `monteCarlo()` preserves `.path` on all summary columns; `riskAdjusted()` keeps `Infinity` Sortino/Calmar draws; `pathMetrics()` avoids `1e-12` SD artifacts; `metricDomain()` filters non-finite bounds; `journal-tools.js` fixes end-of-day `.999` ms, invalid dates, and archived-account screenshot lookup.
  - **UI reliability:** added error handling in Ask AI and Entry/Exit/Reject prompts so IPC failures never wedge buttons or chat state; `Review.jsx` opens archived-account trades from Rejected alerts, clears stale `rule_break_ids` when unchecking "Rules reviewed", shows `fee` in costs, and fixes badge keys and diary unmount save feedback; `FlipEditor` keeps blank band 1 instead of rewriting band 2 to `$0`; `Toast` timer no longer resets on 15 s ticks; fixed sign/color wording in `Execution.jsx` and `Returns.jsx`, negative axis math in `Flip.jsx`, `useLater` deps in `Ruin.jsx`, MC guard in `Normality.jsx`, silent terminal badge in `Settings.jsx`, missing tool labels in `AskAI.jsx`, and note sync in `Alerts.jsx`.
  - **MT5 bridge (`LedgerBridge 2.31`):** waits up to 6 passes for timeframe bar sync before locking a multi-bar swing stop; uses 2-step `FromUtcMs()` across US DST transitions; uses `TimeGMT()` in `HoldGuard()`; updates `riskMoney` on netting scale-in; counts `DEAL_ENTRY_INOUT` in `ReportPartials()`.
  - **Security & hygiene:** tightened production `will-navigate` check, guarded `checkRejected()` settings read during DB close, added `fs.watch` error handler and stopped deleting failed inbox files in `BridgeWatcher`, rejected `.bmp` screenshots cleanly in AI/MCP, and fixed `claude-connector.js` key-order comparison and repair notification.

## 1.23.0 — 2026-12-23
- **Auto-label COIL trades and COIL days** (schema 11):
  - Ingests `<server>_coils.csv` written by `SmaEngulfScanner 2.07+` into a new `coils` table, keeping logged events separate from retroactive inferences.
  - **Logged (`certain`):** solid amber `COIL <CCY±> (N)` chip when a trade matches a logged `COIL 3+` alert (same pair in the coil list, matching currency direction bias, opened within 2 min before to 30 min after the alert).
  - **Inferred (`inference`):** dashed amber `COIL~ <CCY±> (N)` fallback for trades taken before `2.07`, triggered when 3+ distinct 6-char pairs fired SES alerts sharing that currency and direction bias within 30 min.
  - **COIL day label:** days with at least 2 COIL trades and ≥ 50% COIL share display a `COIL day · X/Y` badge in the **By day** header, a `COIL` stat in the day summary strip, and an amber bottom marker in the calendar.
  - Added a **`COIL (N)`** filter chip in **All trades** and COIL badges inside the trade viewer.

## 1.22.0 — 2026-12-09
- **Full-app UI & content upgrade across all 16 remaining pages:**
  - **Shared design primitives:** consistent top-right `VerdictBadge` status pills, inline 95% confidence range bars (`MiniCI`), sample/budget progress bars (`ProgressBar`), collapsible `DetailsCard` drawers, compact toolbars, and tabbed cards across every page.
  - **Four Questions (*Edge*, *Sizing*, *Execution*, *Normality*):** top KPI strips with live confidence & sample-progress bars, promoted rolling expectancy and tabbed slices on *Edge*, compact controls & stacked currency warnings on *Sizing*, side-by-side `Rules followed vs broken` and direct cost link on *Execution*, and tabbed Monte Carlo results on *Normality*.
  - **Deeper Analysis (*Returns*, *Ruin*, *Compare*, *Costs*, *Patterns*, *Optional*, *Ask AI*):** *The short answer* moved to the top of *Ruin* (with glossary collapsible), cost/pace KPI strips at the top of *Costs* and *Returns*, tabbed families on *Patterns*, readiness progress bars on *Optional*, and grouped starter prompts on *Ask AI*.
  - **Trades & App (*Rejected trades*, *Accounts*, *Trade review*, *Import*, *Settings*):** untagged-alerts shortcut and visual rejection-reason slice bars on *Rejected trades*, gradient balance + Equity/Drawdown toggle on *Accounts*, clickable incomplete-trades pill and daily summary strip on *Trade review*, highlight cards and MT5/CSV guides on *Import*, and a 6-tab *Settings* layout with live MT5 health status banner.

## 1.21.0 — 2026-12-09
- **Overview dashboard redesign:**
  - **Edge verdict pill** in the top-right header (`Confirmed edge`, `Edge inconclusive`, `Negative edge`, or `Insufficient data`, with `<Certain />`).
  - **Needs-attention action strip** appears at the top only when you have pending trade confirmations/screenshots, untagged rejected scanner alerts, or closed trades missing stop-loss R.
  - **Open trades promoted** above the KPI strip whenever positions are open.
  - **Six Hero KPIs** led by **Expectancy** with an inline 95% confidence range bar against zero, alongside Net result, Win rate (with break-even %), Profit factor, Max drawdown, and Decisions.
  - **Equity curve / Drawdown toggle + Recent decisions:** smooth gradient **Cumulative R** / **Drawdown** chart toggle paired with your 7 most recent closed decisions (one click to Trade Review).
  - **Four Questions pulse strip:** 4 clickable summary cards linking straight into *1. Do I have an edge?*, *2. Using it efficiently?*, *3. How is execution?*, and *4. Is curve normal?*.
  - **Collapsible risk & reading drawer:** keeps all 6 risk-adjusted ratios (Sharpe, Annualised Sharpe, Sortino, Annualised Sortino, Calmar, SQN with 95% bootstrap ranges) and the full plain-language reading one click away with a live summary preview.
- **Slim collapsible filter bar:** replaced the permanent two-row filter bar with single-row quick presets (**All · This month · 3M · Last 50 · Last 100**) and a **Filters** drawer toggle showing active filter count and pills.

## 1.20.1 — 2026-12-01
- **Oil alerts now find their trades.** SmaEngulfScanner names its oil rows XTIUSD and XBRUSD, while Ledger stores
  trades on them as USOIL and UKOIL, so an oil alert never matched the trade that answered it: it counted as rejected,
  Ledger asked "not taken: why?", and a setup marked taken by hand had no actual R. Alerts are now matched by the same
  normalised name as the trades. The other pairs, metals and indices (JP225 / JPN225 included) already matched.
  - Your XTIUSD SELL of 23 Nov (marked taken by hand) now links to its trade, so its +1R counts in *taken setups'
    actual R*. Nothing in the journal is changed; the match is worked out each time.
  - An oil alert's what-if R uses the commission ratio of your oil trades, not the median of all trades.

## 1.20.0 — 2026-11-23
- **Size from a date** (Using it efficiently? → *Use decisions from*): the recommended risk per trade (Kelly, the
  budget, last month's change) is worked out from your closed decisions since the date you pick, so a learning period
  or an older version of your method no longer weighs on it. *All trades* goes back to every decision.
  - **One recommendation everywhere:** the sidebar's risk per trade, the entry prompt's warning, the planned risk
    stored on new trades, Returns and Risk of ruin's default risk, the account flip's odds and pace, and Ask AI and
    the Claude connector (`get_sizing` says which date it used).
  - The trades themselves stay in the journal and on every other page; the filter bar still doesn't change sizing.
  - Fewer decisions since the date than the minimum sample are flagged: too few to confirm an edge, so expect the
    test size.

## 1.19.0 — 2026-11-21
- **Account flipping** (Settings → Accounts → **Flip plan**): grow a small account into a large one on balance bands,
  each with its own risk per trade, a fixed amount or a % of the balance (e.g. under $2,000 risk $100; from $2,000
  risk 4%; from $10,000 risk 2%), a start balance and a target. A flip plan starts from a chosen day like any plan,
  and a later plan ends it.
  - **Planned risk per band:** each trade's planned risk is the band its balance at entry falls in, both ways: after a
    drawdown below a level, the band under it applies again. The entry prompt warning, open trades, Trade review and
    Execution's *risk on plan* check against it and name the band.
  - **Accounts → Account flip:** progress from the start balance to the target, the band in force now and its risk in
    $ and %, the next switch and the level where the band below returns, results since the start, and the balance
    path with the band levels and the target.
  - **Odds of the flip:** the plan replayed with your own decisions (each run on a plausible edge, trades one at a time
    at your pace): the chance of reaching the target within 3 months to 2 years with its 90% range, the weeks it takes,
    the chance of running out (a fixed amount can empty an account, a % can't), the balance at the end and which bands
    the runs reach.
- Ask AI and the Claude connector: `get_account_flip`, and `get_trade` names a trade's flip band.
- **Journal upgrade (schema 10):** the account plan gets `bands`, `target` and `start_balance`. Existing plans are kept;
  a copy of the journal is kept first, as with every new version.

## 1.18.1 — 2026-11-14
- **FX volatility at entry is removed again** (Galib's choice): 1.18.0's FXVolIndex figures on each trade, the line and
  tags in Trade review, the *Volatility* tab on Compare, the *Volatility* filter, the AI tools' volatility fields and
  groupings, and the Settings line are gone. Ledger is as it was in 1.17.0.
- **Journal:** the table of FXVolIndex's daily figures (`fx_vol_days`) is deleted when 1.18.1 first opens the journal.
  Trades and everything else are untouched; a copy of the journal is kept first, as with every new version.
- FXVolIndex 1.06 can stay on its chart: Ledger no longer reads its daily file.

## 1.18.0 — 2026-11-13
- FX volatility at entry on every trade, from FXVolIndex 1.06's daily figures. Removed again in 1.18.1.

## 1.17.0 — 2026-11-11
- **BandReversalScanner alerts** arrive in Rejected trades beside SmaEngulfScanner's, within about a second of being
  sent (Ledger watches `Common\Files\BandReversalScanner` as it does SmaEngulfScanner's folder).
  - **Kept apart:** each alert knows its scanner. The two scanners' alerts never form one setup, and the same pair,
    timeframe and candle from both are two alerts. A trade still answers an alert from either.
  - **Rejected trades:** with both scanners in the journal, a switch shows *Both scanners*, *SmaEngulfScanner* or
    *BandReversalScanner*; the figures follow it. A *Scanner* column ("SMA engulf" / "Band reversal") shows which
    scanner each setup came from, and so does the day view in Trade review & diary when a day has both.
  - **Details:** a BandReversalScanner alert shows the band it closed beyond and how wide the bands were; the "why not
    taken?" prompt and its notification name the scanner.
- **Each scanner on or off** (Settings → Scanner alerts). Off: Ledger stops reading its alerts, asking why and warning
  about it, and leaves its alerts from while it is off out of every figure, the AI tools and the bridge's what-ifs.
  Alerts from before stay. Both are on by default.
- **Its own link:** with BandReversalScanner 1.02 (mt5-indicators), the two check on each other as SmaEngulfScanner
  does: a sidebar line *Band reversal · live · n today*, and *Ledger OK* on the scanner's info line. The sidebar shows a
  line per scanner (SmaEngulfScanner's now reads *SMA engulf · live · n today*).
- Ask AI and the Claude connector: `get_rejected_trades` reports both scanners combined with each one's figures
  (`by_scanner`), or one alone (`scanner`).
- **Journal upgrade (schema 8):** alerts get a `scanner` column (every alert so far is SmaEngulfScanner's) and
  BandReversalScanner's `band` / `width_x`. A copy of the journal is kept first, as with every new version.

## 1.16.0 — 2026-11-10
- **Automatic backups.** Ledger keeps a copy of the journal every day in the data folder's `backups` folder (the last
  14 days and one a month for a year), and one before a new version first opens it. Each copy is checked before it
  counts. Settings → App shows the last copy and opens the folder.
- **A damaged journal can be put back.** If the journal is damaged or can't be opened, Ledger offers to put back the
  newest good copy when it starts; the damaged files are kept in `backups`, not deleted.
- **Log file:** `<data folder>/logs/ledger.log` records what Ledger did and any errors (Settings → App → Log file).
- **A screen that hits a bug shows the problem** in its place, with *Try again*, instead of a blank window. The rest of
  Ledger keeps working.
- Under the hood: a code checker (`npm run lint`) and a screen test that opens every page and prompt on a made-up
  journal (`npm run test:ui`); the development helpers and the AI tool definitions moved into their own files.
- No journal upgrade needed.

## 1.15.0 — 2026-11-07
- **Archive accounts you no longer use** (Settings → Accounts, **Archive** beside each account; it replaces the old
  *active* tick box). An archived account leaves the account lists: Settings, the Accounts page table, the Account
  filter and live exposure. Its trades stay in the journal.
  - They still count in every statistic by default, since leaving out the accounts that went badly would flatter the
    results. **Count archived accounts in the statistics** (under *Archived accounts*) leaves them out of every page,
    Ask AI and the Claude connector when turned off.
  - The Accounts page still shows an archived account's own history (*Show archived accounts*).
  - **Restore** brings an account back, and so does a new trade on it.
- Ask AI and the connector see which accounts are archived (`get_summary_stats`, `get_costs`, `get_consistency`).
- No journal upgrade needed.

## 1.14.0 — 2026-11-07
- **Trading costs** (new page under Deeper analysis): what commission, swap, fees and the spread cost on each account,
  and how much of your gross profit they take.
  - *Accounts side by side:* gross P/L, commission, swap, fees, paid costs and net in each account's money; paid costs
    as a share of gross profit and of what the winning trades made; per trade in R (gross and net expectancy with 95%
    ranges, paid costs, the spread and entry slippage, the all-in cost); commission per FX lot, average spread and
    median stop.
  - *Same ideas on two accounts:* on the trades both accounts took (e.g. copied from FTMO to Fusion), the gap in R per
    idea with its 95% range, split into the spread, slippage, commission and the rest (exits, copy timing, prices).
  - *Details for one account:* gross vs net trade by trade, costs by stop size (FX and metals) and by instrument.
  - The spread and entry slippage are already inside gross P/L, so they are estimates from the spread and requested
    price when each trade opened, never added as a second charge.
- Ask AI and the Claude connector get the same figures as `get_costs`.

## 1.13.0 — 2026-11-06
- **An account's planned risk can be a fixed amount** (Settings → Accounts, the new **% / $** switch): e.g. FTMO $125 per
  trade, Fusion 0.5%. Like a % plan it is dated, and a new value applies from its day on. The amount includes
  commission, like R; each trade is checked against it (entry prompt warning, open trades, Trade review,
  *Risk on plan*), and Settings shows what it is as a % of today's balance.
- R is still measured from each trade's own stop.
- Journal schema 7: plans already set as a % are kept.

## 1.12.0 — 2026-11-04
- **Planned risk per account** (Settings → Accounts): set each account's risk per trade, e.g. FTMO 0.13% and Fusion
  0.5%, from a chosen day. A new value applies to trades opened from that day on; earlier trades keep what they had,
  and removing a value brings back the one before it. Accounts without one use the recommended risk, as before.
- R is still measured from each trade's own stop. The plan is what its risk is checked against: the entry prompt's
  warning, the open trades on Overview, Trade review ("planned for this account") and *Risk on plan* on
  *How is my execution?*.
- Journal schema 6 (`account_risk`). The AI's `get_trade` says whether the planned risk is the account's plan or the
  recommendation at entry.

## 1.11.2 — 2026-11-03
- **Trade review: the planned R follows your TP.** The Exit box's "planned" target was always worked out from the
  first TP, so moving the TP didn't change it. It now uses the latest TP and shows the first one beside it once it
  has moved ("planned 3.37R (was 2.23R)"), or "no target now" if the TP was removed. 1R is still the stop at entry.
- *Stop / target* shows the latest (or last, once closed) stop and target beside the ones at entry when they moved.

## 1.11.1 — 2026-11-03
- **Keeps the PC awake while a trade is open** and MT5 is running (Settings → App, on by default). On 2 November the
  PC went to sleep from idle with a trade open on two accounts; the FTMO trade was closed from the phone at 01:15, but
  TradeRelay could only close its Fusion copy when the PC briefly woke at 04:00, at a different price (−0.85R vs
  −0.50R). The screen still turns off and locks; closing a laptop lid or choosing Sleep still sleeps. Settings shows
  what it is doing now.

## 1.11.0 — 2026-10-29
- New page **Compare sessions & times** (Deeper analysis): your results side by side by market session (Asia, London,
  London–NY overlap, New York, late), time of day (2-hour blocks or hourly) or day of week.
  - One row per group: decisions and their share, win rate and expectancy with 95% ranges, profit factor, net R,
    average win and loss, max drawdown, and whether it is better or worse than the rest. That verdict allows for
    every group being tested at once, and groups under the minimum sample are greyed with "not enough data".
  - Net R and expectancy charts per group.
  - **Head to head:** any two groups side by side with their equity curves and the difference in expectancy with its
    95% range.
- **Sessions follow each market's own clock**, so London and New York move with their own daylight saving. Today's
  hours on your clock are shown on the page and in the filter. The pattern scan's session view uses the same
  definition (it was fixed UTC hours).
- **Filter bar: a second row, "When":**
  - **Time of day:** only trades opened in chosen sessions and/or between two hours of your clock (22:00 to 02:00
    wraps past midnight).
  - **Dates:** one-click ranges (today, this or last week, this or last month, last 3 months, this or last year)
    beside the From and To dates.
  - **All trades / Last 50 / Last 100:** only your most recent trade decisions that match the other filters.
  - Every filtered page follows them, Compare included.
- AI: new tool `get_comparison`; the AI tools' filters take `sessions`, `hour_from` and `hour_to` too.
- Fixed: the explanation list on Overview showed in two squeezed columns (a Risk of ruin style leaked onto it).

## 1.10.0 — 2026-10-28
- **Live link with SmaEngulfScanner (1.21).** Ledger watches the scanner's folder, so an alert is on *Rejected
  trades* about a second after it is sent (it was up to 10 s). Both sides now check on each other every 10 seconds:
  - The scanner writes a heartbeat (`<server>_scanner.json`) and shows Ledger's state on its info line: *Ledger OK*,
    *LEDGER OFF*, *LEDGER BEHIND* or *RESTART MT5*.
  - Ledger writes its own (`ledger.txt`) and shows the scanner in the sidebar (*Scanner 1.21 · live · n alerts
    today*). It turns red with a Windows notification (at most once an hour; Settings → Scanner alerts) when the
    scanner stops while MT5 is open, an old copy is still running, its alert log is off, or a newer version is
    installed than the one running.
- **Old scanner copies lose nothing:** the "alert" rows of the scanner's older every-signal log (`<server>.csv`) are
  read too, with the same ids. This brings in the 46 alerts of 27 October, which an MT5 that hadn't reloaded the
  scanner wrote there.
- **Why not taken?** When an alert's window passes with no trade, a prompt asks for a reason, a note and a screenshot
  (Ctrl+V). *Later* leaves it in a new gold count beside *Rejected trades*; *I took it* marks it taken. Setups on the
  page take screenshots too.
- **Bridge version check:** a terminal still running an older bridge than this Ledger installs shows in the sidebar
  and in Settings → MT5 connection ("Install into all, then close and reopen MT5").

## 1.9.0 — 2026-10-27
- New page **Rejected trades** (Trades): every SmaEngulfScanner alert, read from its alert log
  (`Common\Files\SmaEngulfScanner\<server>_alerts.csv`) every 10 seconds, recorded as taken or rejected.
  - Taken when a trade on the same pair and direction opens from 2 minutes before to 30 minutes after the alert, on
    any timeframe (both settable); otherwise rejected. Any alert can be set by hand.
  - Alerts of one move on neighbouring timeframes form one setup and count once.
  - A reason for each rejected setup from an editable list (Settings → Reject reasons), and a note. "Missed (not at the
    screen)" is kept apart from deliberate rejections.
  - **Do my rejections save R?** Taken and rejected setups compared by the same rule (in after the alert, stop just past
    the alert candle, out at your typical target or the stop, commission included), with 95% ranges and a verdict;
    your actual results beside them; results by reason.
- Each day in *Trade review & diary* lists that day's scanner alerts with their status and reason.
- MT5 bridge 2.2 works out what each alert would have made from price history, including past alerts. Install it with
  *Settings → MT5 connection → Install into all*, then in each MT5 Navigator → Services → right-click LedgerBridge →
  Stop, then Start (or restart MT5).
- Ask AI and the Claude connector get the same figures through a new `get_rejected_trades` tool.

## 1.8.0 — 2026-10-22
- *Trade review* and *Diary* are one page, **Trade review & diary**, built for reviewing trades one by one on a
  small screen (tested at 1280×672, a 1080p laptop at 150% scaling).
  - Day view: click any day in the calendar to see its trades (with screenshot thumbnails) and its diary side by
    side. Calendar days show net R per trade idea, no longer summed across accounts (one +1R idea on three accounts
    showed +3R), their numbers no longer clip, and a dot marks days with a diary entry.
  - Trade view: the screenshot sits beside the details and stays in view while they scroll. Previous / Next, the
    ← → keys and a strip of the day's trades move through them; Esc goes back. Add confirmations, Exit review and
    Edit are in the top bar; the day's diary is folded at the bottom.
  - One row and one review per trade idea: an idea on three accounts is no longer reviewed three times. Account
    tabs show each account's prices, costs and result. A screenshot added here goes to every account of the idea.
  - Unsaved diary notes are saved automatically when you leave the day. *All trades* keeps the full sortable log.
- *Risk of ruin & drawdown* rewritten in plain words: your settings (look ahead 3/6/12/24 months), a picture of
  what ruin and drawdown mean, a short answer with rule-of-thumb labels and "about 2 in 100", a "What if I risk more
  or less?" table, and a table of how deep drops get. The long-run figure, charts and method are folded under
  *More detail*. Same calculations as 1.7.0.

## 1.7.0 — 2026-10-21
- New page *Risk of ruin & drawdown* (Deeper analysis): how likely the account is to fall a given distance at a
  risk per trade you choose (default the recommendation; one click tries the full budget of N trades at once).
  - Risk of ruin: the chance of falling the ruin level below today's balance within a horizon (default one year
    of decisions at your pace) and in the long run, the share of plausible edges that shrink the account at that
    risk, and how many full stop-outs in a row it takes. A chart shows how the chance climbs with risk per trade,
    marking the recommendation and full Kelly.
  - Risk of drawdown: the deepest fall to expect (median run, 1 in 4, 1 in 20, 1 in 100), your own history's
    deepest drawdown replayed at that risk, and a chart of the chance of falling at least each depth.
  - A table for 5% to 50%: chance of that drawdown from a high and of that fall below today's balance, stop-outs
    in a row, the gain needed to recover and how many decisions that takes at your average growth.
  - Every run first redraws a plausible edge from your decisions, so each chance has a 90% range that includes
    not knowing the edge exactly, not only luck.
- New setting *Ruin level* (default 10%), also editable on the page.
- *Using it efficiently?* links to the new page. Ask AI and the Claude connector get the same numbers through a new
  `get_risk_of_ruin` tool.

## 1.6.2 — 2026-10-19
Fixes from a full review of the app.
- Claude connector: works when Ledger is installed under a folder with a space or accent in its name (e.g. a
  Windows user called "John Smith"); it failed to start there.
- Restore: the backup is staged next to the journal and swapped in with one rename, retrying for a few seconds if
  OneDrive or the Claude app holds the file. If it still fails, the journal is left as it was and Ledger restarts
  on it, instead of staying open with a closed journal.
- A close reported twice (bridge restart, or two bridges at once) keeps a held-to-plan result already received
  and no longer shows the exit prompt again.
- Returns & compounding: with a date filter, the trading pace is measured up to the filter's last day, not today.
  The risk per trade now follows the recommendation when it changes.
- The planned risk stored on new trades uses R including commission for scaled-in trades, like the screens.
- Trade review: the original stop accepts a comma decimal (1,0850) and refuses text that is not a price instead of
  silently clearing the stop and R. Sorting the log with empty values is consistent. "Incomplete (n)" follows the
  page filter.
- Bridge heartbeats refresh only the MT5 status and balances, so the screens no longer reload every trade and
  re-run their statistics every 30 seconds per terminal.
- A trade event that fails is retried for a few seconds before it is set aside.
- Exit prompt: a double click no longer saves twice (duplicate screenshots).
- CSV import: an account without a server name joins an existing login only when exactly one account has it.
- Gold and silver slippage in pips uses 0.10 / 0.01 whatever the broker's digits (journal recomputed once on
  first start, after a copy is saved in backups).
- AI reviews and the AI's "today" use your local date, not UTC.
- Close-by partial closes are flagged as partial closes. Clearing a number field restores its value instead of
  committing 0.
- MT5 bridge 2.1: trade times before a broker's clock change are converted with that period's offset (New York
  close servers), not today's; a timer no longer stalls after 49 days of uptime. Install it with *Settings → MT5
  connection → Install into all*, then in each MT5 Navigator → Services → right-click LedgerBridge → Stop, then
  Start (or restart MT5).

## 1.6.1 — 2026-10-19
- MAE / MFE fixed. They now always reach the prices the trade was actually filled at (exit and partial closes):
  MT5's tick history on the PC can miss the broker quote a stop or target filled on, so 9 of 23 stop-outs never
  showed the stop being reached and 5 of 14 target hits never showed the target.
- MAE / MFE are shown in stop distances again: reaching the initial stop = −1.00, a move of twice the stop
  distance in your favour = +2.00. Since 1.4.2 they had been scaled into R including commission, so a clean
  stop-out read about −0.86. Results stay in R including commission. Exit efficiency, profit given back and the
  best-point chart convert the excursion to R before comparing it with the result.
- First start recomputes the journal once (a copy is saved first in the data folder's backups folder).
  CSV export columns renamed `mae_stops` / `mfe_stops`.

## 1.6.0 — 2026-10-18
- New page *Returns & compounding* (Deeper analysis): how fast the account compounds at a risk per trade and pace
  you choose (defaults: the recommended risk and your history's pace).
  - Growth per decision, week, month and year (CAGR) and time to double, each with a 95% range, plus what 0.1R
    more or less per decision is worth in a year.
  - A one-year projection that redraws your edge in every run (switchable), so thin data gives honestly wide
    ranges: fan chart and a table for 1 week to 1 year, chance to double, chance of being down over 10%.
  - Your actual weekly, monthly and yearly returns at the chosen risk, with a month-by-year grid.
  - Each account's real % per week or month from its own balance, unaffected by deposits and withdrawals.
- Ask AI and the Claude connector get the same numbers through a new `get_returns` tool.

## 1.5.1 — 2026-10-18
- *Is my curve normal? → Range of outcomes*: the one-line "stability of returns" tiles are replaced by a card for
  each Monte Carlo metric (stability, return ÷ max drawdown, max drawdown, Ulcer, Sharpe, Sortino, total return,
  losing streak, time underwater). Each card says what the metric measures, gives the median run, the middle 90%
  and the best/worst run, draws the runs against rule-of-thumb zones with the share of runs in each, and reads
  the numbers in plain words (e.g. whether up or down is close to a coin toss, what a 1-in-20 losing streak costs
  at your risk per trade). The five-run table stays, with a note on why its numbers differ from the cards.

## 1.5.0 — 2026-10-17
- The MT5 bridge is now a service (LedgerBridge 2.0) instead of an EA on a chart. It runs in the background,
  so closing charts, switching profiles or applying templates can no longer stop it, and MT5 starts it again by
  itself every time the terminal opens. Set up once per terminal: *Settings → MT5 connection → Install into
  all*, then in MT5 Navigator → Services → right-click LedgerBridge → Add service. Installing removes the old
  TradeJournalBridge EA files; take the old bridge off its chart.
- When MT5 starts, the bridge reports trades that opened and closed while it was not running (e.g. a pending
  order that filled and hit its stop while MT5 was closed). Before, only an MT5 report import found those.
- Requested price for market orders is now the quote when the order reached the server, read from tick history.
- Ledger checks every minute which MT5 terminals are open. One that is open with no bridge reporting for
  2 minutes gets a Windows notification (at most once an hour) and the sidebar turns red; Settings → MT5
  connection shows each terminal as recording / not recording.
- Fix: at start-up, old heartbeat files no longer show a terminal as connected for a minute and a half.

## 1.4.2 — 2026-10-17
- 1R now includes commission: it is what a trade loses if its initial stop is hit, commission in and out included,
  the way QuickLot sizes a trade. A full stop-out is -1R (it showed about -1.1R on FX), and the actual risk % now
  matches the planned 0.5% instead of reading about 0.46%. MAE, MFE, slippage, held-to-plan and the planned R
  of the target use the same unit. Indices without commission are unchanged.
- An open trade's risk includes an estimate of its commission (the EA does not report it until the close): the
  median commission per lot of the account's last trades on that symbol, else that market. Trade review shows the
  split, e.g. "$49.43 ($43.81 to the stop + $5.62 commission)". CSV export has a new risk_incl_commission column.
- Journal format 3: on first start every trade's R is recomputed once. A copy of the journal as it was is saved
  first in the data folder's backups folder ("Before upgrade to 1.4.2 ….db").

## 1.4.1 — 2026-10-15
- Import closes missed trades: a trade the EA recorded as opened but never saw close (the bridge had been removed
  from its chart) used to be skipped by an MT5 report import and stayed open. It is now closed from the report,
  keeping what the EA recorded at entry; the Import screen says how many were closed and suggests checking the bridge.
- Bridge EA 1.1: when it restarts and catches up with trades that closed meanwhile, MAE/MFE are scanned up to the
  close time in as many chunks as needed, and never include prices after the exit or the live quote (1.0 could
  record a worst price beyond the stop from ticks after the close). Install it with *Settings → MT5 connection →
  Install into all*, then re-attach it.

## 1.4.0 — 2026-10-13
- Confidence score: the entry prompt has a 1–10 row (1 = low, 10 = high), optional, saved for every account's
  fill of the idea. It shows in Trade review (badge and editor), the CSV export and the Claude tools.
- New analysis on the renamed *Confidence & fundamentals* page: does confidence predict results? Rank correlation
  with R and its 95% range, and expectancy for low (1–4), medium (5–7) and high (8–10) confidence. Appears once
  30+ decisions carry a score; each band needs 30+ of its own.
- Journal format 2: existing journals get the new column automatically on first start; nothing else changes.

## 1.3.4 — 2026-10-11
- Setup timeframe from the order comment: when the comment names a timeframe (the QuickLot position sizer writes
  e.g. "h4" or "m20"), Ledger selects it for the trade instead of guessing from the open charts. The entry prompt
  shows "from order comment" and the timeframe can still be changed. MT5 report imports read the opening order's
  comment the same way; CSV imports accept optional `timeframe` and `comment` columns.

## 1.3.3 — 2026-10-10
- Claude desktop connector stays installed: Claude desktop rewrites its config (e.g. on quit) and erased the
  entry if it was added while Claude was open. While the switch is on, Ledger now watches the config and puts the
  entry back within a second. Settings shows whether the entry is present, with clearer restart steps.

## 1.3.2 — 2026-10-10
- Entry timeframes widened to every MT5 timeframe from M5 to monthly (M5, M6, M10, M12, M15, M20, M30, H1, H2,
  H3, H4, H6, H8, H12, D1, W1, MN1). The EA pre-selects the lowest open M5–MN1 chart of the symbol.
- Repo made self-contained: spec, user guide and design mockup in `docs/`, setup and release steps in `README.md`,
  working notes in `CLAUDE.md`.

## 1.3.1 — 2026-10-10
- R calculations fixed for scaling in: several fills of one idea on one account combine as total P/L ÷ total risk;
  ideas on several accounts are then averaged. Netting positions that are added to and stopped out give −1R.
- Import no longer guesses an initial stop when the opening order had none; the original stop can be entered by hand.

## 1.3.0 — 2026-10-08
- Switched the journal to higher-timeframe trading: entry timeframes M30 to monthly.
- Post-exit (held-to-plan) tracking default raised from 24 hours to 7 days (up to 90), set in days.
- EA reads tick history in 6-hour chunks (long trades, catching up after downtime) and skips weekend gaps.

## 1.2.4 — 2026-10-07
- Backup and restore use a single `.zip` (database, screenshots, manifest). Restore checks the file first and
  saves the current journal as a safety `.zip`. Older folder backups can still be restored.

## 1.2.3
- Annualised Sharpe and Sortino added, computed from daily R × √252 with 95% ranges.

## 1.2.2
- Overview: risk-adjusted returns (Sharpe, Sortino, Calmar, SQN with ranges) and a plain-language
  "What these numbers say" section.

## 1.2.1
- Equity-curve wording: below the expected range "warrants investigation for possible edge decay, execution
  deterioration, or a change in market conditions"; loss clustering above the 95th percentile is "a warning
  signal… not proof of either".

## 1.2.0
- Phase 3: pattern scan (time of day, day of week, confirmation combinations, Bonferroni-adjusted), fundamental
  alignment, HR/HRV analysis, diary. AI tools for all of them.

## 1.1.0
- AI analysis (spec 2.6): Claude desktop connector (local MCP server, read-only) and Ask AI panel with the user's
  own Anthropic or OpenAI key; weekly/monthly reviews.

## 1.0.1
- Tags and rules editor redesigned; restore from backup added.

## 1.0.0 — 2026-10-07
- Phase 1 and the four-question screens (spec 2.1–2.5): MT5 EA bridge, shared-folder import, SQLite journal,
  entry/exit prompts, trade review, core statistics, history import, settings, tray, start with Windows.
