# Ledger

A Windows desktop trade journal for momentum trading on M5 to monthly timeframes, across several MT5
accounts (prop and personal). A small MT5 service records every trade automatically; the app answers four
questions with confidence ranges: **do I have an edge, am I sizing it efficiently, how is my execution, and
is my equity curve normal.**

## Install

Download the latest version from [**Releases**](../../releases/latest):

| File | What it is |
|---|---|
| `Ledger-Setup-<version>.exe` | The app installer for Windows. It is unsigned, so SmartScreen asks first: *More info → Run anyway*. |
| `LedgerBridge.ex5` | The MT5 bridge service, compiled. Ledger installs it for you; this copy is for installing by hand. |
| `LedgerBridge.mq5` | The bridge's source code. |

1. Run the installer. The journal lives outside the program folder, so installing a new version keeps it.
2. In Ledger, open **Settings → MT5 connection** and click **Install into all**. This copies the bridge into
   every MT5 terminal on the PC. (By hand: in MT5, *File → Open Data Folder*, then copy `LedgerBridge.ex5`
   into `MQL5\Services`.)
3. Once in each MT5 terminal: open the Navigator (Ctrl+N), right-click **Services → Refresh**, then right-click
   **LedgerBridge → Add service → OK**.

That's the whole setup. From then on MT5 starts the bridge by itself every time it opens. Day-to-day use is in
[`docs/getting-started.md`](docs/getting-started.md).

## How it works

```mermaid
flowchart LR
  subgraph MT5["Each MT5 terminal"]
    S["LedgerBridge service<br/>no chart · starts with MT5"]
  end
  F["Shared folder<br/>Common Files / TradeJournal"]
  subgraph App["Ledger app"]
    J["Journal<br/>trades · R · prompts · statistics"]
    W["Bridge check<br/>every minute"]
  end
  S -- "trade events + heartbeat every 30 s" --> F
  F --> J
  F --> W
  W -- "MT5 open but no heartbeat" --> N["Windows notification"]
```

**The MT5 bridge** (`ea/LedgerBridge.mq5`) is an MT5 *service*: a program that runs in the background with no
chart. It is added once per terminal and MT5 restarts it with the terminal, so closing charts, switching profiles
or applying templates cannot remove it. It is read-only: it never opens, changes or closes trades, and works with
Algo Trading on or off.
- About four times a second it compares the account's open positions with what it tracks, and writes one small
  JSON file per event: open, stop/target change, partial close, close, and after a manual exit, what the trade
  would have done if held to its original stop or target.
- The worst and best price of each trade while open (MAE/MFE) come from every tick in MT5's tick history, not
  only the moments it checks.
- Requested price: a pending order's price, or for a market order the quote when the order reached the broker,
  so slippage can be measured.
- When MT5 starts, it also reports trades that opened and closed while it was not running (for example a pending
  order that filled and hit its stop while MT5 was closed).
- Every 30 seconds it writes a heartbeat file. A second copy of the service on the same account notices the first
  and stops, so trades are never counted twice.

