# Ledger

A Windows desktop trade journal for momentum trading on M5 to monthly timeframes, across several MT5
accounts (prop and personal). An MT5 Expert Advisor sends every trade to the app; the app answers four
questions with confidence ranges: do I have an edge, am I sizing it efficiently, how is my execution,
and is my equity curve normal.

- **What it should do:** [`docs/trade-journal-spec.md`](docs/trade-journal-spec.md) (source of truth)
- **How to use it:** [`docs/getting-started.md`](docs/getting-started.md)
- **Original visual design:** [`docs/design-mockup.html`](docs/design-mockup.html)
- **Version history:** [`CHANGELOG.md`](CHANGELOG.md)
- **Notes for Claude sessions:** [`CLAUDE.md`](CLAUDE.md)

Stack: Electron + React (Vite) + SQLite (Electron's built-in `node:sqlite`), packaged with electron-builder
as a Windows installer. The EA is MQL5.

## Set up on a new PC

1. Install **Node.js 24 LTS** (`winget install OpenJS.NodeJS.LTS`) and **Git** (`winget install Git.Git`).
   Optional: GitHub CLI (`winget install GitHub.cli`) for pushing.
2. Get the code:
   ```
   git clone https://github.com/galibuddinahmed-create/ledger.git
   cd ledger
   npm ci
   ```
   `npm ci` installs exactly the versions in `package-lock.json`. If `node_modules\electron\dist\electron.exe`
   is missing afterwards, run `node node_modules\electron\install.js`.
3. Check everything works: `npm test` (all tests should pass), then `npm run dist` to build the installer.
4. To edit the EA you need MetaTrader 5 (any broker's build includes MetaEditor). See *Compile the EA* below.

## Everyday commands (PowerShell, from the repo folder)

| Command | What it does |
|---|---|
| `npm test` | Runs the test suite (no Electron needed) |
| `npm run sandbox` | Builds the UI and runs the app on `sandbox/data` + `sandbox/bridge` (never your real journal) |
| `npm run dev` | Live-reloading development mode (Vite + Electron) |
| `node tools/simulate-ea.js --history 260 --dir sandbox/bridge` | Fills a sandbox with a year of simulated trades |
| `node tools/simulate-ea.js --live --hold 30 --dir sandbox/bridge` | One live trade on two accounts, closed after 30 s |
| `node tools/test-mcp.mjs sandbox/data/ledger.db` | Exercises the Claude desktop connector over stdio |
| `npm run dist` | Builds `release\Ledger Setup <version>.exe` |

More test switches (screenshots of every page, fake AI, etc.) are listed in `CLAUDE.md`.

### Compile the EA

After changing `ea/TradeJournalBridge.mq5`, compile it and commit both the `.mq5` and the `.ex5`
(the installer ships the `.ex5`; the app's *Install into all* copies it into each terminal):

```
& "C:\Program Files\Fusion Markets MetaTrader 5\MetaEditor64.exe" /compile:"ea\TradeJournalBridge.mq5" /log:"ea\compile.log"
```

The log is UTF-16; the last line should read `Result: 0 errors, 0 warnings`.

## Releasing a new version

1. Make the change, add or update tests, run `npm test`.
2. If the EA changed, compile it (above).
3. Bump `"version"` in `package.json` and add an entry to `CHANGELOG.md`.
4. `npm run dist` → `release\Ledger Setup <version>.exe`.
5. To install: quit Ledger from the tray icon, run the installer. The journal and settings are kept
   (they live outside the program folder). If the EA changed: *Settings → MT5 connection → Install into all*,
   then re-attach the EA in each terminal.
6. Commit and push. Before pushing, check the diff contains no trading account numbers (see `CLAUDE.md`).

## Code layout

| Path | What |
|---|---|
| `ea/TradeJournalBridge.mq5` | MT5 Expert Advisor (read-only, never trades). Writes one JSON file per event to `%APPDATA%\MetaQuotes\Terminal\Common\Files\TradeJournal\inbox\`, plus heartbeats. Tracks MAE/MFE from every tick and the held-to-plan result after manual exits. |
| `electron/main.js` | App lifecycle, window, tray, notifications, start with Windows, all IPC handlers. |
| `electron/watcher.js` | Watches the EA bridge folder, imports and archives event files, writes `config.json` for the EA. |
| `electron/ingest.js` | Turns EA events into trades: R, slippage, MAE/MFE in R, held-to-plan, decision grouping across accounts. |
| `electron/importer.js` | MT5 HTML/XLSX report and CSV import; duplicate-safe by (account, position id). |
| `electron/db.js` | SQLite schema, settings, tags, diary, queries. |
| `electron/backup.js` | Backup to / restore from a single `.zip` (database + screenshots + manifest). |
| `electron/ai.js` | Ask AI panel: Anthropic SDK streaming tool loop and OpenAI chat-completions loop. |
| `electron/claude-connector.js` | Adds/removes Ledger in Claude desktop's `claude_desktop_config.json`. |
| `electron/secrets.js` | API keys encrypted with Electron safeStorage (kept out of the database and backups). |
| `electron/ea-install.js`, `export.js`, `preload.cjs` | EA installer, CSV export, the renderer bridge. |
| `shared/stats.js` | Statistics: bootstrap ranges, Kelly + range, sizing, risk-adjusted ratios, normality tests, Monte Carlo. Pure and seeded. |
| `shared/decisions.js` | One decision = one data point; scaling-in and multi-account fills. |
| `shared/patterns.js` | Pattern scan (Bonferroni-adjusted), fundamental alignment, HR/HRV. |
| `shared/journal-tools.js` | Read-only AI tools and the rules the AI is given; used by the connector and the panel. |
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
