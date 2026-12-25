// Automatic copies of the journal database, in <data folder>/backups:
//   "Auto 2026-11-10.db"                              one a day, made soon after Ledger starts and checked hourly
//   "Before upgrade to 1.16.0 2026-11-10 09-12.db"    before a new version of Ledger first touches the journal (db.js)
// Each is a consistent copy (VACUUM INTO) that is checked before it counts; a copy that fails its check is thrown
// away and nothing older is removed. The database only: screenshots are plain files that never change once saved,
// and "Back up now" in Settings puts both in one .zip.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const KEEP_DAILY = 14, KEEP_MONTHLY = 12, KEEP_UPGRADES = 5;
const AUTO = /^Auto (\d{4}-\d{2}-\d{2})\.db$/, UPGRADE = /^Before upgrade to .+\.db$/;
const pad = n => String(n).padStart(2, '0');
export const localDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const backupsDir = dataDir => path.join(dataDir, 'backups');

// Is this file a readable, undamaged Ledger journal? { ok, trades } or { ok: false, error }.
export function checkJournalFile(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('PRAGMA quick_check').all();
    if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') return { ok: false, error: 'the file is damaged' };
    return { ok: true, trades: db.prepare('SELECT COUNT(*) c FROM trades').get().c };
  } catch (e) { return { ok: false, error: e.message }; }
  finally { try { db?.close(); } catch { /* never opened */ } }
}

// Which daily copies to remove: all but the newest `daily` days and the first copy of each of the newest `monthly` months.
export function daysToPrune(days, { daily = KEEP_DAILY, monthly = KEEP_MONTHLY } = {}) {
  const sorted = [...new Set(days)].sort().reverse();   // newest first
  const keep = new Set(sorted.slice(0, daily));
  const firstOfMonth = new Map();
  for (const d of sorted) firstOfMonth.set(d.slice(0, 7), d);   // ends on each month's earliest day
  for (const m of [...firstOfMonth.keys()].sort().reverse().slice(0, monthly)) keep.add(firstOfMonth.get(m));
  return sorted.filter(d => !keep.has(d));
}

function filesIn(dataDir, pattern) {
  const dir = backupsDir(dataDir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(f => pattern.test(f)).map(name => {
    const file = path.join(dir, name), st = fs.statSync(file);
    return { file, name, day: AUTO.exec(name)?.[1] ?? null, size: st.size, time: st.mtimeMs };
  });
}

// The daily copies, newest first.
export const listAutoBackups = dataDir => filesIn(dataDir, AUTO).sort((a, b) => (a.day < b.day ? 1 : -1));
// Every automatic copy (daily and before-upgrade), newest first: what a damaged journal is restored from.
export const listAllCopies = dataDir => [...filesIn(dataDir, AUTO), ...filesIn(dataDir, UPGRADE)].sort((a, b) => b.time - a.time);

function prune(dataDir) {
  const gone = [];
  const drop = f => { try { fs.rmSync(f.file, { force: true }); gone.push(f.name); } catch { /* in use: next time */ } };
  const daily = listAutoBackups(dataDir), old = new Set(daysToPrune(daily.map(f => f.day)));
  daily.filter(f => old.has(f.day)).forEach(drop);
  filesIn(dataDir, UPGRADE).sort((a, b) => b.time - a.time).slice(KEEP_UPGRADES).forEach(drop);
  filesIn(dataDir, /\.db\.part$/).forEach(drop);   // a copy that was interrupted
  return gone;
}

// Makes today's copy unless there is one. { made, file, pruned } | { made: false, skipped } | { made: false, error }.
export function runAutoBackup(store, { now = Date.now() } = {}) {
  const dir = backupsDir(store.dataDir), file = path.join(dir, `Auto ${localDay(now)}.db`);
  if (fs.existsSync(file)) return { made: false, skipped: 'today', file };
  const rows = store.get('SELECT (SELECT COUNT(*) FROM trades) + (SELECT COUNT(*) FROM alerts) + (SELECT COUNT(*) FROM diary) AS c').c;
  if (!rows) return { made: false, skipped: 'empty' };
  fs.mkdirSync(dir, { recursive: true });
  const part = file + '.part';
  store.backupTo(part);
  const chk = checkJournalFile(part);
  if (!chk.ok) { fs.rmSync(part, { force: true }); return { made: false, error: `the copy did not pass its check: ${chk.error}` }; }
  fs.renameSync(part, file);
  return { made: true, file, pruned: prune(store.dataDir) };
}

// For Settings: where the copies are, how many, and the newest.
export function autoBackupStatus(dataDir) {
  const list = listAutoBackups(dataDir), last = list[0];
  return { dir: backupsDir(dataDir), count: list.length, last: last ? { name: last.name, time: last.time, size: last.size } : null };
}

// A file operation that OneDrive or a reader may block for a moment: retry briefly before failing.
function retry(fn, tries = 25, waitMs = 200) {
  for (let i = 1; ; i++) {
    try { return fn(); }
    catch (e) {
      if (i >= tries || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

// The journal can't be opened: move it aside (never deleted) and put the newest copy that passes its check in its
// place. Returns { restored: name, time, trades, aside } or { error }.
export function restoreNewestCopy(dataDir, { now = Date.now() } = {}) {
  let good = null;
  for (const f of listAllCopies(dataDir)) {
    const chk = checkJournalFile(f.file);
    if (chk.ok) { good = { ...f, chk }; break; }
  }
  if (!good) return { error: 'No automatic copy that can be read was found in the backups folder.' };
  const live = path.join(dataDir, 'ledger.db');
  const staged = live + '.autorestore';
  const aside = path.join(backupsDir(dataDir), `Damaged ${new Date(now).toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')}`);
  const moved = [];
  try {
    fs.copyFileSync(good.file, staged);
    fs.mkdirSync(aside, { recursive: true });
    for (const f of ['ledger.db', 'ledger.db-wal', 'ledger.db-shm']) {
      const from = path.join(dataDir, f);
      if (fs.existsSync(from)) {
        const to = path.join(aside, f);
        retry(() => fs.renameSync(from, to));
        moved.push([from, to]);
      }
    }
    retry(() => fs.renameSync(staged, live));
  } catch (e) {
    for (const [from, to] of moved.reverse()) {
      try { if (fs.existsSync(to) && !fs.existsSync(from)) retry(() => fs.renameSync(to, from)); } catch { /* leave copy aside */ }
    }
    try { fs.rmSync(staged, { force: true }); } catch { /* best effort */ }
    return { error: e.message };
  }
  return { restored: good.name, time: good.time, trades: good.chk.trades, aside };
}
