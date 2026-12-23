// Backups as a single .zip: manifest.json + ledger.db (consistent copy via VACUUM INTO) + screenshots/.
// Restore extracts only those names (nothing else, no paths outside the target folder) and checks the
// database before anything in the live journal is touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import yazl from 'yazl';
import yauzl from 'yauzl';

const tmpName = ext => path.join(os.tmpdir(), `ledger-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`);

// Counts, integrity check and latest trade date from a journal database file (read-only). Throws if invalid or damaged.
export function inspectDb(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const qc = db.prepare('PRAGMA quick_check').all();
    const msg = qc.length === 1 ? Object.values(qc[0])[0] : 'the file is damaged';
    if (msg !== 'ok') throw new Error(`Database check failed: ${msg}`);
    const t = db.prepare('SELECT COUNT(*) c, MAX(open_time) last FROM trades').get();
    return { trades: t.c, last: t.last, accounts: db.prepare('SELECT COUNT(*) c FROM accounts').get().c };
  } finally { db.close(); }
}

export async function createBackupZip(store, zipPath, { appVersion } = {}) {
  const tmpDb = tmpName('.db');
  const part = zipPath + '.part';
  try {
    store.backupTo(tmpDb);
    const shotsDir = path.join(store.dataDir, 'screenshots');
    const shots = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter(f => fs.statSync(path.join(shotsDir, f)).isFile()) : [];
    const counts = inspectDb(tmpDb);
    const manifest = { app: 'Ledger', format: 1, appVersion, created: new Date().toISOString(), ...counts, screenshots: shots.length };
    const zip = new yazl.ZipFile();
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2)), 'manifest.json');
    zip.addFile(tmpDb, 'ledger.db');
    for (const f of shots) zip.addFile(path.join(shotsDir, f), `screenshots/${f}`, { compress: false }); // images are already compressed
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(part);
      out.on('close', resolve); out.on('error', reject); zip.outputStream.on('error', reject);
      zip.outputStream.pipe(out);
      zip.end();
    });
    fs.renameSync(part, zipPath);
    return { path: zipPath, size: fs.statSync(zipPath).size, manifest };
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  } finally {
    fs.rmSync(tmpDb, { force: true });
  }
}

const ALLOWED = name => name === 'manifest.json' || name === 'ledger.db' || (/^screenshots\/[^/\\]+$/.test(name) && !name.endsWith('/.') && !name.endsWith('/..'));

// Extracts a backup into a fresh temporary folder. Returns { dir, dbFile, screenshotsDir, manifest }.
export function extractBackupZip(zipPath) {
  const dir = tmpName('-restore');
  fs.mkdirSync(path.join(dir, 'screenshots'), { recursive: true });
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = e => {
      if (settled) return;
      settled = true;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      reject(e);
    };
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return fail(new Error('That file is not a readable zip.'));
      zip.on('error', fail);
      zip.on('end', () => {
        if (settled) return;
        const dbFile = path.join(dir, 'ledger.db');
        if (!fs.existsSync(dbFile)) return fail(new Error('That zip has no ledger.db, so it is not a Ledger backup.'));
        let manifest = null;
        try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { /* older or hand-made zip */ }
        settled = true;
        resolve({ dir, dbFile, screenshotsDir: path.join(dir, 'screenshots'), manifest });
      });
      zip.on('entry', entry => {
        const name = entry.fileName;
        if (name.endsWith('/') || !ALLOWED(name)) { zip.readEntry(); return; }
        const target = path.join(dir, ...name.split('/'));
        if (!path.resolve(target).startsWith(path.resolve(dir) + path.sep)) { zip.readEntry(); return; }
        zip.openReadStream(entry, (e2, rs) => {
          if (e2) return fail(e2);
          const ws = fs.createWriteStream(target);
          ws.on('close', () => { if (!settled) zip.readEntry(); }); ws.on('error', fail); rs.on('error', fail);
          rs.pipe(ws);
        });
      });
      zip.readEntry();
    });
  });
}

// A file operation that OneDrive or a reader (the Claude connector) may block for a moment: retry for ~5 s.
function retry(fn, tries = 25, waitMs = 200) {
  for (let i = 1; ; i++) {
    try { return fn(); }
    catch (e) {
      if (i >= tries || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

// Replaces the live journal files with a restored database and merges the screenshots. Existing files (including
// WAL/SHM) are moved aside before swapping in the staged copy and restored if the swap fails, so recent writes are
// never lost on a partial failure.
export function swapInJournal(dataDir, dbFile, screenshotsDir) {
  const live = path.join(dataDir, 'ledger.db'), staged = live + '.restore';
  fs.copyFileSync(dbFile, staged);
  const moved = [];
  try {
    for (const f of ['ledger.db', 'ledger.db-wal', 'ledger.db-shm']) {
      const src = path.join(dataDir, f);
      if (!fs.existsSync(src)) continue;
      const bak = src + '.prev-restore';
      retry(() => fs.rmSync(bak, { force: true }));
      retry(() => fs.renameSync(src, bak));
      moved.push([src, bak]);
    }
    retry(() => fs.renameSync(staged, live));
    for (const [, bak] of moved) retry(() => fs.rmSync(bak, { force: true }));
  } catch (e) {
    for (const [src, bak] of moved.reverse()) {
      try { if (fs.existsSync(bak) && !fs.existsSync(src)) retry(() => fs.renameSync(bak, src)); } catch { /* leave backup in place */ }
    }
    try { fs.rmSync(staged, { force: true }); } catch { /* best effort */ }
    throw e;
  }
  if (screenshotsDir && fs.existsSync(screenshotsDir)) fs.cpSync(screenshotsDir, path.join(dataDir, 'screenshots'), { recursive: true });
}

export const backupFileName = (prefix = 'Ledger backup') => `${prefix} ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')}.zip`;
export const fmtSize = b => (b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB');
