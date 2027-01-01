import { app, BrowserWindow, Tray, Menu, ipcMain, dialog, Notification, nativeImage, protocol, shell, net, clipboard, powerSaveBlocker, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from './db.js';
import { Ingestor } from './ingest.js';
import { startCaptures } from './ses-capture.js';
import { removeOriginal } from './ses-cleanup.js';
import { runAutoBackup, autoBackupStatus, backupsDir, restoreNewestCopy } from './auto-backup.js';
import { createElectronDriveAuth } from './drive-auth.js';
import { runDriveBackup, listDriveBackups, downloadDriveBackup, readDriveState, driveFolderUrl, isDriveBackupDue } from './drive-backup.js';
import { openLog, captureConsole } from './log.js';
import { captureAllPages, smokeTest, fakeAi } from './dev-aids.js';
import { BridgeWatcher, defaultBridgeDir } from './watcher.js';
import { AlertsWatcher, AlertWatchList, CalendarWatcher, scannerDirFor, calendarDirFor } from './alerts-watch.js';
import { readImportFile, importPositions } from './importer.js';
import { findTerminals, installBridge } from './ea-install.js';
import { runningTerminals, terminalStatus, GRACE_MS } from './mt5-watch.js';
import { KeepAwake, keepAwakeState } from './keep-awake.js';
import { tradesToCsv } from './export.js';
import { createBackupZip, extractBackupZip, inspectDb, swapInJournal, backupFileName, fmtSize } from './backup.js';
import { AiService, ANTHROPIC_MODELS, reviewPrompt } from './ai.js';
import { setKey, getKey, keyStatus } from './secrets.js';
import { setConnector, connectorStatus, configPaths, keepConnector } from './claude-connector.js';
import { loadJournal, loadTradeExtras } from '../shared/journal-read.js';
import { matchAlerts, setupsOf, newlyRejected, scannerHealth, scannerHealthText, SCANNER_WARN, SCANNERS, scannerOn, countedAlerts, scannerOf } from '../shared/alerts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !!process.env.LEDGER_DEV;
const startHidden = process.argv.includes('--hidden');

// Sandbox/dev runs get their own profile so they never collide with the installed app.
if (process.env.LEDGER_DATA_DIR) app.setPath('userData', path.resolve(process.env.LEDGER_DATA_DIR, 'profile'));
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('com.ledger.tradejournal');
protocol.registerSchemesAsPrivileged([{ scheme: 'ledger', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// ---------- config: where the data folder lives ----------
const configFile = () => path.join(app.getPath('userData'), 'ledger-config.json');
function readConfig() { try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch { return {}; } }
function writeConfig(c) { fs.mkdirSync(path.dirname(configFile()), { recursive: true }); fs.writeFileSync(configFile(), JSON.stringify(c, null, 2)); }
const dataDir = () => process.env.LEDGER_DATA_DIR || readConfig().dataDir || path.join(app.getPath('documents'), 'Ledger');

// ---------- the log file (log.js): <data folder>/logs/ledger.log ----------
const logDir = () => path.join(dataDir(), 'logs');
captureConsole(openLog(logDir()));
console.log(`[app] Ledger ${app.getVersion()} starting${app.isPackaged ? '' : ' (development)'}`);
process.on('uncaughtException', e => console.error('[app] unexpected error', e));
process.on('unhandledRejection', e => console.error('[app] unexpected error (promise)', e));

let store, ingestor, watcher, alertsWatchers = [], calendarWatcher, win, tray, ai, driveAuth, quitting = false;
const resourcePath = (...p) => (app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, '..', ...p));
const iconPath = () => (app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, '..', 'build', 'icon.png'));

function send(channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }
let changeTimer = null;
function notifyChange() { clearTimeout(changeTimer); changeTimer = setTimeout(() => send('data:changed'), 150); }
// A heartbeat only changes bridge status and balances: send those alone, so the screens don't reload every trade
// and re-run their statistics every 30 seconds per terminal.
let statusTimer = null;
function notifyStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { try { send('status:changed', { terminals: store.listTerminals(), accounts: store.listAccounts() }); } catch { /* journal closing */ } }, 150);
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 980, minHeight: 640,
    show: false, backgroundColor: '#0B1210', title: 'Ledger',
    icon: iconPath(), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  win.removeMenu();
  if (isDev) win.loadURL('http://localhost:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.once('ready-to-show', () => {
    if (!startHidden) win.show();
    // development aids (dev-aids.js), only when asked for
    const quit = () => { quitting = true; app.quit(); };
    if (process.env.LEDGER_SHOTS) captureAllPages(win, process.env.LEDGER_SHOTS, { quit }).catch(e => console.error('[shots] failed', e));
    if (process.env.LEDGER_SMOKE) smokeTest(win, process.env.LEDGER_SMOKE, { quit, prompts: smokePrompts() }).catch(e => { console.error('[smoke] failed', e); quit(); });
  });
  win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 3) console.error('[renderer]', e.message); });
  win.webContents.on('render-process-gone', (_e, d) => console.error('[renderer] the window stopped:', d.reason, d.exitCode));
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    // first time only: explain that Ledger keeps running to catch trades
    if (!store.getSettings().trayHintShown && Notification.isSupported()) {
      new Notification({ title: 'Ledger is still running', body: 'It stays in the system tray to catch trades from MT5. Right-click the tray icon to quit.', icon: iconPath() }).show();
      store.setSettings({ trayHintShown: true });
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) return;
    if (isDev) {
      try { if (new URL(url).origin === 'http://localhost:5173') return; } catch { /* bad url */ }
    }
    e.preventDefault();
  });
}

