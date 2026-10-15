# Changelog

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
