# Working on Ledger

Ledger is a Windows desktop trade journal (Electron + React + SQLite) with an MT5 Expert Advisor bridge.
The owner has no coding background and maintains it entirely through Claude, so explain changes in plain
language, verify before claiming something works, and say plainly what was not tested.

- **What to build:** `docs/trade-journal-spec.md` is the source of truth. Every feature must serve one of its
  four questions (edge, sizing efficiency, execution, equity-curve normality). When the spec changes, update
  `docs/trade-journal-spec.md` and also the owner's reading copy in the OneDrive project folder
  (`%USERPROFILE%\OneDrive\Desktop\trade journal project\trade-journal-spec.md`).
- **Layout, commands, setup, releases:** see `README.md`. History: `CHANGELOG.md`.

## Rules

- **Never put trading account numbers (MT5 logins) in the repo, commits, tests, fixtures or any external service.**
  Use placeholders such as `10000001`. Before every commit, scan the staged diff for 6–10 digit numbers.
- Commit and push only when the owner asks. End commit messages with the Co-Authored-By line the session gives.
- The owner's real journal never goes into git: data lives outside the repo, and `sandbox*/`, `*.db` are ignored.
- Don't enable the Claude desktop connector from a sandbox run (it would point Claude at sample data).

## Design principles (from the spec — keep them in every new screen or statistic)

- Every statistic built from a sample shows its sample size and a confidence range. Never a bare number.
- Below the minimum sample (setting, default 30) show "insufficient data", not a verdict.
- Label what the data shows as *certain* and interpretation as *inference* (`<Certain />`, `<Inference />`).
- R multiples are the common unit across accounts; dollars only in per-account views.
- Edge and variance statistics count **trade decisions** (one idea on several accounts = one), not fills.
  Execution statistics count fills. See `shared/decisions.js`.
- Statistics live in `shared/` as pure, seeded functions used by the UI, the AI tools and the tests alike.
  Add a test in `tests/` for every new calculation.
- Many slices tested at once → adjusted (Bonferroni) ranges, as in `shared/patterns.js`.
- Scanner alerts come from more than one scanner (`SCANNERS` in `shared/alerts.js`: SmaEngulfScanner, and since
  1.17 BandReversalScanner, both in the mt5-indicators repo). Keep them apart: every alert has `scanner`, setups
  never mix scanners, and anything that reads alerts goes through `countedAlerts(alerts, settings)` so a scanner's
  alerts from while it was turned off stay out. A new scanner is a row in `SCANNERS` (folder, id prefix, link version).
- FX volatility at entry (`t.vol`) is attached when trades are read (`loadTrades` → `applyVolatility`), from
  `fx_vol_days`, not stored on the trade. FXVolIndex's file is read by column name and its words are shown as
  written: copy no FXVolIndex rule into Ledger. `--vol` in `tools/simulate-ea.js` writes a made-up file.

## Testing safely