// The screen test opens the entry prompt for an open trade and the exit prompt for a closed one.
function smokePrompts() {
  const ts = store.listTrades(), open = ts.find(t => t.status === 'open'), closed = ts.findLast(t => t.status === 'closed');
  return [open && { name: 'Entry prompt', channel: 'prompt:entry', payload: { tradeId: open.id, decisionId: open.decision_id } },
    closed && { name: 'Exit prompt', channel: 'prompt:exit', payload: { tradeId: closed.id, decisionId: closed.decision_id } }].filter(Boolean);
}

function createTray() {
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Ledger — trade journal');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Ledger', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

function applyLoginItem(settings) {
  if (!app.isPackaged || process.env.LEDGER_DATA_DIR) return;
  app.setLoginItemSettings({ openAtLogin: !!settings.startWithWindows, args: ['--hidden'] });
}

function pushEaConfig() {
  const s = store.getSettings();
  watcher?.writeConfig({ v: 1, heldLimitHours: s.heldLimitHours, heartbeatSec: 30, writtenAt: Date.now() });
}

// ---------- trade events -> prompts ----------
// Only live trades prompt. Events that waited in the folder while Ledger was closed are imported
// quietly and show up as incomplete in the trade log instead of firing a burst of prompts.
const LIVE_MS = 15 * 60000;
const isLive = ms => ms != null && Math.abs(Date.now() - ms) < LIVE_MS;
const shouldNotify = () => !process.env.LEDGER_NO_NOTIFY && (!win || !win.isVisible() || !win.isFocused()) && store.getSettings().notifyInBackground && Notification.isSupported();

// Notifications are coalesced: several trades within a couple of seconds give one notification.
let pendingNotes = [], noteTimer = null;
function queueNotification(note) {
  pendingNotes.push(note);
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    const notes = pendingNotes; pendingNotes = [];
    const one = notes.length === 1 ? notes[0] : null;
    const n = new Notification({
      title: one ? one.title : `${notes.length} trade events`,
      body: one ? one.body : notes.map(x => x.title).slice(0, 4).join('\n'),
      icon: iconPath(),
    });
    n.on('click', () => { showWindow(); for (const x of notes) send(x.channel, x.payload); });
    n.show();
  }, 1500);
}

function onTradeOpened(tradeId) {
  const t = store.trade(tradeId);
  if (t.status !== 'open' || !isLive(t.open_time)) return;
  const payload = { tradeId, decisionId: t.decision_id };
  send('prompt:entry', payload);
  if (shouldNotify()) queueNotification({ title: `${t.symbol} ${t.direction} opened`, body: 'Click to add confirmations and a screenshot.', channel: 'prompt:entry', payload });
}
function onTradeClosed(tradeId) {
  const t = store.trade(tradeId);
  if (!isLive(t.close_time)) return;
  const payload = { tradeId, decisionId: t.decision_id };
  send('prompt:exit', payload);
  const r = t.r_multiple != null ? `${t.r_multiple > 0 ? '+' : ''}${t.r_multiple.toFixed(2)}R` : 'closed';
  if (shouldNotify()) queueNotification({ title: `${t.symbol} ${t.direction} closed · ${r}`, body: 'Click to add exit notes and rule flags.', channel: 'prompt:exit', payload });
}

// ---------- open MT5 terminals without a bridge ----------
// Checked every minute. A terminal that is open while no bridge reports from it loses its trades, so it gets a
// Windows notification (at most once an hour per terminal) and shows red in the sidebar.
let mt5 = { known: false, terminals: [] };
const warnedAt = new Map();
async function checkTerminals() {
  const running = await runningTerminals();
  if (!store || quitting) return;
  let heartbeats;
  try { heartbeats = store.listTerminals(); } catch { return; }   // the journal is closing (restore, data-folder move)
  mt5 = running == null ? { known: false, terminals: [] }
    : { known: true, terminals: terminalStatus({ running, terminals: findTerminals(), heartbeats }) };
  for (const t of mt5.terminals.filter(x => x.silent)) {
    if (Date.now() - (warnedAt.get(t.dir) || 0) < 3600000) continue;
    warnedAt.set(t.dir, Date.now());
    if (process.env.LEDGER_NO_NOTIFY || !Notification.isSupported()) continue;
    const n = new Notification({
      title: `Ledger bridge isn't running in ${t.name}`,
      body: t.installed ? 'Trades there aren’t being recorded. In MT5: Navigator → Services → right-click LedgerBridge → Start.'
        : 'Trades there aren’t being recorded. Click to install the bridge.',
      icon: iconPath(),
    });
    n.on('click', () => { showWindow(); send('navigate', 'settings'); });
    n.show();
  }
  send('mt5:status', mt5);
  checkScanner();
  checkAwake();
}

