// Scanner alerts: the live link between each scanner (SmaEngulfScanner, BandReversalScanner) and Ledger, through the
// scanner's own folder in Common\Files. One AlertsWatcher per scanner:
//   <server>_alerts.csv    scanner -> Ledger   one line per alert, written the moment it goes out
//   <server>.csv           scanner -> Ledger   SmaEngulfScanner's every-signal log before 1.20 (its "alert" rows)
//   <server>_scanner.json  scanner -> Ledger   heartbeat every 10 s: version, terminal, last alert (SES 1.21+, BRS 1.02+)
//   ledger.txt             Ledger -> scanner   heartbeat every 10 s and after new alerts: what Ledger has received
//   TradeJournal\alert_watch.csv  Ledger -> bridge  alerts of every scanner without a final what-if yet (AlertWatchList)
// The folder is watched, so a new alert is in the journal within about a second; a 10 s poll backs the watch up.
// Each scanner folder is the bridge folder's sibling, so a sandbox (LEDGER_BRIDGE_DIR) has its own.
import fs from 'node:fs';
import path from 'node:path';
import { parseAlertsCsv, parseScannerStatus, scannerFileKind, ledgerTxt, ledgerServers, compareVersions, SCANNERS, scannerIdOf, alertCounted } from '../shared/alerts.js';
import { parseCoilsCsv } from '../shared/coils.js';
import { parseCalendarJson } from '../shared/events.js';
import { findTerminals } from './ea-install.js';
import { readText } from './watcher.js';

export const scannerDirFor = (bridgeDir, scanner = SCANNERS[0]) => path.join(path.dirname(bridgeDir), scanner.folder);
export const alertsDirFor = bridgeDir => scannerDirFor(bridgeDir, SCANNERS[0]);
export const calendarDirFor = (bridgeDir, settings) => (settings?.calendarDir && String(settings.calendarDir).trim()) || path.join(path.dirname(bridgeDir), 'SesCompanion');
const WATCH_HEADER = 'alert_id,server,symbol,side,alert_utc_ms,low,high,buffer_points,tf,candle_open_utc_ms,stop_bars,add_spread\r\n';
const LEDGER_FILE = 'ledger.txt';
const POLL_MS = 10000;

// The newest version of a scanner installed in any MT5 terminal (#property version of its .mq5), or null.
export function installedScannerVersion(terminals = findTerminals(), name = SCANNERS[0].name) {
  let best = null;
  for (const t of terminals) {
    try {
      const src = fs.readFileSync(path.join(t.dir, 'MQL5', 'Indicators', `${name}.mq5`), 'latin1');
      const v = /#property\s+version\s+"([\d.]+)"/.exec(src)?.[1];
      if (v && (!best || compareVersions(v, best) > 0)) best = v;
    } catch { /* not installed in this terminal */ }
  }
  return best;
}

// The bridge reads TradeJournal\alert_watch.csv with its config and works out a what-if for each alert listed; a row
// leaves once the bridge has sent its final result. One list for all scanners (the watchers share it), without the
// alerts of a scanner that was turned off at the time.
export class AlertWatchList {
  constructor(bridgeDir, store, log = () => {}) { this.bridgeDir = bridgeDir; this.store = store; this.log = log; this.last = null; }
  write() {
    const s = this.store.getSettings();
    const buf = Math.max(0, Math.round(Number(s.alertsStopBuffer) || 0));
    const stopBars = Math.max(1, Math.min(5, Math.round(Number(s.alertsStopBars) || 2)));
    const addSpread = s.alertsStopSpread !== false ? 1 : 0;
    const text = WATCH_HEADER + this.store.alertsToTrack()
      .filter(a => Number.isFinite(a.low) && Number.isFinite(a.high) && alertCounted(a, s))
      .map(a => `${a.alert_id},${a.server},${a.symbol},${a.side},${a.alert_utc},${a.low},${a.high},${buf},${a.tf || ''},${Number.isFinite(a.candle_open_utc) ? a.candle_open_utc : 0},${stopBars},${addSpread}\r\n`).join('');
    if (text === this.last) return;
    try {
      fs.mkdirSync(this.bridgeDir, { recursive: true });
      const tmp = path.join(this.bridgeDir, 'alert_watch.csv.tmp');
      fs.writeFileSync(tmp, text, 'latin1');
      fs.renameSync(tmp, path.join(this.bridgeDir, 'alert_watch.csv'));
      this.last = text;
    } catch (e) { this.log('could not write alert_watch.csv: ' + e.message); }
  }
}