- `npm test` runs the whole suite (Node's built-in test runner; no Electron needed). Keep it green.
- `npm run lint` runs the code checker (ESLint, `eslint.config.js`). Keep it at zero problems.
- `npm run test:ui` is the screen test: builds the UI, makes a made-up journal (`tools/ui-fixture.mjs`) in a temp
  folder, opens Ledger on it and visits every page at 1280 and 980 px wide plus the entry and exit prompts. A page
  fails on the error screen, a logged error, an empty page or sideways scrolling. Run it after any change to `src/`.
- Never test against the owner's real journal. Use a sandbox: set `LEDGER_DATA_DIR` and `LEDGER_BRIDGE_DIR`
  to folders under `sandbox*/`. That also gives the run its own profile, so it never collides with the
  installed Ledger. Add `LEDGER_NO_NOTIFY=1` so no real Windows notifications fire.
- Fill a sandbox: `node tools/simulate-ea.js --history 260 --dir sandbox3/bridge`, then start the app on it.
  `--live --hold 30` simulates a trade opening on two accounts and closing 30 s later (entry/exit prompts).
  `--alerts` (with `--history`) adds both scanners' alert logs; `--scanner-live 20` stands in for SmaEngulfScanner
  (add `--band` for BandReversalScanner), an alert every 20 s with its heartbeat.
- See screens without clicking: `LEDGER_SHOTS=<folder>` saves a screenshot of every page
  (`LEDGER_SHOTS_STEP=<px>` scroll step, `LEDGER_SHOTS_LIVE=<n>` extra shots after the pages,
  `LEDGER_SHOTS_QUIT=1` exits afterwards, `LEDGER_EVAL=<js>` runs a snippet on each page and prints the result).
- Dev aids (screenshots, the screen test, the fake AI) live in `electron/dev-aids.js`, outside `main.js`.
- `LEDGER_AI_FAKE=1` replaces the Claude API with a scripted stand-in (no key, no cost).
- `node tools/test-mcp.mjs <ledger.db> [exe] [server.js]` drives the Claude desktop connector over stdio.
- Compile the bridge after any change to `ea/LedgerBridge.mq5` and commit the `.ex5` too (README has the command).
  It is an MT5 *service* (`#property service`): only `OnStart()` runs, as a polling loop; no OnTimer/OnTick/
  OnTradeTransaction/chart. MT5 can't be driven from here: compile cleanly, then ask the owner to check it in MT5.

## Windows gotchas met while building this

- **The Claude desktop app sandbox.** The Microsoft Store build of Claude desktop runs Claude Code inside a
  Windows app container. Files a session creates under `%APPDATA%` (and HKCU registry values it writes) land in a
  private copy under `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\` that only processes inside the sandbox
  see. The installed Ledger, started by Windows, never sees them. A 2026-10-07 session wrote `ledger-config.json`
  this way: the real Ledger ignored it and kept using its default folder, while Ledger launched from a session read
  it and opened a different, empty journal. So:
  - Never change the owner's setup by writing files under `%APPDATA%`. Ask the owner to use Ledger's Settings
    (e.g. *Data folder → Change…*, which copies the journal, writes the real config and restarts).
  - Don't start the installed Ledger, or `release\win-unpacked\Ledger.exe` without `LEDGER_DATA_DIR`, from a
    session: it runs inside the sandbox, sees the private copies, and writes its start-with-Windows entry there.
  - To see what Windows really uses: look for a private copy under `LocalCache\Roaming`; for startup entries,
    `Get-CimInstance Win32_StartupCommand` reads them from outside the sandbox.
  - `electron/claude-connector.js` already writes both the real and the sandboxed `claude_desktop_config.json`.
- When Claude Code runs inside the Claude desktop app, `ELECTRON_RUN_AS_NODE` may be set; launching
  `electron.exe` then runs it as plain Node. Use `env -u ELECTRON_RUN_AS_NODE` (Bash) or remove the
  variable (PowerShell) before starting the app.
- Node may not be on PATH in the Bash tool: prepend `/c/Program Files/nodejs`.
- Python is available as `py -3` (the `python` alias may point at the Microsoft Store stub).
- Windows PowerShell 5.1 `Set-Content -Encoding utf8` writes a BOM, which breaks `package.json` for npm.
  Write files with `[System.IO.File]::WriteAllText($f, $t, (New-Object System.Text.UTF8Encoding $false))`.
- Heredocs containing apostrophes break in the Bash tool; put longer edit scripts in a file and run that.
- npm 11 can skip dependencies' install scripts, including Electron's binary download. The repo's own
  `postinstall` (`tools/ensure-electron.cjs`) downloads `electron.exe` when it is missing, so `npm ci` is enough.
- SQLite is Electron's built-in `node:sqlite` (not better-sqlite3), so there is no native compile step.
- The installer is unsigned; Windows SmartScreen shows "More info → Run anyway".

## Where the owner's things live (not in the repo)

- Installed app: `%LOCALAPPDATA%\Programs\Ledger`. Profile/config: `%APPDATA%\Ledger` (`ledger-config.json`
  holds the data-folder path; `ai-keys.json` holds encrypted API keys).
- Journal data folder: chosen in Settings (the database `ledger.db`, `screenshots/`, `backups/`). Default:
  `Documents\Ledger`, which on the owner's PC is inside OneDrive. Check *Settings → Data folder* for the real one.
- EA bridge folder: `%APPDATA%\MetaQuotes\Terminal\Common\Files\TradeJournal\`.
- Release installers are copied to the OneDrive project folder for the owner, replacing the previous one.