// ---------- keep the PC awake while a trade is open ----------
// Checked every 15 s and with the terminals. A PC asleep while a trade is open records nothing, and a copier can't
// close its copies when the trade is closed from the phone (2 Nov: a copy closed 2h45m late, at another price).
const keepAwake = new KeepAwake(powerSaveBlocker);
let awake = keepAwakeState({ enabled: false });
function checkAwake() {
  if (!store || quitting) return;
  let openTrades;
  try { openTrades = store.openTradeCount(); } catch { return; }   // the journal is closing (restore, data-folder move)
  const next = keepAwakeState({ enabled: store.getSettings().keepAwake !== false, openTrades, mt5 });
  keepAwake.set(next.on);
  if (next.state !== awake.state) console.log('[awake]', next.text);
  if (next.text !== awake.text) send('awake:status', next);
  awake = next;
}

// ---------- the scanner links ----------
// Checked with the terminals every minute and whenever a scanner's folder changes. A scanner that stopped, or a copy
// MT5 hasn't reloaded since an update, gets a notification (at most once an hour) and a red sidebar line. A scanner
// turned off in Settings is left out.
let scanner = { rows: [], bridge: null, on: {} };
function checkScanner() {
  if (!store || !alertsWatchers.length || quitting) return;
  const settings = store.getSettings();
  const on = Object.fromEntries(SCANNERS.map(sc => [sc.id, scannerOn(sc.id, settings)]));
  const rows = alertsWatchers.filter(w => on[w.scanner.id])
    .flatMap(w => scannerHealth({ ...w.status(), mt5, graceMs: GRACE_MS }))
    .map(h => ({ ...h, ...scannerHealthText(h), warn: SCANNER_WARN.has(h.state) }))
    .sort((a, b) => b.warn - a.warn);
  scanner = { rows, bridge: bundledBridgeVersion(), on };
  if (settings.alertsWarn !== false) for (const r of rows.filter(x => x.warn)) {
    const key = `scanner:${r.scanner}:${r.server}:${r.state}`;
    if (Date.now() - (warnedAt.get(key) || 0) < 3600000) continue;
    warnedAt.set(key, Date.now());
    if (process.env.LEDGER_NO_NOTIFY || !Notification.isSupported()) continue;
    const n = new Notification({ title: r.title, body: r.fix, icon: iconPath() });
    n.on('click', () => { showWindow(); send('navigate', 'rejected'); });
    n.show();
  }
  send('scanner:status', scanner);
}

// The bridge version this Ledger installs, to tell a terminal still running an older one.
let bridgeVersion;
function bundledBridgeVersion() {
  if (bridgeVersion === undefined) {
    try { bridgeVersion = /#define\s+EA_VERSION\s+"([\d.]+)"/.exec(fs.readFileSync(resourcePath('ea', 'LedgerBridge.mq5'), 'latin1'))?.[1] || null; }
    catch { bridgeVersion = null; }
  }
  return bridgeVersion;
}

// ---------- scanner alerts nobody took -> "why?" prompt ----------
// Every 15 s: a setup whose 30 minutes ran out with no trade and no reason gets a prompt (and a notification in the
// background). Only setups seen waiting since Ledger started, so alerts read from the log later never prompt.
let rejectStates = null;
function checkRejected() {
  if (!store || quitting) return;
  let s, setups;
  try {
    s = store.getSettings();
    setups = setupsOf(matchAlerts(countedAlerts(store.listAlerts(), s), store.listTrades(), { before: s.alertsBeforeMin, after: s.alertsAfterMin }));
  } catch { return; }   // the journal is closing (restore, data-folder move)
  const { next, due } = newlyRejected(rejectStates, setups);
  rejectStates = next;
  if (s.alertsAsk === false) return;
  for (const x of due) {
    const payload = { key: x.key };
    send('prompt:reject', payload);
    if (shouldNotify()) queueNotification({ title: `${x.pair} ${x.side} (${x.tfs.join(', ')}) not taken: why?`, body: `${scannerOf(x.scanner).name} alert. Click to pick a reason and add a screenshot.`, channel: 'prompt:reject', payload });
  }
}

// ---------- Claude desktop connector ----------
// Claude desktop starts the connector as "Ledger.exe <server.js>" in Node mode, pointed at this journal.
function connectorEntry() {
  const server = app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'server.js') : path.join(__dirname, '..', 'mcp', 'server.js');
  return { command: process.execPath, args: [server], env: { ELECTRON_RUN_AS_NODE: '1', LEDGER_DB: path.join(path.resolve(store.dataDir), 'ledger.db') } };
}
// Keep the connector pointing at the right program and data folder after updates or a data-folder move.
function refreshConnector() {
  if (process.env.LEDGER_DATA_DIR || !store.getSettings().aiConnector) return; // never from sandbox runs
  const entry = connectorEntry();
  if (connectorStatus(entry).some(s => !s.current)) setConnector(true, entry);
}

// Claude desktop rewrites its config (keeping only what it loaded at startup) e.g. when it quits; while the
// switch is on, Ledger puts its entry back straight away. See keepConnector in claude-connector.js.
let stopKeeping = null;
function stopConnectorWatch() { stopKeeping?.(); stopKeeping = null; }
function startConnectorWatch() {
  stopConnectorWatch();
  if (process.env.LEDGER_DATA_DIR || !store.getSettings().aiConnector) return; // never from sandbox runs
  stopKeeping = keepConnector({ entry: connectorEntry, isOn: () => !!store.getSettings().aiConnector, onRepair: () => send('connector:changed') });
}
// ---------- Google Drive incremental backup ----------
let driveRunning = false, driveProgress = null, driveLastError = null, driveRetryAt = 0, driveFailCount = 0;

