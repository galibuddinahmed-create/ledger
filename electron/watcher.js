// Watches MT5's shared Common Files folder for event files written by the EA.
//   <Common>\Files\TradeJournal\inbox\*.json      one file per event, imported then archived
//   <Common>\Files\TradeJournal\heartbeat\*.json  one per terminal, overwritten every 30 s
//   <Common>\Files\TradeJournal\config.json       settings the EA reads (written by the app)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const MAX_ATTEMPTS = 5;   // an event that fails this many passes in a row (about 5 s) goes to failed/

export function defaultBridgeDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'MetaQuotes', 'Terminal', 'Common', 'Files', 'TradeJournal');
}

export class BridgeWatcher {
  constructor({ dir = defaultBridgeDir(), onEvent, onError, log = () => {} }) {
    this.dir = dir;
    this.inbox = path.join(dir, 'inbox');
    this.hbDir = path.join(dir, 'heartbeat');
    this.archive = path.join(dir, 'archive');
    this.failed = path.join(dir, 'failed');
    this.onEvent = onEvent;
    this.onError = onError || (() => {});
    this.log = log;
    this.busy = false;
    this.again = false;
    this.hbSeen = new Map();
    this.attempts = new Map();   // event file -> failed tries so far
  }

  start() {
    for (const d of [this.dir, this.inbox, this.hbDir, this.archive, this.failed]) fs.mkdirSync(d, { recursive: true });
    try {
      this.fsw = fs.watch(this.inbox, { persistent: false }, () => this.kick());
      this.fsw.on('error', () => { try { this.fsw?.close(); } catch { /* already closed */ } this.fsw = null; });
    } catch (e) { this.log('fs.watch unavailable, polling only: ' + e.message); }
    // fs.watch can miss events on network/redirected folders; a light poll is the safety net.
    this.timer = setInterval(() => { this.kick(); this.readHeartbeats(); }, 1000);
    this.kick();
    this.readHeartbeats();
  }

  stop() { this.fsw?.close(); clearInterval(this.timer); }

  writeConfig(cfg) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = path.join(this.dir, 'config.json.tmp');
      fs.writeFileSync(tmp, JSON.stringify(cfg));
      fs.renameSync(tmp, path.join(this.dir, 'config.json'));
    } catch (e) { this.log('could not write EA config: ' + e.message); }
  }

  kick() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      do { this.again = false; this.drain(); } while (this.again);
    } finally { this.busy = false; }
  }

  drain() {
    let files;
    try { files = fs.readdirSync(this.inbox).filter(f => f.toLowerCase().endsWith('.json')).sort(); }
    catch { return; }
    for (const f of files) {
      const full = path.join(this.inbox, f);
      let text;
      try { text = readText(full); }
      catch { continue; } // still being written / locked: next pass
      let ev;
      try { ev = JSON.parse(text); }
      catch (e) {
        // A half-written file parses badly; give it a few seconds before calling it broken.
        const age = Date.now() - safeMtime(full);
        if (age > 10000) { this.moveTo(full, this.failed, f); this.onError(f, new Error('invalid JSON: ' + e.message)); }
        continue;
      }
      try {
        this.onEvent(ev, f);
        this.moveTo(full, this.archiveFor(ev), f);
        this.attempts.delete(f);
      } catch (e) {
        // a passing problem (journal busy or being reopened) gets retried on the next passes before giving up
        const n = (this.attempts.get(f) || 0) + 1;
        if (n < MAX_ATTEMPTS) { this.attempts.set(f, n); this.log(`event ${f} failed (try ${n}), retrying: ${e.message}`); continue; }
        this.attempts.delete(f);
        this.moveTo(full, this.failed, f);
        this.onError(f, e, ev);
      }
    }
  }

  archiveFor(ev) {
    const d = new Date(ev?.sent || Date.now());
    const sub = path.join(this.archive, `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    fs.mkdirSync(sub, { recursive: true });
    return sub;
  }

  moveTo(full, dir, name) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.renameSync(full, path.join(dir, name)); }
    catch (e) {
      if (dir !== this.failed) { try { fs.unlinkSync(full); } catch { /* gone already */ } }
      else this.log(`could not move failed event ${name}: ${e.message}`);
    }
  }

  readHeartbeats() {
    let files;
    try { files = fs.readdirSync(this.hbDir).filter(f => f.endsWith('.json')); } catch { return; }
    for (const f of files) {
      const full = path.join(this.hbDir, f);
      const m = safeMtime(full);
      if (this.hbSeen.get(f) === m) continue;
      try {
        const ev = JSON.parse(readText(full));
        this.hbSeen.set(f, m);
        this.onEvent({ ...ev, type: 'heartbeat' }, f);
      } catch { /* partially written; next pass */ }
    }
  }
}

// MQL5 FileWriteString in text mode writes UTF-16LE with a BOM unless FILE_ANSI is used; accept both.
export function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  return buf.toString('utf8');
}
function safeMtime(f) { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }
