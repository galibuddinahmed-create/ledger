import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { countedAlerts, matchAlerts } from '../shared/alerts.js';
import { captureCandidates, parseCaptureName, sesSetups } from '../shared/ses-capture.js';

const RECONCILE_MS = 4000;
const SETTLE_MS = 400;
const ALERT_GRACE_MS = 60000;
const CLEANUP_RETRY_BASE_MS = 15000;
const CLEANUP_RETRY_MAX_MS = 3600000;
const CLEANUP_MAX_BG_RETRIES = 12;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const schema = `
CREATE TABLE IF NOT EXISTS ses_capture_dirs (
  dir TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS ses_capture_seen (
  dir TEXT NOT NULL,
  name TEXT NOT NULL,
  signature TEXT NOT NULL,
  PRIMARY KEY (dir, name)
);
CREATE TABLE IF NOT EXISTS ses_captures (
  id INTEGER PRIMARY KEY,
  dir TEXT NOT NULL,
  name TEXT NOT NULL,
  mtime_ms REAL NOT NULL,
  dev TEXT NOT NULL,
  ino TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  file TEXT NOT NULL,
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  candidates TEXT,
  alert_id TEXT,
  attachment_id INTEGER,
  cleanup TEXT
);
CREATE INDEX IF NOT EXISTS idx_ses_capture_attachment ON ses_captures(sha256, alert_id);
CREATE TABLE IF NOT EXISTS ses_capture_decisions (
  alert_id TEXT PRIMARY KEY,
  decided_at REAL NOT NULL
);
`;

function regularFile(file) {
  const stats = fs.lstatSync(file, { bigint: true });
  return stats.isFile() ? stats : null;
}

const signature = s => [s.dev, s.ino, s.size, s.mtimeNs].join(':');
const galleryName = sha256 => `ses-${sha256}.png`;
const savedName = row => /^[a-f0-9]{64}$/.test(row.sha256) && row.file === galleryName(row.sha256);

