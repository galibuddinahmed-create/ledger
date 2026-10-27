// Scanner alerts: the live link between SmaEngulfScanner and Ledger, through the scanner's folder in Common\Files.
//   <server>_alerts.csv    scanner -> Ledger   one line per alert, written the moment it goes out (1.20+)
//   <server>.csv           scanner -> Ledger   the every-signal log before 1.20 (its "alert" rows are read too)
//   <server>_scanner.json  scanner -> Ledger   heartbeat every 10 s: version, terminal, last alert (1.21+)
//   ledger.txt             Ledger -> scanner   heartbeat every 10 s and after new alerts: what Ledger has received
//   TradeJournal\alert_watch.csv  Ledger -> bridge  alerts without a final what-if yet
// The folder is watched, so a new alert is in the journal within about a second; a 10 s poll backs the watch up.
// The scanner folder is the bridge folder's sibling, so a sandbox (LEDGER_BRIDGE_DIR) has its own.
import fs from 'node:fs';
import path from 'node:path';
import { parseAlertsCsv, parseScannerStatus, scannerFileKind, ledgerTxt, ledgerServers, compareVersions } from '../shared/alerts.js';
import { findTerminals } from './ea-install.js';

export const alertsDirFor = bridgeDir => path.join(path.dirname(bridgeDir), 'SmaEngulfScanner');
const WATCH_HEADER = 'alert_id,server,symbol,side,alert_utc_ms,low,high,buffer_points\r\n';
const LEDGER_FILE = 'ledger.txt';
const POLL_MS = 10000;

// The newest SmaEngulfScanner version installed in any MT5 terminal (#property version of its .mq5), or null.
export function installedScannerVersion(terminals = findTerminals()) {
  let best = null;
  for (const t of terminals) {
    try {
      const src = fs.readFileSync(path.join(t.dir, 'MQL5', 'Indicators', 'SmaEngulfScanner.mq5'), 'latin1');
      const v = /#property\s+version\s+"([\d.]+)"/.exec(src)?.[1];
      if (v && (!best || compareVersions(v, best) > 0)) best = v;
    } catch { /* not installed in this terminal */ }
  }
  return best;
}

export class AlertsWatcher {
  constructor({ dir, bridgeDir, store, version = '', onChange = () => {}, onStatus = () => {}, log = () => {}, installed = installedScannerVersion }) {
    this.dir = dir;
    this.bridgeDir = bridgeDir;
    this.store = store;
    this.version = version;
    this.onChange = onChange;
    this.onStatus = onStatus;
    this.log = log;
    this.installedOf = installed;
    this.seen = new Map();        // file -> size:mtime already read
    this.files = new Map();       // file -> { kind, server, mtime }
    this.statuses = new Map();    // server -> the scanner's last heartbeat
    this.received = new Map();    // server -> { id, at }: when Ledger first read the newest alert
    this.lastWatch = null;
    this.lastLedger = 0;
    this.installed = null;
    this.installedAt = 0;
  }

  start() {
    this.started = true;
    this.timer = setInterval(() => this.poll(), POLL_MS);
    this.poll();
  }
  stop() { this.started = false; clearInterval(this.timer); clearTimeout(this.soon); this.watcher?.close(); this.watcher = null; }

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
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = null; });   // folder gone: the poll tries again
    } catch { this.watcher = null; }   // no folder yet (no scanner): the poll tries again
  }

  poll() {
    try {
      let added = 0, statusChanged = false;
      const names = this.list();
      for (const f of [...this.files.keys()]) if (!names.includes(f)) { this.files.delete(f); this.seen.delete(f); statusChanged = true; }
      for (const f of names) {
        const kind = scannerFileKind(f);
        if (!kind) continue;
        const full = path.join(this.dir, f);
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        const sig = `${st.size}:${st.mtimeMs}`;
        if (this.seen.get(f) === sig) continue;
        let text;
        try { text = fs.readFileSync(full, 'latin1'); } catch { continue; }   // being written: next pass
        if (kind.kind === 'status') {
          const s = parseScannerStatus(text);
          if (!s) continue;                                                  // half-written: next pass
          this.statuses.set(s.server || kind.server, { ...s, server: s.server || kind.server });
        } else {
          added += this.store.upsertAlerts(parseAlertsCsv(text, kind.server));
          this.files.set(f, { ...kind, mtime: st.mtimeMs });
        }
        this.seen.set(f, sig);
        statusChanged = true;
      }
      this.writeWatchList();
      this.writeLedger(added > 0);
      this.watch();
      if (added) { this.log(`${added} new scanner alert(s)`); this.onChange(); }
      if (statusChanged) this.onStatus();
    } catch (e) { this.log('alerts: ' + e.message); }
  }

  list() {
    try { return fs.readdirSync(this.dir).sort(); } catch { return []; }
  }

  installedVersion() {
    if (Date.now() - this.installedAt > 60000) { this.installed = this.installedOf(); this.installedAt = Date.now(); }
    return this.installed;
  }

  // What Ledger knows about the scanner, for scannerHealth().
  status() {
    return { files: [...this.files.values()], statuses: [...this.statuses.values()], installed: this.installedVersion(), today: this.today || {} };
  }

  // The bridge reads this with its config; a row leaves once the bridge has sent its final result.
  writeWatchList() {
    const buf = Math.max(0, Math.round(Number(this.store.getSettings().alertsStopBuffer) || 0));
    const text = WATCH_HEADER + this.store.alertsToTrack()
      .filter(a => Number.isFinite(a.low) && Number.isFinite(a.high))
      .map(a => `${a.alert_id},${a.server},${a.symbol},${a.side},${a.alert_utc},${a.low},${a.high},${buf}\r\n`).join('');
    if (text === this.lastWatch) return;
    try {
      fs.mkdirSync(this.bridgeDir, { recursive: true });
      const tmp = path.join(this.bridgeDir, 'alert_watch.csv.tmp');
      fs.writeFileSync(tmp, text, 'latin1');
      fs.renameSync(tmp, path.join(this.bridgeDir, 'alert_watch.csv'));
      this.lastWatch = text;
    } catch (e) { this.log('could not write alert_watch.csv: ' + e.message); }
  }

  // Ledger's heartbeat for the scanner's panel: every poll, and at once when new alerts came in. If the scanner is
  // reading it at that moment the rename fails and the next pass writes it.
  writeLedger(force) {
    const now = Date.now();
    if (!force && now - this.lastLedger < POLL_MS - 1000) return;
    const day = new Date(now); day.setHours(0, 0, 0, 0);
    const counted = ledgerServers(this.store.listAlerts(), day.getTime());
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