export class AlertsWatcher {
  constructor({ scanner = SCANNERS[0], dir, bridgeDir, store, version = '', onChange = () => {}, onStatus = () => {}, log = () => {},
    installed = () => installedScannerVersion(undefined, scanner.name), isOn = () => true, watchList = null }) {
    this.scanner = scanner;
    this.dir = dir || scannerDirFor(bridgeDir, scanner);
    this.bridgeDir = bridgeDir;
    this.store = store;
    this.version = version;
    this.onChange = onChange;
    this.onStatus = onStatus;
    this.log = log;
    this.installedOf = installed;
    this.isOn = isOn;
    this.watchList = watchList || new AlertWatchList(bridgeDir, store, log);
    this.seen = new Map();        // file -> size:mtime already read
    this.files = new Map();       // file -> { kind, server, mtime }
    this.statuses = new Map();    // server -> the scanner's last heartbeat
    this.received = new Map();    // server -> { id, at }: when Ledger first read the newest alert
    this.lastLedger = 0;
    this.installed = null;
    this.installedAt = 0;
  }

  start() {
    this.started = true;
    this.timer = setInterval(() => this.poll(), POLL_MS);
    this.poll();
  }
  stop() { this.started = false; clearInterval(this.timer); clearTimeout(this.soon); this.unwatch(); }
  unwatch() { this.watcher?.close(); this.watcher = null; }

  // A change in the folder reads it ~300 ms later (several writes in a row give one read). Ledger's own ledger.txt
  // is ignored, or each write would start the next.
  watch() {
    if (this.watcher || !this.started) return;
    try {
      this.watcher = fs.watch(this.dir, (ev, name) => {
        if (name && (name === LEDGER_FILE || name.startsWith(LEDGER_FILE + '.'))) return;
        clearTimeout(this.soon);
        this.soon = setTimeout(() => this.poll(), 300);
      });
      this.watcher.on('error', () => this.unwatch());   // folder gone: the poll tries again
    } catch { this.watcher = null; }   // no folder yet (no scanner): the poll tries again
  }

  // Turned off in Settings: Ledger stops listening (no reading, no ledger.txt, so the scanner's panel says Ledger is
  // off); what it read before is forgotten, so turning it back on reads the folder afresh.
  off() {
    this.unwatch();
    if (this.seen.size || this.files.size || this.statuses.size || this.today) {
      this.seen.clear(); this.files.clear(); this.statuses.clear(); this.today = 0; this.onStatus();
    }
  }

  poll() {
    try {
      if (!this.isOn()) { this.off(); this.watchList.write(); return; }
      let added = 0, coilsAdded = 0, statusChanged = false;
      const names = this.list();
      for (const f of [...this.files.keys()]) {
        if (!names.includes(f)) {
          const prev = this.files.get(f);
          if (prev?.kind === 'status') this.statuses.delete(prev.server);
          this.files.delete(f); this.seen.delete(f); statusChanged = true;
        }
      }
      for (const f of names) {
        const kind = scannerFileKind(f, this.scanner.id);
        if (!kind) continue;
        const full = path.join(this.dir, f);
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        const sig = `${st.size}:${st.mtimeMs}`;
        if (this.seen.get(f) === sig) continue;
        let text;
        try { text = readText(full); } catch { continue; }   // being written: next pass
        if (kind.kind === 'status') {
          const s = parseScannerStatus(text);
          if (!s) continue;                                                  // half-written: next pass
          const srv = s.server || kind.server;
          this.statuses.set(srv, { ...s, server: srv });
          this.files.set(f, { kind: 'status', server: srv, mtime: st.mtimeMs });
          statusChanged = true;
        } else if (kind.kind === 'coils') {
          coilsAdded += this.store.upsertCoils(parseCoilsCsv(text, kind.server));
          this.files.set(f, { ...kind, mtime: st.mtimeMs });
        } else {
          added += this.store.upsertAlerts(parseAlertsCsv(text, kind.server, { scanner: this.scanner.id }));
          this.files.set(f, { ...kind, mtime: st.mtimeMs });
        }
        this.seen.set(f, sig);
        statusChanged = true;
      }
      this.watchList.write();
      this.writeLedger(added > 0);
      this.watch();
      if (added || coilsAdded) {
        if (added) this.log(`${added} new ${this.scanner.name} alert(s)`);
        if (coilsAdded) this.log(`${coilsAdded} new ${this.scanner.name} coil(s)`);
        this.onChange();
      }
      if (statusChanged) this.onStatus();
    } catch (e) { this.log(`${this.scanner.name}: ${e.message}`); }
  }

