// Incremental Google Drive backup for Ledger:
//   Ledger Backups/
//     ledger.db                     latest verified SQLite snapshot (updated in place)
//     screenshots/<file>            append-only incremental sync (only new/changed files uploaded)
//     history/Auto YYYY-MM-DD.db    daily snapshots, pruned to 14 daily + 12 monthly (pruned -> Drive Trash)
// Downloading the root folder from Drive produces a folder directly restorable via Ledger's folder restore.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localDay, daysToPrune, checkJournalFile, KEEP_DAILY, KEEP_MONTHLY, backupsDir } from './auto-backup.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MULTIPART_MAX_BYTES = 4 * 1024 * 1024;
const AUTO_RE = /^Auto (\d{4}-\d{2}-\d{2})\.db$/;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.db': 'application/x-sqlite3',
};

const mimeOf = name => MIME_BY_EXT[path.extname(name).toLowerCase()] || 'application/octet-stream';
const escQ = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const sha256Of = buf => crypto.createHash('sha256').update(buf).digest('hex');

export const driveStateFile = dataDir => path.join(backupsDir(dataDir), 'drive-sync-state.json');
export const driveFolderUrl = folderId => (folderId ? `https://drive.google.com/drive/folders/${folderId}` : null);

export function readDriveState(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(driveStateFile(dataDir), 'utf8'));
    if (s && typeof s === 'object') {
      return {
        version: 1,
        folderName: s.folderName || 'Ledger Backups',
        rootId: s.rootId || null,
        screenshotsFolderId: s.screenshotsFolderId || null,
        historyFolderId: s.historyFolderId || null,
        latestDbId: s.latestDbId || null,
        lastDbSha256: s.lastDbSha256 || null,
        lastDbSize: s.lastDbSize || 0,
        lastRunDay: s.lastRunDay || null,
        lastSuccessAt: s.lastSuccessAt || null,
        lastSummary: s.lastSummary || null,
        screenshots: s.screenshots && typeof s.screenshots === 'object' ? s.screenshots : {},
        history: s.history && typeof s.history === 'object' ? s.history : {},
      };
    }
  } catch { /* fresh state */ }
  return {
    version: 1, folderName: 'Ledger Backups', rootId: null, screenshotsFolderId: null, historyFolderId: null,
    latestDbId: null, lastDbSha256: null, lastDbSize: 0, lastRunDay: null, lastSuccessAt: null, lastSummary: null,
    screenshots: {}, history: {},
  };
}

export function writeDriveState(dataDir, state) {
  const file = driveStateFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

// Parse "HH:MM" (default "23:00"). Returns { hour, minute }.
export function parseBackupTime(time = '23:00') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || '').trim());
  const hour = m ? Math.max(0, Math.min(23, Number(m[1]))) : 23;
  const minute = m ? Math.max(0, Math.min(59, Number(m[2]))) : 0;
  return { hour, minute };
}

// Should an automatic Google Drive backup run now?
// Fires once per scheduled slot (e.g. 23:00 local). If the PC was asleep at yesterday's slot,
// catches up immediately when it wakes, and still runs again at tonight's slot for today's trades.
export function isDriveBackupDue({ enabled, time = '23:00', lastSuccessAt = null, now = Date.now() }) {
  if (!enabled) return false;
  if (!Number.isFinite(lastSuccessAt)) return true;
  const { hour, minute } = parseBackupTime(time);
  const d = new Date(now);
  const slotToday = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, 0, 0).getTime();
  const prev = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, hour, minute, 0, 0).getTime();
  const latestSlot = now >= slotToday ? slotToday : prev;
  return lastSuccessAt < latestSlot;
}

class DriveApi {
  constructor({ auth, fetchImpl = fetch }) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async request(url, opts = {}, retried = false) {
    const token = await this.auth.getAccessToken({ forceRefresh: retried });
    const headers = { ...(opts.headers || {}), authorization: `Bearer ${token}` };
    const res = await this.fetchImpl(url, { ...opts, headers });
    if (res.status === 401 && !retried) return this.request(url, opts, true);
    return res;
  }