function getDriveStatus() {
  const auth = driveAuth ? driveAuth.status() : { hasCredentials: false, connected: false, needsReconnect: false, email: null, authorizing: false };
  const st = store ? readDriveState(store.dataDir) : null;
  const s = store ? store.getSettings() : {};
  return {
    ...auth,
    sandboxed: !!process.env.LEDGER_DATA_DIR,
    enabled: !!s.driveBackupEnabled,
    time: s.driveBackupTime || '23:00',
    folderName: s.driveBackupFolder || st?.folderName || 'Ledger Backups',
    folderUrl: driveFolderUrl(st?.rootId),
    running: driveRunning,
    progress: driveProgress,
    lastSuccessAt: st?.lastSuccessAt || null,
    lastRunDay: st?.lastRunDay || null,
    lastSummary: st?.lastSummary || null,
    syncedScreenshots: st ? Object.keys(st.screenshots || {}).length : 0,
    lastError: driveLastError,
  };
}

function sendDriveStatus() { send('drive:status', getDriveStatus()); }

async function triggerDriveBackup({ force = false } = {}) {
  if (!store || !driveAuth || quitting || driveRunning) return getDriveStatus();
  if (!driveAuth.status().connected) return getDriveStatus();
  driveRunning = true;
  driveLastError = null;
  driveProgress = { phase: 'starting', text: 'Starting Google Drive backup…' };
  sendDriveStatus();
  try {
    const s = store.getSettings();
    const res = await runDriveBackup({
      store,
      auth: driveAuth,
      folderName: s.driveBackupFolder || 'Ledger Backups',
      force,
      onProgress: p => { driveProgress = p; sendDriveStatus(); },
    });
    driveFailCount = 0;
    driveRetryAt = 0;
    if (res.skipped) console.log('[drive] backup skipped:', res.skipped);
    else console.log(`[drive] backed up: db=${res.dbUploaded ? 'uploaded' : 'unchanged'}, screenshots=+${res.screenshotsUploaded}/${res.screenshotsTotal}, pruned=${res.pruned}`);
  } catch (e) {
    driveLastError = e?.message || String(e);
    driveFailCount++;
    const waitMs = Math.min(3600000, 15 * 60000 * 2 ** Math.min(driveFailCount - 1, 2));
    driveRetryAt = Date.now() + waitMs;
    console.error('[drive] backup failed:', driveLastError);
  } finally {
    driveRunning = false;
    driveProgress = null;
    sendDriveStatus();
  }
  return getDriveStatus();
}

function checkDriveBackup() {
  if (!store || !driveAuth || quitting || driveRunning || process.env.LEDGER_DATA_DIR) return;
  const s = store.getSettings();
  if (!s.driveBackupEnabled || !driveAuth.status().connected) return;
  if (driveRetryAt && Date.now() < driveRetryAt) return;
  const st = readDriveState(store.dataDir);
  if (isDriveBackupDue({ enabled: true, time: s.driveBackupTime || '23:00', lastSuccessAt: st.lastSuccessAt })) {
    void triggerDriveBackup({ force: false });
  }
}

// ---------- screenshots ----------
let captures;

function watchScreenshots() {
  // A fixture or developer build must never inherit the user's live capture folder.
  const isolated = process.env.LEDGER_DATA_DIR || !app.isPackaged;
  const dir = isolated ? process.env.LEDGER_SCREENSHOT_DIR
    : path.join(process.env.OneDrive || path.join(app.getPath('home'), 'OneDrive'), 'Pictures', 'Screenshots');
  if (!dir || !path.isAbsolute(dir)) return;
  try {
    captures = startCaptures({
      store, dir, onChange: notifyChange, removeOriginal,
      isImage: buffer => !nativeImage.createFromBuffer(buffer).isEmpty(),
    });
  } catch (e) { console.error('[captures] Cannot start screenshot import', e); }
}

// Only call this after the user's save succeeds. Ingestion and timeouts never
// pass through this path. A cleanup failure must not turn a saved trade into a failed save.
async function manualDecision(manual, ids) {
  if (manual !== true || !captures) return;
  try { await captures.decision(ids); }
  catch (e) { console.error('[captures] Could not finish cleanup', e); }
}

function saveScreenshot(buffer, ext = 'png') {
  const name = `${new Date().toISOString().slice(0, 10)}_${crypto.randomBytes(6).toString('hex')}.${ext.replace(/[^a-z0-9]/gi, '') || 'png'}`;
  fs.writeFileSync(path.join(store.dataDir, 'screenshots', name), buffer);
  return name;
}