  list() {
    try { return fs.readdirSync(this.dir).sort(); } catch { return []; }
  }

  installedVersion() {
    if (Date.now() - this.installedAt > 60000) { this.installed = this.installedOf(); this.installedAt = Date.now(); }
    return this.installed;
  }

  // What Ledger knows about this scanner, for scannerHealth().
  status() {
    return { scanner: this.scanner.id, files: [...this.files.values()], statuses: [...this.statuses.values()], installed: this.installedVersion(), today: this.today || {} };
  }

  // Ledger's heartbeat for the scanner's panel: every poll, and at once when new alerts came in. If the scanner is
  // reading it at that moment the rename fails and the next pass writes it.
  writeLedger(force) {
    const now = Date.now();
    if (!force && now - this.lastLedger < POLL_MS - 1000) return;
    const day = new Date(now); day.setHours(0, 0, 0, 0);
    const mine = this.store.listAlerts().filter(a => scannerIdOf(a) === this.scanner.id);
    const counted = ledgerServers(mine, day.getTime());
    this.today = Object.fromEntries(counted.map(s => [s.server, s.alerts_today]));
    const servers = counted.map(s => {
      const r = this.received.get(s.server);
      const at = r?.id === s.last_alert ? r.at : now;
      this.received.set(s.server, { id: s.last_alert, at });
      return { ...s, received: at };
    });
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = path.join(this.dir, LEDGER_FILE + '.tmp');
      fs.writeFileSync(tmp, ledgerTxt({ version: this.version, now, installed: this.installedVersion(), servers }), 'latin1');
      fs.renameSync(tmp, path.join(this.dir, LEDGER_FILE));
      this.lastLedger = now;
    } catch { /* the scanner has it open: next pass */ }
  }
}

// Economic calendar watcher: reads SesCompanion's calendar-ledger.json (format v1) into the events table.
export class CalendarWatcher {
  constructor({ dir, store, onChange = () => {}, log = () => {}, fileName = 'calendar-ledger.json' }) {
    this.dir = dir;
    this.store = store;
    this.onChange = onChange;
    this.log = log;
    this.fileName = fileName;
    this.sig = null;
    this.watcher = null;
    this.timer = null;
    this.soon = null;
  }

  start() {
    this.poll();
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.soon);
    this.unwatch();
  }

  setDir(dir) {
    if (dir === this.dir) return;
    this.dir = dir;
    this.sig = null;
    this.unwatch();
    this.poll();
  }

  unwatch() {
    try { this.watcher?.close(); } catch { /* gone */ }
    this.watcher = null;
  }

  watch() {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(this.dir, { persistent: false }, (_ev, name) => {
        if (name && name.toLowerCase() !== this.fileName.toLowerCase()) return;
        clearTimeout(this.soon);
        this.soon = setTimeout(() => this.poll(), 300);
      });
      this.watcher.on('error', () => this.unwatch());
    } catch { this.watcher = null; }
  }

  poll() {
    try {
      this.watch();
      const full = path.join(this.dir, this.fileName);
      let st;
      try { st = fs.statSync(full); } catch { return; }
      const sig = `${st.size}:${st.mtimeMs}`;
      if (this.sig === sig) return;
      let text;
      try { text = readText(full); } catch { return; }
      const parsed = parseCalendarJson(text);
      if (!parsed) return;
      const range = Number.isFinite(parsed.from_utc) && Number.isFinite(parsed.to_utc) ? [parsed.from_utc, parsed.to_utc] : null;
      const prevCoverage = JSON.stringify(this.store.calendarCoverage());
      const changed = this.store.upsertEvents(parsed.events, range);
      const coverageChanged = JSON.stringify(this.store.calendarCoverage()) !== prevCoverage;
      this.sig = sig;
      if (changed || coverageChanged) {
        if (changed) this.log(`${changed} calendar event(s) updated`);
        this.onChange();
      }
    } catch (e) { this.log(`calendar: ${e.message}`); }
  }
}