  async json(url, opts = {}) {
    const res = await this.request(url, opts);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = body?.error?.message || res.statusText || `HTTP ${res.status}`;
      const err = new Error(`Google Drive API error (${res.status}): ${msg}`);
      err.status = res.status;
      throw err;
    }
    return body;
  }

  async isLiveFolder(id) {
    if (!id) return false;
    try {
      const f = await this.json(`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id,mimeType,trashed`);
      return f.mimeType === FOLDER_MIME && !f.trashed;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  }

  async findFolder(name, parentId = null) {
    const parentClause = parentId ? `'${escQ(parentId)}' in parents` : "'root' in parents";
    const q = `mimeType='${FOLDER_MIME}' and name='${escQ(name)}' and ${parentClause} and trashed=false`;
    const found = await this.json(`${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=10`);
    return found.files?.[0]?.id || null;
  }

  async ensureFolder(name, parentId = null) {
    const existing = await this.findFolder(name, parentId);
    if (existing) return existing;
    const created = await this.json(`${DRIVE_API}/files?fields=id,name`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) }),
    });
    return created.id;
  }

  async getFileMeta(id) {
    return this.json(`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id,name,size,mimeType,modifiedTime,trashed`);
  }

  async downloadBytes(id) {
    const res = await this.request(`${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const msg = body?.error?.message || res.statusText || `HTTP ${res.status}`;
      const err = new Error(`Google Drive download failed (${res.status}): ${msg}`);
      err.status = res.status;
      throw err;
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async listChildren(parentId) {
    const out = [];
    let pageToken = null;
    const q = `'${escQ(parentId)}' in parents and trashed=false`;
    do {
      const p = new URLSearchParams({
        q,
        fields: 'nextPageToken,files(id,name,size,mimeType,modifiedTime)',
        pageSize: '1000',
        ...(pageToken ? { pageToken } : {}),
      });
      const res = await this.json(`${DRIVE_API}/files?${p.toString()}`);
      if (Array.isArray(res.files)) out.push(...res.files);
      pageToken = res.nextPageToken || null;
    } while (pageToken);
    return out;
  }

  async uploadBytes({ fileId = null, name, parentId, mimeType, bytes }) {
    if (bytes.length > MULTIPART_MAX_BYTES) {
      return this._resumableUpload({ fileId, name, parentId, mimeType, bytes });
    }
    if (fileId) {
      return this.json(`${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,size`, {
        method: 'PATCH',
        headers: { 'content-type': mimeType },
        body: bytes,
      });
    }
    const boundary = `ledger_${crypto.randomBytes(12).toString('hex')}`;
    const meta = JSON.stringify({ name, ...(parentId ? { parents: [parentId] } : {}) });
    const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--`);
    const body = Buffer.concat([head, bytes, tail]);
    return this.json(`${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name,size`, {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  async _resumableUpload({ fileId, name, parentId, mimeType, bytes }) {
    const url = fileId
      ? `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=resumable&fields=id,name,size`
      : `${DRIVE_UPLOAD}/files?uploadType=resumable&fields=id,name,size`;
    const meta = fileId ? {} : { name, ...(parentId ? { parents: [parentId] } : {}) };
    const init = await this.request(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: {
        'content-type': 'application/json; charset=UTF-8',
        'x-upload-content-type': mimeType,
        'x-upload-content-length': String(bytes.length),
      },
      body: JSON.stringify(meta),
    });
    if (!init.ok) {
      const errBody = await init.json().catch(() => ({}));
      throw new Error(`Google Drive upload init failed (${init.status}): ${errBody?.error?.message || init.statusText}`);
    }
    const location = init.headers.get('location');
    if (!location) throw new Error('Google Drive did not return an upload URL.');
    const put = await this.fetchImpl(location, {
      method: 'PUT',
      headers: { 'content-type': mimeType, 'content-length': String(bytes.length) },
      body: bytes,
    });
    const body = await put.json().catch(() => ({}));
    if (!put.ok) {
      throw new Error(`Google Drive upload failed (${put.status}): ${body?.error?.message || put.statusText}`);
    }
    return body;
  }

  async trashFile(fileId) {
    await this.json(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,trashed`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }
}

export async function runDriveBackup({
  store,
  auth,
  folderName = 'Ledger Backups',
  now = Date.now(),
  force = false,
  daily = KEEP_DAILY,
  monthly = KEEP_MONTHLY,
  fetchImpl = fetch,
  onProgress = () => {},
}) {
  const dataDir = store.dataDir;
  const rows = store.get('SELECT (SELECT COUNT(*) FROM trades) + (SELECT COUNT(*) FROM alerts) + (SELECT COUNT(*) FROM diary) AS c').c;
  if (!rows) return { skipped: 'empty', dbUploaded: false, screenshotsUploaded: 0, screenshotsTotal: 0, pruned: 0 };

  const api = new DriveApi({ auth, fetchImpl });
  const state = readDriveState(dataDir);
  const today = localDay(now);

  onProgress({ phase: 'folders', text: 'Checking Google Drive folder…' });

  const folderChanged = state.folderName !== folderName;
  const rootOk = !folderChanged && await api.isLiveFolder(state.rootId);
  if (!rootOk) {
    state.folderName = folderName;
    state.rootId = await api.ensureFolder(folderName, null);
    state.screenshotsFolderId = null;
    state.historyFolderId = null;
    state.latestDbId = null;
    state.screenshots = {};
    state.history = {};
  }

  const shotsFolderOk = state.screenshotsFolderId && await api.isLiveFolder(state.screenshotsFolderId);
  if (!shotsFolderOk) {
    state.screenshotsFolderId = await api.ensureFolder('screenshots', state.rootId);
    const existing = await api.listChildren(state.screenshotsFolderId);
    state.screenshots = {};
    for (const f of existing) state.screenshots[f.name] = { id: f.id, size: Number(f.size) || 0, mtimeMs: null };
  }

  const histFolderOk = state.historyFolderId && await api.isLiveFolder(state.historyFolderId);
  if (!histFolderOk) {
    state.historyFolderId = await api.ensureFolder('history', state.rootId);
    const existing = await api.listChildren(state.historyFolderId);
    state.history = {};
    for (const f of existing) {
      const m = AUTO_RE.exec(f.name);
      if (m) state.history[m[1]] = { id: f.id, name: f.name };
    }
  }

  if (!state.latestDbId) {
    const rootChildren = await api.listChildren(state.rootId);
    const existingLatest = rootChildren.find(f => f.name === 'ledger.db');
    if (existingLatest) state.latestDbId = existingLatest.id;
  }

  writeDriveState(dataDir, state);

  // 1. Consistent, verified SQLite snapshot
  onProgress({ phase: 'snapshot', text: 'Creating verified database snapshot…' });
  const tmpDb = path.join(os.tmpdir(), `ledger-drive-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
  let dbUploaded = false;
  let dbSize = 0;
  try {
    store.backupTo(tmpDb);
    const chk = checkJournalFile(tmpDb);
    if (!chk.ok) throw new Error(`Backup snapshot failed integrity check: ${chk.error}`);
    const dbBytes = fs.readFileSync(tmpDb);
    dbSize = dbBytes.length;
    const dbHash = sha256Of(dbBytes);
    const needDbUpload = force || dbHash !== state.lastDbSha256 || !state.history[today] || !state.latestDbId;

    if (needDbUpload) {
      onProgress({ phase: 'db', text: 'Uploading ledger.db…' });
      let latest;
      try {
        latest = await api.uploadBytes({
          fileId: state.latestDbId,
          name: 'ledger.db',
          parentId: state.rootId,
          mimeType: 'application/x-sqlite3',
          bytes: dbBytes,
        });
      } catch (e) {
        if (e.status === 404 && state.latestDbId) {
          latest = await api.uploadBytes({ name: 'ledger.db', parentId: state.rootId, mimeType: 'application/x-sqlite3', bytes: dbBytes });
        } else throw e;
      }
      state.latestDbId = latest.id;

      const histName = `Auto ${today}.db`;
      onProgress({ phase: 'db', text: `Uploading ${histName}…` });
      let hist;
      try {
        hist = await api.uploadBytes({
          fileId: state.history[today]?.id || null,
          name: histName,
          parentId: state.historyFolderId,
          mimeType: 'application/x-sqlite3',
          bytes: dbBytes,
        });
      } catch (e) {
        if (e.status === 404 && state.history[today]?.id) {
          hist = await api.uploadBytes({ name: histName, parentId: state.historyFolderId, mimeType: 'application/x-sqlite3', bytes: dbBytes });
        } else throw e;
      }
      state.history[today] = { id: hist.id, name: histName };
      state.lastDbSha256 = dbHash;
      state.lastDbSize = dbSize;
      dbUploaded = true;
      writeDriveState(dataDir, state);
    }
  } finally {
    try { fs.rmSync(tmpDb, { force: true }); } catch { /* best effort */ }
  }

  // 2. Incremental screenshot sync (append-only: never deletes from Drive)
  const shotsDir = path.join(dataDir, 'screenshots');
  const localShots = [];
  if (fs.existsSync(shotsDir)) {
    for (const name of fs.readdirSync(shotsDir).sort()) {
      if (name.endsWith('.tmp')) continue;
      const full = path.join(shotsDir, name);
      try {
        const st = fs.lstatSync(full);
        if (st.isFile()) localShots.push({ name, full, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* skip disappearing file */ }
    }
  }

  const pendingShots = localShots.filter(f => {
    const prev = state.screenshots[f.name];
    if (!prev?.id) return true;
    if (prev.size !== f.size) return true;
    // If rebuilt from Drive (mtimeMs null), size match on immutable filename is sufficient
    if (prev.mtimeMs != null && Math.abs(prev.mtimeMs - f.mtimeMs) > 1) return true;
    return false;
  });

  let screenshotsUploaded = 0;
  for (let i = 0; i < pendingShots.length; i++) {
    const f = pendingShots[i];
    onProgress({
      phase: 'screenshots',
      done: i,
      total: pendingShots.length,
      file: f.name,
      text: `Uploading screenshots (${i + 1}/${pendingShots.length})…`,
    });
    const bytes = fs.readFileSync(f.full);
    const prevId = state.screenshots[f.name]?.id || null;
    let res;
    try {
      res = await api.uploadBytes({
        fileId: prevId,
        name: f.name,
        parentId: state.screenshotsFolderId,
        mimeType: mimeOf(f.name),
        bytes,
      });
    } catch (e) {
      if (e.status === 404 && prevId) {
        res = await api.uploadBytes({ name: f.name, parentId: state.screenshotsFolderId, mimeType: mimeOf(f.name), bytes });
      } else throw e;
    }
    state.screenshots[f.name] = { id: res.id, size: bytes.length, mtimeMs: f.mtimeMs };
    screenshotsUploaded++;
    if (screenshotsUploaded % 10 === 0) writeDriveState(dataDir, state);
  }

  // 3. Retention pruning in history/ (14 daily + 12 monthly; pruned files moved to Drive Trash)
  const dropDays = daysToPrune(Object.keys(state.history), { daily, monthly });
  let pruned = 0;
  for (const day of dropDays) {
    const entry = state.history[day];
    if (!entry?.id) { delete state.history[day]; continue; }
    try {
      await api.trashFile(entry.id);
      delete state.history[day];
      pruned++;
    } catch (e) {
      if (e.status === 404) delete state.history[day];
    }
  }

  state.lastRunDay = today;
  state.lastSuccessAt = now;
  state.lastSummary = {
    dbUploaded,
    dbSize: dbSize || state.lastDbSize,
    screenshotsUploaded,
    screenshotsTotal: localShots.length,
    pruned,
  };
  writeDriveState(dataDir, state);

  return {
    ok: true,
    rootId: state.rootId,
    folderUrl: driveFolderUrl(state.rootId),
    ...state.lastSummary,
    lastSuccessAt: now,
  };
}

const isSafeFileName = name => typeof name === 'string' && name.length > 0
  && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')
  && path.basename(name) === name;

async function resolveBackupFolders({ api, folderName, dataDir }) {
  const state = dataDir ? readDriveState(dataDir) : null;
  let rootId = null;
  if (state && state.folderName === folderName && state.rootId && await api.isLiveFolder(state.rootId)) {
    rootId = state.rootId;
  } else {
    rootId = await api.findFolder(folderName, null);
  }
  if (!rootId) return { rootId: null, screenshotsFolderId: null, historyFolderId: null };

  let screenshotsFolderId = null;
  if (state?.rootId === rootId && state.screenshotsFolderId && await api.isLiveFolder(state.screenshotsFolderId)) {
    screenshotsFolderId = state.screenshotsFolderId;
  } else {
    screenshotsFolderId = await api.findFolder('screenshots', rootId);
  }

  let historyFolderId = null;
  if (state?.rootId === rootId && state.historyFolderId && await api.isLiveFolder(state.historyFolderId)) {
    historyFolderId = state.historyFolderId;
  } else {
    historyFolderId = await api.findFolder('history', rootId);
  }

  return { rootId, screenshotsFolderId, historyFolderId };
}

// List available backups in Google Drive (latest ledger.db, daily/monthly history snapshots, screenshot count).
// Read-only: never creates folders or modifies Drive. Works on a brand-new PC with no local sync state.
export async function listDriveBackups({
  auth,
  folderName = 'Ledger Backups',
  dataDir = null,
  fetchImpl = fetch,
}) {
  const api = new DriveApi({ auth, fetchImpl });
  const { rootId, screenshotsFolderId, historyFolderId } = await resolveBackupFolders({ api, folderName, dataDir });
  if (!rootId) {
    return { exists: false, folderName, rootId: null, folderUrl: null, latest: null, history: [], screenshotsCount: 0 };
  }

  const rootChildren = await api.listChildren(rootId);
  const latestFile = rootChildren.find(f => f.name === 'ledger.db' && f.mimeType !== FOLDER_MIME);
  const latest = latestFile ? {
    id: latestFile.id,
    name: latestFile.name,
    size: Number(latestFile.size) || 0,
    modifiedTime: latestFile.modifiedTime || null,
  } : null;

  const history = [];
  if (historyFolderId) {
    const histFiles = await api.listChildren(historyFolderId);
    for (const f of histFiles) {
      if (f.mimeType === FOLDER_MIME) continue;
      const m = AUTO_RE.exec(f.name);
      if (!m) continue;
      history.push({
        id: f.id,
        name: f.name,
        day: m[1],
        size: Number(f.size) || 0,
        modifiedTime: f.modifiedTime || null,
      });
    }
    history.sort((a, b) => b.day.localeCompare(a.day));
  }

  let screenshotsCount = 0;
  if (screenshotsFolderId) {
    const shotFiles = await api.listChildren(screenshotsFolderId);
    screenshotsCount = shotFiles.filter(f => f.mimeType !== FOLDER_MIME && isSafeFileName(f.name)).length;
  }

  return {
    exists: true,
    folderName,
    rootId,
    folderUrl: driveFolderUrl(rootId),
    latest,
    history,
    screenshotsCount,
  };
}

// Download a backup from Google Drive into a temporary staging folder ready for confirmAndRestore().
// Verifies SQLite integrity before returning; skips screenshots that already exist locally with the same size.
export async function downloadDriveBackup({
  auth,
  folderName = 'Ledger Backups',
  dbFileId = null,
  dataDir = null,
  existingScreenshotsDir = null,
  includeScreenshots = true,
  fetchImpl = fetch,
  onProgress = () => {},
}) {
  const api = new DriveApi({ auth, fetchImpl });
  onProgress({ phase: 'restore', text: 'Checking Google Drive backup folder…' });
  const { rootId, screenshotsFolderId } = await resolveBackupFolders({ api, folderName, dataDir });
  if (!rootId) throw new Error(`No “${folderName}” folder was found in Google Drive.`);

  let target;
  if (dbFileId) {
    const meta = await api.getFileMeta(dbFileId);
    if (!meta || meta.trashed || meta.mimeType === FOLDER_MIME) {
      throw new Error('That Google Drive backup file is no longer available.');
    }
    target = { id: meta.id, name: meta.name, modifiedTime: meta.modifiedTime || null };
  } else {
    const rootChildren = await api.listChildren(rootId);
    const latestFile = rootChildren.find(f => f.name === 'ledger.db' && f.mimeType !== FOLDER_MIME);
    if (!latestFile) throw new Error(`No ledger.db was found in “${folderName}” on Google Drive.`);
    target = { id: latestFile.id, name: latestFile.name, modifiedTime: latestFile.modifiedTime || null };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-restore-'));
  const dbFile = path.join(tmpDir, 'ledger.db');
  const screenshotsDir = path.join(tmpDir, 'screenshots');
  fs.mkdirSync(screenshotsDir, { recursive: true });

  try {
    onProgress({ phase: 'restore', text: `Downloading ${target.name} from Google Drive…` });
    const dbBytes = await api.downloadBytes(target.id);
    fs.writeFileSync(dbFile, dbBytes);

    const chk = checkJournalFile(dbFile);
    if (!chk.ok) throw new Error(`Downloaded database failed integrity check: ${chk.error}`);

    let downloadedScreenshots = 0;
    let skippedScreenshots = 0;
    let totalScreenshots = 0;

    if (includeScreenshots && screenshotsFolderId) {
      onProgress({ phase: 'restore', text: 'Checking screenshots in Google Drive…' });
      const shotFiles = (await api.listChildren(screenshotsFolderId))
        .filter(f => f.mimeType !== FOLDER_MIME && isSafeFileName(f.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      totalScreenshots = shotFiles.length;

      const toDownload = [];
      for (const f of shotFiles) {
        const remoteSize = Number(f.size) || 0;
        let haveLocally = false;
        if (existingScreenshotsDir && remoteSize > 0) {
          try {
            const st = fs.lstatSync(path.join(existingScreenshotsDir, f.name));
            if (st.isFile() && st.size === remoteSize) haveLocally = true;
          } catch { /* missing locally */ }
        }
        if (haveLocally) skippedScreenshots++;
        else toDownload.push(f);
      }

      for (let i = 0; i < toDownload.length; i++) {
        const f = toDownload[i];
        onProgress({
          phase: 'restore',
          done: i,
          total: toDownload.length,
          file: f.name,
          text: `Downloading screenshots (${i + 1}/${toDownload.length})…`,
        });
        const bytes = await api.downloadBytes(f.id);
        fs.writeFileSync(path.join(screenshotsDir, f.name), bytes);
        downloadedScreenshots++;
      }
    }

    const label = target.name === 'ledger.db'
      ? `Google Drive · ${folderName} (latest)`
      : `Google Drive · ${target.name}`;

    return {
      dir: tmpDir,
      dbFile,
      screenshotsDir,
      label,
      manifest: { created: target.modifiedTime || null },
      downloadedScreenshots,
      skippedScreenshots,
      totalScreenshots,
    };
  } catch (e) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    throw e;
  }
}