function stableRead(file, before) {
  if (before.size < PNG_SIGNATURE.length || before.size > MAX_IMAGE_BYTES) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const first = fs.fstatSync(fd, { bigint: true });
    if (!first.isFile() || signature(first) !== signature(before)) return null;
    const bytes = Buffer.alloc(Number(first.size));
    let count = 0;
    while (count < bytes.length) {
      const n = fs.readSync(fd, bytes, count, bytes.length - count, count);
      if (!n) return null;
      count += n;
    }
    const after = regularFile(file);
    if (!after || signature(after) !== signature(first) || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    return bytes;
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

function verified(file, sha256) {
  try {
    const info = regularFile(file);
    const bytes = info && stableRead(file, info);
    return !!bytes && hash(bytes) === sha256;
  } catch { return false; }
}

function writeGallery(file, bytes, sha256) {
  if (verified(file, sha256)) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function startCaptures({
  store, dir, isImage, onChange = () => {}, removeOriginal = async () => 'retry',
  settleMs = SETTLE_MS, alertGraceMs = ALERT_GRACE_MS,
}) {
  dir = path.resolve(dir);
  store.db.exec(schema);
  const gallery = path.join(store.dataDir, 'screenshots');
  const observed = new Map();
  const seen = new Map();
  const retryState = new Map();
  const activeAlerts = () => countedAlerts(store.listAlerts(), store.getSettings());
  for (const row of store.all('SELECT name, signature FROM ses_capture_seen WHERE dir=?', [dir])) {
    seen.set(row.name, row.signature);
  }
  let stopped = false;
  let watcher;
  let soon;
  let cleanupRun;
  let initialized = !!store.get('SELECT dir FROM ses_capture_dirs WHERE dir=?', [dir]);

  function sourceFiles() {
    return fs.readdirSync(dir).flatMap(name => {
      const key = parseCaptureName(name);
      if (!key) return [];
      const full = path.join(dir, name);
      try {
        const stats = regularFile(full);
        if (!stats) return [];
        return [{ ...key, name, full, stats, sig: signature(stats), time: Number(stats.mtimeNs) / 1e6 }];
      } catch { return []; }
    }).sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));
  }

  function saveSeen(file) {
    store.run('INSERT OR REPLACE INTO ses_capture_seen(dir,name,signature) VALUES(?,?,?)', [dir, file.name, file.sig]);
  }

  function hasAttachment(row) {
    return !!store.get('SELECT id FROM alert_screenshots WHERE id=? AND alert_id=? AND file=?',
      [row.attachment_id, row.alert_id, row.file]);
  }

  function markCleanup(setup) {
    const decisions = setup.ids.map(id => store.get('SELECT decided_at FROM ses_capture_decisions WHERE alert_id=?', [id]));
    const decidedAt = Math.max(0, ...decisions.map(row => row?.decided_at || 0));
    if (!decidedAt) return;
    for (const id of setup.ids) {
      store.run("UPDATE ses_captures SET cleanup='retry' WHERE alert_id=? AND cleanup IS NULL AND mtime_ms<=?", [id, decidedAt]);
    }
  }

  function attach(row, setup) {
    const existing = store.all('SELECT * FROM ses_captures WHERE sha256=? AND alert_id IS NOT NULL', [row.sha256])
      .find(candidate => setup.ids.includes(candidate.alert_id) && hasAttachment(candidate));
    let alertId = setup.key;
    let attachmentId;
    if (existing) {
      alertId = existing.alert_id;
      attachmentId = existing.attachment_id;
      store.run('UPDATE alert_screenshots SET created_at=MIN(created_at,?) WHERE id=?', [row.mtime_ms, attachmentId]);
    } else {
      const inserted = store.run('INSERT INTO alert_screenshots(alert_id,file,created_at) VALUES(?,?,?)',
        [alertId, row.file, row.mtime_ms]);
      attachmentId = Number(inserted.lastInsertRowid);
    }
    store.run('UPDATE ses_captures SET alert_id=?, attachment_id=?, candidates=NULL WHERE id=?', [alertId, attachmentId, row.id]);
    markCleanup(setup);
  }

  function watch() {
    if (watcher || stopped) return;
    try {
      watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
        if (name && !parseCaptureName(name)) return;
        scheduleScan(0);
      });
      watcher.on('error', () => {
        watcher?.close();
        watcher = null;
      });
    } catch { /* reconciliation retries if the directory becomes available */ }
  }

  function scheduleScan(delay) {
    clearTimeout(soon);
    soon = setTimeout(scan, delay);
    soon.unref?.();
  }

  function scan() {
    if (stopped) return;
    watch();
    let files;
    try { files = sourceFiles(); } catch { return; }
    if (!initialized) {
      store.tx(() => {
        for (const file of files) saveSeen(file);
        store.run('INSERT OR IGNORE INTO ses_capture_dirs(dir) VALUES(?)', [dir]);
      });
      for (const file of files) seen.set(file.name, file.sig);
      initialized = true;
      return;
    }
    const names = new Set(files.map(file => file.name));
    for (const name of observed.keys()) {
      if (!names.has(name)) observed.delete(name);
    }
    const now = Date.now();
    let setups;
    let changed = false;
    let settleIn = Infinity;
    for (const file of files) {
      if (seen.get(file.name) === file.sig) continue;
      let observation = observed.get(file.name);
      if (observation?.signature !== file.sig) {
        observation = { signature: file.sig, since: now };
        observed.set(file.name, observation);
      }
      const remaining = observation.since + settleMs - now;
      if (remaining > 0) {
        settleIn = Math.min(settleIn, remaining);
        continue;
      }
      setups ??= sesSetups(activeAlerts());
      const matches = captureCandidates(setups, file);
      if (!matches.length) {
        if (now - observation.since >= alertGraceMs) {
          saveSeen(file);
          seen.set(file.name, file.sig);
          observed.delete(file.name);
        }
        continue;
      }
      const bytes = stableRead(file.full, file.stats);
      if (!bytes || !isImage(bytes)) continue;
      const sha256 = hash(bytes);
      const saved = galleryName(sha256);
      const candidates = matches.length > 1 ? JSON.stringify(matches.map(setup => ({
        id: setup.key,
        label: `${setup.pair} ${setup.side} · ${setup.tfs.join(', ')} · ${new Date(setup.start).toLocaleString()}`,
      }))) : null;
      try { writeGallery(path.join(gallery, saved), bytes, sha256); }
      catch { continue; }
      store.tx(() => {
        const inserted = store.run(`INSERT INTO ses_captures(dir,name,mtime_ms,dev,ino,sha256,file,symbol,tf,candidates)
          VALUES(?,?,?,?,?,?,?,?,?,?)`, [dir, file.name, file.time, String(file.stats.dev), String(file.stats.ino),
          sha256, saved, file.symbol, file.tf, candidates]);
        if (matches.length === 1) attach({ id: Number(inserted.lastInsertRowid), sha256, file: saved, mtime_ms: file.time }, matches[0]);
        saveSeen(file);
      });
      seen.set(file.name, file.sig);
      observed.delete(file.name);
      changed = true;
    }
    if (Number.isFinite(settleIn)) scheduleScan(settleIn);
    if (changed) {
      onChange();
      void retryCleanup();
    }
  }

  function pending() {
    if (stopped) return [];
    return store.all('SELECT id,file,mtime_ms,symbol,tf,candidates FROM ses_captures WHERE candidates IS NOT NULL ORDER BY mtime_ms,id')
      .map(row => ({ id: row.id, file: row.file, time: row.mtime_ms, symbol: row.symbol, tf: row.tf, candidates: JSON.parse(row.candidates) }));
  }

  function resolve(id, alertId) {
    if (stopped) return false;
    const row = store.get('SELECT * FROM ses_captures WHERE id=? AND candidates IS NOT NULL', [id]);
    if (!row) return false;
    if (alertId == null) {
      store.run('DELETE FROM ses_captures WHERE id=?', [id]);
      if (savedName(row) && !store.get('SELECT id FROM ses_captures WHERE file=?', [row.file]) &&
          !store.get('SELECT id FROM alert_screenshots WHERE file=?', [row.file]) &&
          !store.get('SELECT id FROM screenshots WHERE file=?', [row.file])) {
        try { fs.rmSync(path.join(gallery, row.file), { force: true }); } catch { /* keep the saved copy if busy */ }
      }
    } else {
      if (!JSON.parse(row.candidates).some(candidate => candidate.id === alertId)) return false;
      const setup = sesSetups(activeAlerts()).find(candidate => candidate.ids.includes(alertId));
      if (!setup || !savedName(row) || !verified(path.join(gallery, row.file), row.sha256)) return false;
      store.tx(() => attach(row, setup));
    }
    onChange();
    void retryCleanup();
    return true;
  }

  function decision({ alertIds = [], tradeIds = [] } = {}) {
    if (stopped || (!alertIds.length && !tradeIds.length)) return;
    const time = Date.now();
    const settings = store.getSettings();
    const alerts = countedAlerts(store.listAlerts(), settings);
    const linked = new Set(alertIds);
    if (tradeIds.length) {
      const trades = new Set(tradeIds);
      const matched = matchAlerts(alerts, store.listTrades(),
        { before: settings.alertsBeforeMin, after: settings.alertsAfterMin });
      for (const alert of matched) {
        if (alert.ideas.some(idea => idea.fills.some(fill => trades.has(fill.id)))) linked.add(alert.alert_id);
      }
    }
    store.tx(() => {
      for (const setup of sesSetups(alerts)) {
        if (!setup.ids.some(id => linked.has(id))) continue;
        for (const id of setup.ids) {
          store.run('INSERT OR REPLACE INTO ses_capture_decisions(alert_id,decided_at) VALUES(?,?)', [id, time]);
        }
        markCleanup(setup);
      }
    });
    return retryCleanup();
  }

  function retryCleanup({ respectBackoff = false } = {}) {
    if (stopped) return Promise.resolve();
    if (cleanupRun) return cleanupRun;
    cleanupRun = Promise.resolve().then(async () => {
      if (stopped) return;
      const rows = store.all("SELECT * FROM ses_captures WHERE dir=? AND cleanup='retry' ORDER BY id", [dir]);
      for (const row of rows) {
        if (stopped) break;
        if (!savedName(row) || !hasAttachment(row)) {
          store.run("UPDATE ses_captures SET cleanup='detached' WHERE id=?", [row.id]);
          retryState.delete(row.id);
          continue;
        }
        if (respectBackoff) {
          const st = retryState.get(row.id);
          if (st && (st.tries >= CLEANUP_MAX_BG_RETRIES || Date.now() < st.nextAt)) continue;
        }
        if (!verified(path.join(gallery, row.file), row.sha256)) continue;
        let result = 'retry';
        try {
          result = await removeOriginal({ dir: row.dir, name: row.name, mtimeMs: row.mtime_ms,
            sha256: row.sha256, dev: row.dev, ino: row.ino });
        } catch { result = 'retry'; }
        if (!stopped && (result === 'deleted' || result === 'changed')) {
          store.run('UPDATE ses_captures SET cleanup=? WHERE id=?', [result, row.id]);
          retryState.delete(row.id);
        } else if (!stopped) {
          const tries = (retryState.get(row.id)?.tries || 0) + 1;
          const wait = Math.min(CLEANUP_RETRY_MAX_MS, CLEANUP_RETRY_BASE_MS * 2 ** Math.min(tries - 1, 8));
          retryState.set(row.id, { tries, nextAt: Date.now() + wait });
        }
      }
    }).finally(() => { cleanupRun = null; });
    return cleanupRun;
  }

  function stop() {
    stopped = true;
    watcher?.close();
    clearTimeout(soon);
    clearInterval(timer);
  }

  scan();
  void retryCleanup();
  const timer = setInterval(() => {
    scan();
    void retryCleanup({ respectBackoff: true });
  }, RECONCILE_MS);
  timer.unref?.();
  return { stop, scan, pending, resolve, decision, retryCleanup };
}
