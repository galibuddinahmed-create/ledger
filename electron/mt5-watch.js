// Which MT5 terminals are open on this computer, and whether a Ledger bridge is reporting from each one.
// A terminal that is open with no bridge loses its trades, so Ledger warns about it.
import { execFile } from 'node:child_process';
import path from 'node:path';

export const GRACE_MS = 3 * 60000;   // a terminal that just started gets time to log in and start the bridge
export const STALE_MS = 2 * 60000;   // the bridge writes a heartbeat every 30 s

const PS = `Get-CimInstance Win32_Process -Filter "Name='terminal64.exe'" | ForEach-Object { "$($_.ExecutablePath)|$($_.CreationDate.ToUniversalTime().ToString('o'))" }`;

// Running MT5 terminals as { dir: install folder, started: ms }. null when they could not be listed (unknown, not none).
export function runningTerminals() {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { windowsHide: true, timeout: 20000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(parseRunning(out));
    });
  });
}

export function parseRunning(out) {
  return String(out || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const [exe, started] = l.split('|');
    return { dir: exe ? path.win32.dirname(exe) : '', started: Date.parse(started) || null };
  }).filter(x => x.dir && x.dir !== '.');
}

const norm = p => String(p || '').replace(/[\\/]+$/, '').toLowerCase();

// One row per open terminal. terminals: findTerminals() (data folder id + install folder in `origin`);
// heartbeats: terminals table rows (id = "<data folder id>_<login>", path = install folder, last_seen).
export function terminalStatus({ running, terminals, heartbeats, now = Date.now() }) {
  return running.map(r => {
    const t = terminals.find(x => norm(x.origin) === norm(r.dir));
    const rows = heartbeats.filter(h => (t && String(h.id).toUpperCase().startsWith(t.id.toUpperCase())) || norm(h.path) === norm(r.dir));
    const lastSeen = Math.max(0, ...rows.map(h => h.last_seen || 0)) || null;
    const reporting = lastSeen != null && now - lastSeen < STALE_MS;
    const settling = r.started != null && now - r.started < GRACE_MS;
    return { id: t?.id || null, name: t?.name || path.win32.basename(r.dir), dir: r.dir, installed: !!t?.installed,
      started: r.started, lastSeen, reporting, silent: !reporting && !settling };
  });
}