**The shared folder** (`%APPDATA%\MetaQuotes\Terminal\Common\Files\TradeJournal\`) is shared by every MT5
terminal on the PC, so all accounts feed one journal with nothing to configure in MT5: no web-request whitelist,
no network ports. If Ledger is closed, the files wait there and are imported when it starts.

**The Ledger app** picks up each file within a second and turns it into a trade:
- R multiples, where 1R is what the trade loses if its initial stop is hit, commission included;
- slippage, MAE/MFE in R, and the held-to-plan result;
- the same idea placed on several accounts grouped into one trade decision.

It asks for context when a trade opens and closes (setup, confirmations, confidence, screenshot, notes), then
answers the four questions with confidence ranges, using only the journal's own data. Once a minute it checks
which MT5 terminals are running: one that is open with no bridge heartbeat for 2 minutes gets a Windows
notification, and the sidebar turns red.

The journal stays on the PC: a SQLite database in the data folder chosen in Settings. Nothing is uploaded. AI
analysis is optional and opt-in, either with your own API key or through the Claude desktop connector.

## For developers

- **What it should do:** [`docs/trade-journal-spec.md`](docs/trade-journal-spec.md) (source of truth)
- **How to use it:** [`docs/getting-started.md`](docs/getting-started.md)
- **Original visual design:** [`docs/design-mockup.html`](docs/design-mockup.html)
- **Version history:** [`CHANGELOG.md`](CHANGELOG.md)
- **Notes for Claude sessions:** [`CLAUDE.md`](CLAUDE.md)

Stack: Electron + React (Vite) + SQLite (Electron's built-in `node:sqlite`), packaged with electron-builder
as a Windows installer. The bridge is an MQL5 service.

## Set up on a new PC

1. Install **Node.js 24 LTS** (`winget install OpenJS.NodeJS.LTS`) and **Git** (`winget install Git.Git`).
   Optional: GitHub CLI (`winget install GitHub.cli`) for pushing.
2. Get the code:
   ```
   git clone https://github.com/galibuddinahmed-create/ledger.git
   cd ledger
   npm ci
   ```
   `npm ci` installs exactly the versions in `package-lock.json` and downloads the Electron binary.
3. Check everything works: `npm test` (all tests should pass), `npm run lint` (no problems) and `npm run test:ui`
   (every screen opens), then `npm run dist` to build the installer.
4. To edit the bridge you need MetaTrader 5 (any broker's build includes MetaEditor). See *Compile the bridge* below.

## Everyday commands (PowerShell, from the repo folder)

| Command | What it does |
|---|---|
| `npm test` | Runs the test suite (no Electron needed) |
| `npm run lint` | The code checker (ESLint): mistakes the tests can miss |
| `npm run test:ui` | The screen test: opens every page and prompt on a made-up journal (`--keep` leaves it for a look) |
| `npm run sandbox` | Builds the UI and runs the app on `sandbox/data` + `sandbox/bridge` (never your real journal) |
| `npm run dev` | Live-reloading development mode (Vite + Electron) |
| `node tools/simulate-ea.js --history 260 --dir sandbox/bridge` | Fills a sandbox with a year of simulated trades |
| `node tools/simulate-ea.js --live --hold 30 --dir sandbox/bridge` | One live trade on two accounts, closed after 30 s |
| `node tools/test-mcp.mjs sandbox/data/ledger.db` | Exercises the Claude desktop connector over stdio |
| `npm run dist` | Builds `release\Ledger Setup <version>.exe` |

More test switches (screenshots of every page, fake AI, etc.) are listed in `CLAUDE.md`.

### Compile the bridge

After changing `ea/LedgerBridge.mq5` (an MT5 *service*), compile it and commit both the `.mq5` and the `.ex5`
(the installer ships the `.ex5`; the app's *Install into all* copies it into each terminal's `MQL5\Services`).
Use full Windows paths (in PowerShell, from the repo folder, `$PWD` gives one); MetaEditor silently does nothing
with a relative or `/c/...` path:

```
& "C:\Program Files\Fusion Markets MetaTrader 5\MetaEditor64.exe" /compile:"$PWD\ea\LedgerBridge.mq5" /log:"$PWD\ea\compile.log"
```

The log is UTF-16; the last line should read `Result: 0 errors, 0 warnings`.

## Releasing a new version

1. Make the change, add or update tests, run `npm test`, `npm run lint` and `npm run test:ui`.
2. If the bridge changed, compile it (above).
3. Bump `"version"` in `package.json` and add an entry to `CHANGELOG.md`.
4. `npm run dist` → `release\Ledger Setup <version>.exe`.
5. To install: quit Ledger from the tray icon, run the installer. The journal and settings are kept
   (they live outside the program folder). If the bridge changed: *Settings → MT5 connection → Install into all*,
   then in each MT5, Navigator → Services → right-click LedgerBridge → Stop, then Start (or restart MT5).
6. Commit and push. Before pushing, check the diff contains no trading account numbers (see `CLAUDE.md`).
7. Publish a GitHub release with the installer and the bridge (spaces in the installer name become dots on
   GitHub, so copy it to a dashed name first):
   ```
   Copy-Item "release\Ledger Setup <version>.exe" "release\Ledger-Setup-<version>.exe"
   gh release create v<version> --title "Ledger <version>" --notes "<changelog entry>" "release\Ledger-Setup-<version>.exe" ea\LedgerBridge.ex5 ea\LedgerBridge.mq5
   ```

## Code layout

| Path | What |
|---|---|
| `ea/LedgerBridge.mq5` | MT5 service (read-only, never trades; no chart, starts with MT5). Writes one JSON file per event to `%APPDATA%\MetaQuotes\Terminal\Common\Files\TradeJournal\inbox\`, plus heartbeats. Tracks MAE/MFE from every tick and the held-to-plan result after manual exits. |
| `electron/main.js` | App lifecycle, window, tray, notifications, start with Windows, all IPC handlers; opens the journal and offers to put back the newest copy if it is damaged. |
| `electron/auto-backup.js` | Automatic copies of the database in `<data folder>/backups`: one a day (14 days + one a month for a year) and before a new version first opens the journal; each checked before it counts. |
| `electron/log.js` | The log file, `<data folder>/logs/ledger.log` (local time, rotated at 1 MB). |
| `electron/dev-aids.js` | Development only: screenshots (`LEDGER_SHOTS`), the screen test (`LEDGER_SMOKE`), the fake AI. |
| `electron/watcher.js` | Watches the EA bridge folder, imports and archives event files, writes `config.json` for the EA. |
| `electron/alerts-watch.js` | The live link with each scanner (SmaEngulfScanner, BandReversalScanner; one `AlertsWatcher` each): watches its folder (`Common\Files\<scanner>`) for alerts (`*_alerts.csv`, and SmaEngulfScanner's old every-signal `<server>.csv`) and its heartbeat (`*_scanner.json`), writes Ledger's own heartbeat `ledger.txt` back, and stops while the scanner is turned off. `AlertWatchList` writes `alert_watch.csv`, every scanner's alerts the bridge still has to work out. |
| `electron/ingest.js` | Turns EA events into trades: R, slippage, MAE/MFE in R, held-to-plan, decision grouping across accounts. |
| `electron/importer.js` | MT5 HTML/XLSX report and CSV import; duplicate-safe by (account, position id). |
| `electron/db.js` | SQLite schema, settings, tags, diary, queries. |
| `electron/backup.js` | Backup to / restore from a single `.zip` (database + screenshots + manifest). |
| `electron/ai.js` | Ask AI panel: Anthropic SDK streaming tool loop and OpenAI chat-completions loop. |
| `electron/claude-connector.js` | Adds/removes Ledger in Claude desktop's `claude_desktop_config.json`. |
| `electron/secrets.js` | API keys encrypted with Electron safeStorage (kept out of the database and backups). |
| `electron/ea-install.js`, `mt5-watch.js` | Installs the bridge service into each terminal; checks which MT5 terminals are open and whether their bridge reports. |
| `electron/keep-awake.js` | Keeps Windows from sleeping while a trade is open and MT5 is running (setting `keepAwake`). |
| `electron/export.js`, `preload.cjs` | CSV export, the renderer bridge. |
| `shared/stats.js` | Statistics: bootstrap ranges, Kelly + range, sizing, risk-adjusted ratios, normality tests, Monte Carlo. Pure and seeded. |
| `shared/decisions.js` | One decision = one data point; scaling-in and multi-account fills; trade ideas by day for the review page. |
| `shared/fxvol.js` | FX volatility at entry: FXVolIndex's daily history file, a trade's server day (17:00 New York), the row it gets, the groups for Compare, the filter and the AI tools. |
| `electron/vol-watch.js` | Watches `Common\Files\FXVolIndex` for FXVolIndex's `<server>_daily.csv` and keeps its days in `fx_vol_days`. |
| `shared/alerts.js` | Scanner alerts: the scanners (`SCANNERS`) and turning each on or off, parsing the logs, taken vs rejected, setups, what-if at a target, the taken-vs-rejected statistics, the scanner's health and the "why not taken?" trigger. |
| `shared/ruin.js` | Risk of ruin and drawdown: simulated chances with 90% ranges across plausible edges, Lundberg's long-run bound, the table by depth. |
| `shared/patterns.js` | Pattern scan (Bonferroni-adjusted), confidence score, fundamental alignment, HR/HRV. |
| `shared/compare.js`, `sessions.js` | Compare page (by session, time of day, day of week; head to head). Market sessions on each city's own clock, the filter bar's hour and date-range filters. |
| `shared/costs.js` | Trading costs page: paid costs per account and their share of gross profit, spread and slippage estimates, the same ideas on two accounts, costs by stop size and instrument. |
| `shared/journal-tools.js` | Read-only AI tools; used by the connector and the panel. |
| `shared/tool-defs.js` | The rules the AI is given and each tool's name, description and inputs (re-exported by `journal-tools.js`). |
| `shared/journal-read.js`, `defaults.js`, `symbols.js`, `time.js` | Read-only loader, default settings, symbol/timeframe helpers, broker time zones. |
| `mcp/server.js` | Claude desktop connector (stdio MCP server, read-only database). |
| `src/` | React UI: `pages/` one per screen, `prompts/` entry and exit prompts, `components/` shared UI. |
| `tests/` | `node --test` suite. |
| `tools/` | Simulator, connector test driver, icon renderer. |
| `build/` | App icon (SVG source and rendered PNG). |
| `docs/` | Spec, user guide, original design mockup. |

## Notes

- Prompts and notifications fire only for trades opened or closed in the last 15 minutes; older events
  (queued while the app was closed) import quietly and show as incomplete in the trade log.
- The real journal (database, screenshots) is never stored in this repo.
