// FXVolIndex's daily figures (1.18): FXVolIndex 1.06+ rewrites Common\Files\FXVolIndex\<server>_daily.csv once per
// server day (and when it starts), one row per day with the weekly and monthly volatility. Ledger reads it into
// fx_vol_days, and every trade gets the row for the day it opened when the journal is read (shared/fxvol.js).
// The folder is watched, with an hourly poll as a safety net; it is the bridge folder's sibling, so a sandbox
// (LEDGER_BRIDGE_DIR) has its own.
import fs from 'node:fs';
import path from 'node:path';
import { parseVolCsv, volFileServer } from '../shared/fxvol.js';

export const volDirFor = bridgeDir => path.join(path.dirname(bridgeDir), 'FXVolIndex');
const POLL_MS = 3600000;

export class VolWatcher {
  constructor({ dir, store, onChange = () => {}, log = () => {} }) {
    this.dir = dir;
    this.store = store;
    this.onChange = onChange;
    this.log = log;
    this.seen = new Map();   // file -> size:mtime already read
  }

  start() {
    this.started = true;
    this.timer = setInterval(() => this.poll(), POLL_MS);
    this.poll();
  }
  stop() { this.started = false; clearInterval(this.timer); clearTimeout(this.soon); this.watcher?.close(); this.watcher = null; }

  // A change reads the folder a second later (the indicator writes a .tmp file, then moves it over the old one).
  watch() {
    if (this.watcher || !this.started) return;
    try {
      this.watcher = fs.watch(this.dir, () => { clearTimeout(this.soon); this.soon = setTimeout(() => this.poll(), 1000); });
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = null; });   // folder gone: the poll tries again
    } catch { this.watcher = null; }   // no folder yet (no FXVolIndex 1.06): the poll tries again
  }

  poll() {
    try {
      let changed = 0;
      for (const f of this.list()) {
        const server = volFileServer(f);
        if (!server) continue;
        const full = path.join(this.dir, f);
        let st, text;
        try { st = fs.statSync(full); } catch { continue; }
        const sig = `${st.size}:${st.mtimeMs}`;
        if (this.seen.get(f) === sig) continue;
        try { text = fs.readFileSync(full, 'latin1'); } catch { continue; }   // being replaced: next pass
        const rows = parseVolCsv(text, server);
        if (!rows.length) continue;                                          // half-written: next pass
        changed += this.store.upsertVolDays(rows);
        this.seen.set(f, sig);
      }
      this.watch();
      if (changed) { this.log(`${changed} FXVolIndex day(s) new or changed`); this.onChange(); }
    } catch (e) { this.log('FXVolIndex: ' + e.message); }
  }

  list() {
    try { return fs.readdirSync(this.dir).sort(); } catch { return []; }
  }
}
