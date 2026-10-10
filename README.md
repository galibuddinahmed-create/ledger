# Ledger — source

Windows desktop trade journal built to `trade-journal-spec.md` (in the project folder on the Desktop).
Electron + React (Vite) + SQLite (Electron's built-in `node:sqlite`), packaged with electron-builder.

## Layout

| Path | What |
|---|---|
| `ea/TradeJournalBridge.mq5` | MT5 Expert Advisor. Writes JSON event files to `%APPDATA%\MetaQuotes\Terminal\Common\Files\TradeJournal\`. Read-only, never trades. `.ex5` is the compiled copy shipped in the installer. |
| `electron/main.js` | App lifecycle, tray, notifications, start-with-Windows, IPC handlers. |
| `electron/watcher.js` | Watches the bridge folder (`inbox/`, `heartbeat/`), archives processed files, writes `config.json` for the EA. |
| `electron/ingest.js` | Turns EA events into trades: R, slippage, MAE/MFE in R, held-to-plan, decision grouping across accounts. |
| `electron/importer.js` | MT5 HTML/XLSX report and CSV import, duplicate-safe by (account, position id). |
| `electron/db.js` | Schema, settings, tags, queries. Database: `Documents\Ledger\ledger.db` by default. |
| `shared/stats.js` | Statistics: bootstrap CIs, Kelly + range, sizing, normality tests, Monte Carlo. Pure, seeded. |
| `shared/patterns.js` | Phase 3: pattern scan families with Bonferroni-adjusted ranges and vs-rest differences, fundamental alignment comparison, HR/HRV thirds and rank correlation. |
| `shared/decisions.js` | One decision = one data point (fills averaged). |
| `src/` | React UI. `pages/` one per section, `prompts/` entry and exit prompts. |
| `shared/journal-tools.js` | Read-only AI tools (summary, trades, edge, variance, sizing, consistency, execution, screenshots) and the AI rules. Shared by the connector and the panel. |
| `shared/journal-read.js` | Loads the journal from a node:sqlite handle (used by Store and the read-only connector). |
| `mcp/server.js` | Claude desktop connector: stdio MCP server, read-only DB. Launched as `Ledger.exe resources\mcp\server.js` with `ELECTRON_RUN_AS_NODE=1`, `LEDGER_DB`. Shared modules are copied to `resources\mcp\shared`. |
| `electron/ai.js` | Ask AI panel: Anthropic SDK streaming tool loop (refusal fallbacks on, append-only history) and OpenAI chat-completions loop. |
| `electron/claude-connector.js` | Adds/removes the `ledger` entry in Claude desktop's `claude_desktop_config.json` (standard and Store paths). |
| `electron/secrets.js` | API keys encrypted with safeStorage in the profile folder (not in the database). |
| `tools/simulate-ea.js` | Fake EA events for testing without MT5. |
| `tests/` | `node --test` suite for ingest, import and stats. |

## Commands (PowerShell, from this folder)

```
npm test                 # backend tests
npm run sandbox          # run the app on sandbox data (sandbox/data, sandbox/bridge)
node tools/simulate-ea.js --history 200          # fill the sandbox bridge with past trades
node tools/simulate-ea.js --live --hold 30       # one live trade on two accounts
npm run dist             # build release\Ledger Setup x.y.z.exe
```

Compile the EA after editing it:

```
& "C:\Program Files\Fusion Markets MetaTrader 5\MetaEditor64.exe" /compile:"ea\TradeJournalBridge.mq5" /log:"ea\compile.log"
```

## Notes

- `better-sqlite3` from the spec was replaced by Electron's built-in `node:sqlite` (same single SQLite file,
  no native compile step, so Electron upgrades don't break the build).
- Prompts and notifications fire only for trades opened/closed in the last 15 minutes; older events
  (e.g. queued while the app was closed) import quietly and show as incomplete in the trade log.
- Env vars for development: `LEDGER_DATA_DIR`, `LEDGER_BRIDGE_DIR`, `LEDGER_NO_NOTIFY`,
  `LEDGER_SHOTS=<dir>` (screenshot every page), `LEDGER_SHOTS_QUIT=1`.
- `node tools/test-mcp.mjs <ledger.db> [exe] [server.js]` drives the connector like Claude desktop does.
- `LEDGER_AI_FAKE=1` swaps the Claude API for a scripted stand-in (no key, no cost) to exercise the panel.
- The whole spec (Phase 1–3) is built as of 1.2.0.
