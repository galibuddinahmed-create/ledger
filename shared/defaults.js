// Default settings, shared by the app and the read-only MCP connector.
export const DEFAULT_SETTINGS = {
  N: 5,                     // max concurrent trades per account
  groupWindowMin: 5,        // trade decision grouping window
  minSample: 30,            // minimum n before a sliced statistic is shown
  testSize: 0.25,           // % risk per trade while the edge is unconfirmed
  recentK: 30,              // recent window for the equity-curve check
  ruinPct: 10,              // risk of ruin: the fall below today's balance that counts as ruin
  sizingFrom: '',           // the recommendation uses closed decisions from this local date (YYYY-MM-DD); '' = all
  // scanner alerts (Rejected trades)
  alertsBeforeMin: 2,       // a trade opened up to this many minutes before an alert answers it
  alertsAfterMin: 30,       // ...or up to this many minutes after it
  alertsStopBuffer: 0,      // what-if stop: extra points past the stop wick (0 = exact wick)
  alertsStopBars: 2,        // what-if stop: candles in swing high/low (1 = alert candle, 2 = alert + previous)
  alertsStopSpread: true,   // what-if stop: add the instrument's live spread at entry to the stop
  alertsTarget: null,       // what-if target in stop distances; null = the typical target of Galib's own trades
  alertsAsk: true,          // ask why when a scanner alert's 30 minutes pass with no trade
  alertsWarn: true,         // notify when the scanner stops or MT5 runs an old copy of it
  calendarDir: '',          // SesCompanion folder for calendar-ledger.json; '' = sibling of bridge folder (Common\Files\SesCompanion)
  archivedInStats: true,    // archived accounts' trades still count in the statistics (Settings → Accounts)
  heldLimitHours: 168,      // post-exit tracking limit for held-to-plan results (7 days; higher-timeframe trades)
  startWithWindows: true,
  keepAwake: true,          // keep Windows from sleeping while a trade is open and MT5 is running
  notifyInBackground: true,
  driveBackupEnabled: false,// automatic daily incremental backup to Google Drive
  driveBackupTime: '23:00', // local time HH:MM for daily Google Drive backup (catches up if PC was asleep)
  driveBackupFolder: 'Ledger Backups',
  theme: 'system',          // 'system' | 'dark' | 'light'
  savedFilter: null,        // remembered top-bar trade filters (restored on startup)
  // AI analysis (spec 2.6)
  aiProvider: 'anthropic',  // 'anthropic' | 'openai'
  aiModelAnthropic: 'claude-opus-5-5',
  aiModelOpenAI: 'gpt-5',
  aiShareNotes: false,      // send trade notes / exit notes to the AI
  aiShareScreenshots: false,// send screenshots to the AI (Claude only)
  aiConnector: false,       // Claude desktop connector switched on
};
