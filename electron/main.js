import { app, BrowserWindow, Tray, Menu, ipcMain, dialog, Notification, nativeImage, protocol, shell, net, clipboard, powerSaveBlocker } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from './db.js';
import { Ingestor, DERIVE_VERSION } from './ingest.js';
import { BridgeWatcher, defaultBridgeDir } from './watcher.js';
import { AlertsWatcher, alertsDirFor } from './alerts-watch.js';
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
import { matchAlerts, setupsOf, newlyRejected, scannerHealth, scannerHealthText, SCANNER_WARN } from '../shared/alerts.js';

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

let store, ingestor, watcher, alertsWatcher, win, tray, ai, quitting = false;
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
  win.once('ready-to-show', () => { if (!startHidden) win.show(); if (process.env.LEDGER_SHOTS) captureAllPages(process.env.LEDGER_SHOTS).catch(e => console.error('[shots] failed', e)); });
  win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 3) console.error('[renderer]', e.message); });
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
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('http://localhost:5173') && !url.startsWith('file:')) e.preventDefault(); });
}

// Development aid: click through every page and save a screenshot of each (LEDGER_SHOTS=<folder>).
async function captureAllPages(dir) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  console.log('[shots] start');
  await wait(2500);
  console.log('[shots] probing renderer');
  const labels = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.nav')].map(b => b.textContent)`);
  for (let i = 0; i < labels.length; i++) {
    console.log('[shots] page', i, labels[i]);
    await win.webContents.executeJavaScript(`document.querySelectorAll('.nav')[${i}].click(); document.querySelector('.main').scrollTop = 0;`);
    await wait(1800);
    if (process.env.LEDGER_EVAL) console.log('[eval]', i, await win.webContents.executeJavaScript(process.env.LEDGER_EVAL).catch(e => e.message));
    const h = await win.webContents.executeJavaScript(`document.querySelector('.main').scrollHeight`);
    for (let y = 0, part = 0, step = Number(process.env.LEDGER_SHOTS_STEP) || 880; y < Math.min(h, 4000); y += step, part++) {
      await win.webContents.executeJavaScript(`document.querySelector('.main').scrollTop = ${y}`);
      await wait(400);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}-${part}.png`), img.toPNG());
    }
  }
  if (process.env.LEDGER_SHOTS_LIVE) {
    await win.webContents.executeJavaScript(`document.querySelectorAll('.nav')[0].click()`);
    for (let k = 0; k < Number(process.env.LEDGER_SHOTS_LIVE); k++) {
      await wait(4000);
      const clickAt = /\d/.test(process.env.LEDGER_SHOTS_CLICKSAVE || '') ? process.env.LEDGER_SHOTS_CLICKSAVE.split(',').map(Number) : [2, 9];
      if (process.env.LEDGER_SHOTS_CLICKSAVE && clickAt.includes(k)) {
        // dev check of the prompt flow: pick the first chip(s) and save
        await win.webContents.executeJavaScript(`(() => { const c = document.querySelectorAll('.modal .chip'); if (c[0]) c[0].click(); if (c[2]) c[2].click(); })()`);
        await wait(300);
        fs.writeFileSync(path.join(dir, `live-${String(k).padStart(2, '0')}-picked.png`), (await win.webContents.capturePage()).toPNG());
        await win.webContents.executeJavaScript(`document.querySelector('.modal .modal-actions .btn:not(.ghost)')?.click()`);
        await wait(800);
      }
      fs.writeFileSync(path.join(dir, `live-${String(k).padStart(2, '0')}.png`), (await win.webContents.capturePage()).toPNG());
    }
  }
  if (process.env.LEDGER_SHOTS_QUIT) { quitting = true; app.quit(); }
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
  if (!app.isPackaged) return; // in development this would register electron.exe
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

// ---------- the scanner link ----------
// Checked with the terminals every minute and whenever the scanner's folder changes. A scanner that stopped, or a
// copy MT5 hasn't reloaded since an update, gets a notification (at most once an hour) and a red sidebar line.
let scanner = { rows: [], bridge: null };
function checkScanner() {
  if (!store || !alertsWatcher || quitting) return;
  const rows = scannerHealth({ ...alertsWatcher.status(), mt5, graceMs: GRACE_MS }).map(h => ({ ...h, ...scannerHealthText(h), warn: SCANNER_WARN.has(h.state) }));
  scanner = { rows, bridge: bundledBridgeVersion() };
  if (store.getSettings().alertsWarn !== false) for (const r of rows.filter(x => x.warn)) {
    const key = `scanner:${r.server}:${r.state}`;
    if (Date.now() - (warnedAt.get(key) || 0) < 3600000) continue;
    warnedAt.set(key, Date.now());
    if (process.env.LEDGER_NO_NOTIFY || !Notification.isSupported()) continue;
    const n = new Notification({ title: `SmaEngulfScanner: ${r.text.replace(/^Scanner:?\s*/, '')}`, body: r.fix, icon: iconPath() });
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
  const s = store.getSettings();
  let setups;
  try { setups = setupsOf(matchAlerts(store.listAlerts(), store.listTrades(), { before: s.alertsBeforeMin, after: s.alertsAfterMin })); }
  catch { return; }   // the journal is closing (restore, data-folder move)
  const { next, due } = newlyRejected(rejectStates, setups);
  rejectStates = next;
  if (s.alertsAsk === false) return;
  for (const x of due) {
    const payload = { key: x.key };
    send('prompt:reject', payload);
    if (shouldNotify()) queueNotification({ title: `${x.pair} ${x.side} (${x.tfs.join(', ')}) not taken: why?`, body: 'Click to pick a reason and add a screenshot.', channel: 'prompt:reject', payload });
  }
}

// Development aid (LEDGER_AI_FAKE=1): a scripted stand-in for the Claude API, so the panel can be
// exercised without a key or cost. It makes one real journal lookup, then answers.
function fakeAi() {
  return {
    getKey: () => 'fake-key',
    makeAnthropic: () => ({ beta: { messages: { stream(params) {
      const last = params.messages.at(-1);
      const fromTool = Array.isArray(last.content) && last.content[0]?.type === 'tool_result';
      const stats = fromTool ? JSON.parse(last.content[0].content) : null;
      const msg = fromTool
        ? { stop_reason: 'end_turn', model: params.model, usage: { input_tokens: 4200, output_tokens: 380 }, content: [{ type: 'text', text:
          `### H4 entries
Across **${stats.decisions} decisions** on H4, expectancy is **${stats.expectancy_r}R** (95% range ${stats.expectancy_ci95_r?.join('R to ')}R).

| Measure | Value |
|---|---|
| Win rate | ${stats.win_rate_pct}% (${stats.win_rate_ci95_pct?.join('–')}%) |
| Profit factor | ${stats.profit_factor} |

- The range sits above zero, so the edge on H4 is confirmed at this sample (certain).
- The gap to other timeframes overlaps, so it is no reason to trade H4 only (inference).` }] }
        : { stop_reason: 'tool_use', usage: { input_tokens: 3900, output_tokens: 60 }, content: [{ type: 'tool_use', id: 'fake1', name: 'get_summary_stats', input: { filters: { timeframes: ['H4'] } } }] };
      const handlers = [];
      return { on(ev, fn) { if (ev === 'text') handlers.push(fn); return this; },
        async finalMessage() { await new Promise(r => setTimeout(r, 300)); for (const b of msg.content) if (b.type === 'text') handlers.forEach(h => h(b.text)); return msg; } };
    } } } }),
  };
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
// ---------- screenshots ----------
function saveScreenshot(buffer, ext = 'png') {
  const name = `${new Date().toISOString().slice(0, 10)}_${crypto.randomBytes(6).toString('hex')}.${ext.replace(/[^a-z0-9]/gi, '') || 'png'}`;
  fs.writeFileSync(path.join(store.dataDir, 'screenshots', name), buffer);
  return name;
}

function registerIpc() {
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => fn(...args));

  h('app:info', () => ({ version: app.getVersion(), dataDir: store.dataDir, bridgeDir: watcher.dir, packaged: app.isPackaged }));
  h('data:all', () => ({
    trades: store.listTrades(), accounts: store.listAccounts(), tags: store.listTags(), settings: store.getSettings(),
    terminals: store.listTerminals(), diary: store.listDiary(), alerts: store.listAlerts(), accountRisk: store.listAccountRisk(), now: Date.now(),
  }));
  h('alerts:update', (ids, patch) => { store.updateAlerts(ids, patch); notifyChange(); return true; });
  h('alerts:shot', ({ alertId, file }) => { store.addAlertScreenshot(alertId, file); notifyChange(); return true; });
  h('alerts:shotRemove', id => { store.removeAlertScreenshot(id); notifyChange(); return true; });
  h('scanner:status', () => scanner);
  h('awake:status', () => awake);
  h('diary:save', entry => { const r = store.saveDiary(entry); notifyChange(); return r; });
  h('trade:detail', id => store.tradeDetail(id));
  h('trade:edit', (id, patch) => { ingestor.editTrade(id, patch); return store.tradeDetail(id); });
  h('trade:setDecision', (id, decisionId) => { ingestor.setDecision(id, decisionId); notifyChange(); return store.tradeDetail(id); });
  h('trade:decisionTrades', decisionId => store.decisionTrades(decisionId));
  h('prompt:saveEntry', p => { ingestor.saveEntryContext(p); notifyChange(); return true; });
  h('prompt:saveExit', p => { ingestor.saveExitContext(p); notifyChange(); return true; });

  h('settings:set', patch => { const s = store.setSettings(patch); ingestor.invalidate(); applyLoginItem(s); pushEaConfig(); notifyChange(); checkAwake(); return s; });
  h('tags:save', t => { const r = store.saveTag(t); notifyChange(); return r; });
  h('tags:reorder', ids => { store.reorderTags(ids); notifyChange(); return true; });
  h('account:update', a => { store.updateAccount(a); notifyChange(); return true; });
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
    alertsWatcher?.stop();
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
    writeConfig({ ...readConfig(), dataDir: target });
    quitting = true; app.relaunch(); app.exit(0);
    return target;
  });
  h('folder:open', which => shell.openPath(which === 'bridge' ? watcher.dir : store.dataDir));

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

app.whenReady().then(() => {
  store = new Store(dataDir());
  ingestor = new Ingestor(store, { onTradeOpened, onTradeClosed, onChange: notifyChange, onHeartbeat: notifyStatus, onAccountAdded: notifyChange });
  // An upgrade that changes how R is computed recomputes the whole journal once. Keep a copy of it as it was.
  if (store.deriveVersion() < DERIVE_VERSION && store.get('SELECT COUNT(*) c FROM trades').c > 0) {
    try {
      fs.mkdirSync(path.join(store.dataDir, 'backups'), { recursive: true });
      store.backupTo(path.join(store.dataDir, 'backups', backupFileName(`Before upgrade to ${app.getVersion()}`).replace(/\.zip$/, '.db')));
    } catch (e) { console.error('pre-upgrade copy failed', e); }
  }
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
  alertsWatcher = new AlertsWatcher({ dir: alertsDirFor(watcher.dir), bridgeDir: watcher.dir, store, version: app.getVersion(),
    onChange: notifyChange, onStatus: () => checkScanner(), log: m => console.log('[alerts]', new Date().toISOString().slice(11, 23), m) });
  alertsWatcher.start();
  ai = new AiService({
    getJournal: () => loadJournal(store.db), extras: id => loadTradeExtras(store.db, id),
    dataDir: () => store.dataDir, getKey,
    ...(process.env.LEDGER_AI_FAKE ? fakeAi() : {}),
  });
  try { refreshConnector(); startConnectorWatch(); } catch (e) { console.error('connector refresh failed', e); }
  // re-evaluate EA connection status regularly
  setInterval(() => { send('status:tick'); checkRejected(); checkAwake(); }, 15000);
  checkAwake();
  const check = () => checkTerminals().catch(e => console.error('MT5 terminal check failed', e));
  setTimeout(() => { check(); setInterval(check, 60000); }, 5000);
});

app.on('before-quit', () => { quitting = true; keepAwake.set(false); watcher?.stop(); alertsWatcher?.stop(); store?.close(); });
app.on('window-all-closed', () => { /* stay in the tray */ });
