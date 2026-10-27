// Scanner alerts: reads SmaEngulfScanner's alert logs into the journal and tells the MT5 bridge which alerts it still has
// to work out the what-if for.
//   <Common>\Files\SmaEngulfScanner\<server>_alerts.csv   written by the scanner, one line per alert sent
//   <Common>\Files\TradeJournal\alert_watch.csv           written here: alerts without a final what-if yet
// The scanner folder is the bridge folder's sibling, so a sandbox (LEDGER_BRIDGE_DIR) has its own.
import fs from 'node:fs';
import path from 'node:path';
import { parseAlertsCsv } from '../shared/alerts.js';

export const alertsDirFor = bridgeDir => path.join(path.dirname(bridgeDir), 'SmaEngulfScanner');
const WATCH_HEADER = 'alert_id,server,symbol,side,alert_utc_ms,low,high,buffer_points\r\n';

export class AlertsWatcher {
  constructor({ dir, bridgeDir, store, onChange = () => {}, log = () => {} }) {
    this.dir = dir;
    this.bridgeDir = bridgeDir;
    this.store = store;
    this.onChange = onChange;
    this.log = log;
    this.seen = new Map();      // file -> size:mtime already read
    this.lastWatch = null;
  }

  start() { this.timer = setInterval(() => this.poll(), 10000); this.poll(); }
  stop() { clearInterval(this.timer); }

  poll() {
    try {
      let added = 0;
      for (const f of this.files()) {
        const full = path.join(this.dir, f);
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        const sig = `${st.size}:${st.mtimeMs}`;
        if (this.seen.get(f) === sig) continue;
        let text;
        try { text = fs.readFileSync(full, 'latin1'); } catch { continue; }   // being written: next pass
        added += this.store.upsertAlerts(parseAlertsCsv(text, f.replace(/_alerts\.csv$/i, '')));
        this.seen.set(f, sig);
      }
      this.writeWatchList();
      if (added) { this.log(`${added} new scanner alert(s)`); this.onChange(); }
    } catch (e) { this.log('alerts: ' + e.message); }
  }

  files() {
    try { return fs.readdirSync(this.dir).filter(f => /_alerts\.csv$/i.test(f)).sort(); } catch { return []; }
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
}