function registerIpc() {
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => fn(...args));

  h('app:info', () => ({ version: app.getVersion(), dataDir: store.dataDir, bridgeDir: watcher.dir, calendarDir: calendarDirFor(watcher.dir, store.getSettings()), packaged: app.isPackaged }));
  h('data:all', () => ({
    trades: store.listTrades(), accounts: store.listAccounts(), tags: store.listTags(), settings: store.getSettings(),
    terminals: store.listTerminals(), diary: store.listDiary(), alerts: store.listAlerts(), coils: store.listCoils(),
    events: store.listEvents(), calendarCoverage: store.calendarCoverage(), accountRisk: store.listAccountRisk(), now: Date.now(),
  }));
  h('captures:pending', () => captures?.pending() ?? []);
  h('captures:resolve', (id, alertId) => {
    if (!captures?.resolve(id, alertId)) throw new Error('Capture or setup unavailable. Refresh the inbox.');
    notifyChange();
    return true;
  });
  h('alerts:update', (ids, patch, manual) => {
    store.updateAlerts(ids, patch);
    const hasReason = patch.reason_tag_id != null || (Array.isArray(patch.reason_tag_ids) && patch.reason_tag_ids.length > 0);
    if (['taken', 'rejected'].includes(patch.override) || hasReason)
      void manualDecision(manual, { alertIds: ids });
    notifyChange();
    return true;
  });
  h('alerts:shot', ({ alertId, file }) => { store.addAlertScreenshot(alertId, file); notifyChange(); return true; });
  h('alerts:shotRemove', id => { store.removeAlertScreenshot(id); notifyChange(); return true; });
  h('scanner:status', () => scanner);
  h('awake:status', () => awake);
  h('diary:save', entry => { const r = store.saveDiary(entry); notifyChange(); return r; });
  h('trade:detail', id => store.tradeDetail(id));
  h('trade:edit', (id, patch, manual) => {
    ingestor.editTrade(id, patch);
    void manualDecision(manual, { tradeIds: [id] });
    return store.tradeDetail(id);
  });
  h('trade:setDecision', (id, decisionId) => { ingestor.setDecision(id, decisionId); notifyChange(); return store.tradeDetail(id); });
  h('trade:decisionTrades', decisionId => store.decisionTrades(decisionId));
  for (const [name, save] of [['saveEntry', 'saveEntryContext'], ['saveExit', 'saveExitContext']]) {
    h('prompt:' + name, (p, manual) => {
      ingestor[save](p);
      void manualDecision(manual, { tradeIds: p.tradeIds });
      notifyChange();
      return true;
    });
  }

  h('settings:set', patch => {
    const s = store.setSettings(patch);
    const keys = Object.keys(patch || {});
    if (keys.length && keys.every(k => k === 'savedFilter')) return s;
    ingestor.invalidate(); applyLoginItem(s); pushEaConfig(); notifyChange(); checkAwake();
    if ('scannerOff' in patch) { for (const w of alertsWatchers) w.poll(); checkScanner(); }   // a scanner turned on or off
    if ('calendarDir' in patch && calendarWatcher) calendarWatcher.setDir(calendarDirFor(watcher.dir, s));
    return s;
  });
  h('tags:save', t => { const r = store.saveTag(t); notifyChange(); return r; });
  h('tags:reorder', ids => { store.reorderTags(ids); notifyChange(); return true; });
  h('account:update', a => { store.updateAccount(a); ingestor.invalidate(); notifyChange(); return true; });
  h('account:setRisk', r => { store.setAccountRisk(r); notifyChange(); return true; });
  h('account:removeRisk', id => { store.removeAccountRisk(id); notifyChange(); return true; });

  h('shot:save', ({ data, ext }) => saveScreenshot(Buffer.from(data), ext));
  h('shot:fromClipboard', () => { const img = clipboard.readImage(); return img.isEmpty() ? null : saveScreenshot(img.toPNG(), 'png'); });
  h('shot:attach', ({ tradeIds, file, phase }) => { for (const id of tradeIds) store.addScreenshot(id, file, phase); notifyChange(); return true; });
  h('shot:remove', id => { store.removeScreenshot(id); notifyChange(); return true; });
  h('shot:open', file => shell.openPath(path.join(store.dataDir, 'screenshots', path.basename(file))));

  h('import:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import trade history', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'MT5 report or CSV', extensions: ['html', 'htm', 'xlsx', 'csv'] }] });
    return r.canceled ? [] : r.filePaths;
  });
  h('import:run', async (files, tzMode) => {
    const results = [];
    for (const f of files) {
      try {
        const parsed = await readImportFile(f, tzMode);
        const res = importPositions(store, ingestor, { ...parsed, fileName: path.basename(f) });
        results.push({ file: path.basename(f), ok: true, account: parsed.info.login || null, server: parsed.info.server || null, found: parsed.positions.length, ...res });
      } catch (e) { results.push({ file: path.basename(f), ok: false, error: e.message }); }
    }
    notifyChange();
    return results;
  });

  // ---------- backup / restore (single .zip) ----------
  h('backup:create', async () => {
    const r = await dialog.showSaveDialog(win, { title: 'Save a backup of the journal', defaultPath: path.join(app.getPath('documents'), backupFileName()),
      filters: [{ name: 'Ledger backup', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return null;
    const out = await createBackupZip(store, r.filePath.toLowerCase().endsWith('.zip') ? r.filePath : r.filePath + '.zip', { appVersion: app.getVersion() });
    return { path: out.path, size: fmtSize(out.size), trades: out.manifest.trades, screenshots: out.manifest.screenshots };
  });

  // Shared second half of a restore: describe, confirm, save a safety zip, swap, restart.
  async function confirmAndRestore({ label, dbFile, screenshotsDir, manifest, cleanup }) {
    let summary;
    try { summary = inspectDb(dbFile); } catch { cleanup?.(); return { error: 'The backup’s database could not be read as a Ledger journal.' }; }
    const current = store.get('SELECT COUNT(*) c FROM trades').c;
    const when = ms => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const safety = path.join(store.dataDir, 'backups', backupFileName('Before restore'));
    const c = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Restore and restart', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Restore “${label}”?`,
      detail: `${manifest?.created ? `Backup made ${when(Date.parse(manifest.created))}${manifest.appVersion ? ` with Ledger ${manifest.appVersion}` : ''}.\n` : ''}` +
        `It has ${summary.trades} trades on ${summary.accounts} account(s), latest trade ${summary.last ? when(summary.last) : 'none'}.\n\n` +
        `It replaces your current journal (${current} trades). Your current journal is saved first to:\n${safety}\n\n` +
        `To undo, restore that file the same way. Trades closed after the backup was made are not in it; re-import your MT5 history afterwards to fill the gap.`,
    });
    if (c.response !== 0) { cleanup?.(); return null; }
    fs.mkdirSync(path.dirname(safety), { recursive: true });
    await createBackupZip(store, safety, { appVersion: app.getVersion() });
    watcher.stop();
    for (const w of alertsWatchers) w.stop();
    calendarWatcher?.stop();
    captures?.stop();
    store.close();
    let failed = null;
    try { swapInJournal(store.dataDir, dbFile, screenshotsDir); } catch (e) { failed = e; }
    cleanup?.();
    // the journal is closed either way, so Ledger restarts: on the restored journal, or on the unchanged one
    if (failed) {
      await dialog.showMessageBox(win, { type: 'error', message: 'The backup could not be restored',
        detail: `${failed.message}\n\nYour journal was not changed. Another program (for example OneDrive or the Claude app) was using the file. Ledger will restart; then try the restore again.` });
    }
    quitting = true; app.relaunch(); app.exit(0);
    return failed ? { error: failed.message } : { ok: true };
  }

  h('backup:restore', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a Ledger backup (.zip)', properties: ['openFile'],
      defaultPath: app.getPath('documents'), filters: [{ name: 'Ledger backup', extensions: ['zip'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    let x;
    try { x = await extractBackupZip(r.filePaths[0]); } catch (e) { return { error: e.message }; }
    return confirmAndRestore({ label: path.basename(r.filePaths[0]), ...x, cleanup: () => fs.rmSync(x.dir, { recursive: true, force: true }) });
  });

  // Backups made before 1.2.4 were folders (ledger.db + screenshots/).
  h('backup:restoreFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose an older Ledger backup folder', properties: ['openDirectory'] });
    if (r.canceled) return null;
    const src = r.filePaths[0];
    if (!fs.existsSync(path.join(src, 'ledger.db'))) return { error: 'That folder has no ledger.db. Choose a folder made by an older “Back up now”.' };
    if (path.resolve(src) === path.resolve(store.dataDir)) return { error: 'That is the journal currently in use.' };
    return confirmAndRestore({ label: path.basename(src), dbFile: path.join(src, 'ledger.db'), screenshotsDir: path.join(src, 'screenshots') });
  });
  h('export:csv', async () => {
    const r = await dialog.showSaveDialog(win, { title: 'Export trades as CSV', defaultPath: `ledger-trades-${new Date().toISOString().slice(0, 10)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled) return null;
    fs.writeFileSync(r.filePath, '﻿' + tradesToCsv(store.listTrades(), store.listTags()));
    return r.filePath;
  });
  h('datadir:change', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a new data folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return null;
    const target = path.join(r.filePaths[0], 'Ledger');
    if (path.resolve(target) === path.resolve(store.dataDir)) return null;
    fs.mkdirSync(path.join(target, 'screenshots'), { recursive: true });
    if (fs.existsSync(path.join(target, 'ledger.db'))) {
      const c = await dialog.showMessageBox(win, { type: 'question', buttons: ['Use the existing journal there', 'Cancel'], defaultId: 1,
        message: 'That folder already contains a Ledger journal.', detail: 'Ledger will switch to it. Your current journal stays where it is.' });
      if (c.response !== 0) return null;
    } else {
      store.backupTo(path.join(target, 'ledger.db'));
      fs.cpSync(path.join(store.dataDir, 'screenshots'), path.join(target, 'screenshots'), { recursive: true });
    }
    captures?.stop();
    writeConfig({ ...readConfig(), dataDir: target });
    quitting = true; app.relaunch(); app.exit(0);
    return target;
  });
  h('folder:open', which => {
    const dir = { bridge: watcher.dir, backups: backupsDir(store.dataDir), logs: logDir() }[which] || store.dataDir;
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  h('backup:status', () => autoBackupStatus(store.dataDir));
  h('drive:status', () => getDriveStatus());
  h('drive:importCredentials', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose Google OAuth Desktop credentials (.json)',
      properties: ['openFile'],
      filters: [{ name: 'Google OAuth JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    driveAuth.setCredentials(fs.readFileSync(r.filePaths[0], 'utf8'));
    driveLastError = null;
    sendDriveStatus();
    return getDriveStatus();
  });
  h('drive:setCredentials', creds => {
    driveAuth.setCredentials(creds);
    driveLastError = null;
    sendDriveStatus();
    return getDriveStatus();
  });
  h('drive:connect', async () => {
    driveLastError = null;
    const p = driveAuth.authorize();
    sendDriveStatus();
    try {
      await p;
      store.setSettings({ driveBackupEnabled: true });
      driveFailCount = 0;
      driveRetryAt = 0;
      notifyChange();
      sendDriveStatus();
      return getDriveStatus();
    } catch (e) {
      driveLastError = e?.message || String(e);
      sendDriveStatus();
      throw e;
    }
  });
  h('drive:cancelConnect', () => { driveAuth.cancelAuthorize(); sendDriveStatus(); return getDriveStatus(); });
  h('drive:disconnect', async () => {
    await driveAuth.disconnect({ keepClient: true });
    store.setSettings({ driveBackupEnabled: false });
    driveLastError = null;
    notifyChange();
    sendDriveStatus();
    return getDriveStatus();
  });
  h('drive:backupNow', () => triggerDriveBackup({ force: true }));
  h('drive:listBackups', async () => {
    if (!driveAuth?.status().connected) throw new Error('Google Drive is not connected.');
    const s = store.getSettings();
    return listDriveBackups({
      auth: driveAuth,
      folderName: s.driveBackupFolder || 'Ledger Backups',
      dataDir: store.dataDir,
    });
  });
  h('drive:restore', async (opts = {}) => {
    if (!driveAuth?.status().connected) return { error: 'Google Drive is not connected.' };
    if (driveRunning) return { error: 'A Google Drive backup or restore is already running.' };
    driveRunning = true;
    driveLastError = null;
    driveProgress = { phase: 'restore', text: 'Connecting to Google Drive…' };
    sendDriveStatus();
    let dl;
    try {
      const s = store.getSettings();
      dl = await downloadDriveBackup({
        auth: driveAuth,
        folderName: s.driveBackupFolder || 'Ledger Backups',
        dbFileId: opts?.dbFileId || null,
        dataDir: store.dataDir,
        existingScreenshotsDir: path.join(store.dataDir, 'screenshots'),
        includeScreenshots: opts?.includeScreenshots !== false,
        onProgress: p => { driveProgress = p; sendDriveStatus(); },
      });
    } catch (e) {
      driveLastError = e?.message || String(e);
      return { error: driveLastError };
    } finally {
      driveRunning = false;
      driveProgress = null;
      sendDriveStatus();
    }
    return confirmAndRestore({
      label: dl.label,
      dbFile: dl.dbFile,
      screenshotsDir: dl.screenshotsDir,
      manifest: dl.manifest,
      cleanup: () => fs.rmSync(dl.dir, { recursive: true, force: true }),
    });
  });
  h('drive:openFolder', () => {
    const url = driveFolderUrl(readDriveState(store.dataDir).rootId);
    if (url) return shell.openExternal(url);
    return null;
  });

  h('ea:terminals', () => findTerminals());
  h('mt5:status', () => mt5);
  h('ea:install', ids => installBridge(ids, resourcePath('ea')));
  h('ea:openSource', () => shell.showItemInFolder(path.join(resourcePath('ea'), 'LedgerBridge.mq5')));
  h('events:recent', () => store.recentEvents(60));

  // ---------- AI analysis (spec 2.6) ----------
  h('ai:models', () => ANTHROPIC_MODELS.map(({ id, label, price }) => ({ id, label, price })));
  h('ai:keys', () => (process.env.LEDGER_AI_FAKE ? { anthropic: '…fake', openai: null } : keyStatus()));
  h('ai:setKey', (provider, key) => { setKey(provider, key); return keyStatus(); });
  h('ai:reset', id => { ai.reset(id); return true; });
  const askWithEvents = (conversationId, question, effort) =>
    ai.ask({ conversationId, question, effort }, ev => send('ai:event', { conversationId, ...ev }));
  h('ai:ask', ({ conversationId, question }) => askWithEvents(conversationId, question, 'medium'));
  h('ai:review', ({ conversationId, kind }) => askWithEvents(conversationId, reviewPrompt(kind), 'high'));
  h('connector:status', () => ({ entry: connectorEntry(), paths: configPaths(), status: connectorStatus(connectorEntry()) }));
  h('connector:set', enabled => {
    const r = setConnector(enabled, connectorEntry());
    if (r.ok) store.setSettings({ aiConnector: !!enabled });
    if (enabled) startConnectorWatch(); else stopConnectorWatch();
    notifyChange();
    return r;
  });
}

app.on('second-instance', () => showWindow());

// Opens the journal and checks it isn't damaged. If it is, or it can't be opened at all, offers to put back the
// newest automatic copy (the damaged files are moved into backups/, never deleted). Null when Ledger should quit.
function openJournal() {
  const dir = dataDir(), opts = { appVersion: app.getVersion() };
  let s = null, problem = null;
  try {
    s = new Store(dir, opts);
    const chk = s.quickCheck();
    if (chk !== 'ok') { problem = chk; s.close(); s = null; }
  } catch (e) { problem = e.message; try { s?.close(); } catch { /* not open */ } s = null; }
  if (s) return s;
  console.error('[journal] could not be opened:', problem);
  // another program holding the file for a moment is not damage: offer to try again instead
  if (/locked|busy|EBUSY|EPERM/i.test(problem)) {
    const r = dialog.showMessageBoxSync({ type: 'warning', buttons: ['Try again', 'Quit'], defaultId: 0, cancelId: 1, title: 'Ledger',
      message: 'Another program is using your journal', detail: `${problem}\n\nFor example OneDrive while it syncs, or the Claude app. Wait a few seconds, then try again.` });
    if (r === 0) return openJournal();
    quitting = true; app.quit(); return null;
  }
  const c = dialog.showMessageBoxSync({
    type: 'error', buttons: ['Put back the newest copy', 'Quit'], defaultId: 0, cancelId: 1, title: 'Ledger',
    message: 'Ledger could not open your journal',
    detail: `${problem}\n\nLedger keeps a copy of the journal every day in ${backupsDir(dir)}. It can put back the newest one that reads correctly. ` +
      'The damaged files are moved into that folder, not deleted. Trades closed since that copy can be re-imported from MT5 afterwards.',
  });
  if (c !== 0) { quitting = true; app.quit(); return null; }
  let r;
  try { r = restoreNewestCopy(dir); }
  catch (e) { r = { error: e?.message || String(e) }; }
  if (r.error) {
    dialog.showMessageBoxSync({ type: 'error', title: 'Ledger', message: 'No copy could be put back', detail: `${r.error}\n\nYour journal files were not changed.` });
    quitting = true; app.quit(); return null;
  }
  console.log('[journal] put back', r.restored, '- damaged files kept in', r.aside);
  dialog.showMessageBoxSync({ type: 'info', title: 'Ledger', message: `Your journal was put back from ${r.restored}`,
    detail: `It has ${r.trades} trades. The damaged files are in:\n${r.aside}\n\nRe-import your MT5 history (Import history) to add trades closed since then.` });
  return new Store(dir, opts);
}

app.whenReady().then(() => {
  // Opening with the app's version keeps a copy of the journal as the previous version left it (db.js), before
  // the schema is upgraded or R is recomputed.
  store = openJournal();
  if (!store) return;
  if (store.upgradeCopy) console.log('[backup] kept a copy before the upgrade:', path.basename(store.upgradeCopy));
  ingestor = new Ingestor(store, { onTradeOpened, onTradeClosed, onChange: notifyChange, onHeartbeat: notifyStatus, onAccountAdded: notifyChange });
  ingestor.rederiveAll();
  watcher = new BridgeWatcher({
    dir: process.env.LEDGER_BRIDGE_DIR || defaultBridgeDir(),
    onEvent: (ev, file) => {
      ingestor.handle(ev, file);
      if (ev.type !== 'heartbeat') store.logEvent(file, ev.type, true, ev.position?.symbol || null);
    },
    onError: (file, err, ev) => { store.logEvent(file, ev?.type || '?', false, err.message); console.error('event failed', file, err); notifyChange(); },
    log: m => console.log('[bridge]', m),
  });

  protocol.handle('ledger', req => {
    const u = new URL(req.url);
    const file = path.join(store.dataDir, 'screenshots', path.basename(decodeURIComponent(u.pathname)));
    return net.fetch(pathToFileURL(file).toString());
  });

  registerIpc();
  createWindow();
  createTray();
  applyLoginItem(store.getSettings());
  watcher.start();
  pushEaConfig();
  // one watcher per scanner, each on its own folder; they share the bridge's list of alerts to work out
  const alertLog = m => console.log('[alerts]', new Date().toISOString().slice(11, 23), m);
  const watchList = new AlertWatchList(watcher.dir, store, alertLog);
  alertsWatchers = SCANNERS.map(sc => new AlertsWatcher({ scanner: sc, dir: scannerDirFor(watcher.dir, sc), bridgeDir: watcher.dir, store,
    version: app.getVersion(), watchList, isOn: () => scannerOn(sc.id, store.getSettings()), onChange: notifyChange, onStatus: () => checkScanner(), log: alertLog }));
  for (const w of alertsWatchers) w.start();
  watchScreenshots();
  calendarWatcher = new CalendarWatcher({ dir: calendarDirFor(watcher.dir, store.getSettings()), store, onChange: notifyChange, log: alertLog });
  calendarWatcher.start();
  ai = new AiService({
    getJournal: () => loadJournal(store.db), extras: id => loadTradeExtras(store.db, id),
    dataDir: () => store.dataDir, getKey,
    ...(process.env.LEDGER_AI_FAKE ? fakeAi() : {}),
  });
  driveAuth = createElectronDriveAuth({ app, safeStorage, shell });
  try { refreshConnector(); startConnectorWatch(); } catch (e) { console.error('connector refresh failed', e); }
  // re-evaluate EA connection status regularly
  setInterval(() => { send('status:tick'); checkRejected(); checkAwake(); }, 15000);
  checkAwake();
  const check = () => checkTerminals().catch(e => console.error('MT5 terminal check failed', e));
  setTimeout(() => { check(); setInterval(check, 60000); }, 5000);
  // One copy of the journal a day (auto-backup.js): soon after starting, then checked every hour, since Ledger
  // stays running in the tray for days.
  const autoBackup = () => {
    if (!store || quitting) return;
    try {
      const r = runAutoBackup(store);
      if (r.made) console.log('[backup] saved', path.basename(r.file), r.pruned.length ? `and removed ${r.pruned.length} old` : '');
      if (r.error) console.error('[backup] failed:', r.error);
    } catch (e) { console.error('[backup] failed', e); }
  };
  setTimeout(() => { autoBackup(); setInterval(autoBackup, 3600000); }, 10000);
  // Daily incremental Google Drive backup (23:00 local + sleep catch-up; checked every 5 minutes).
  setTimeout(() => { checkDriveBackup(); setInterval(checkDriveBackup, 5 * 60000); }, 20000);
});

app.on('before-quit', () => { quitting = true; driveAuth?.cancelAuthorize(); keepAwake.set(false); watcher?.stop(); for (const w of alertsWatchers) w.stop(); calendarWatcher?.stop(); captures?.stop(); store?.close(); });
app.on('window-all-closed', () => { /* stay in the tray */ });
