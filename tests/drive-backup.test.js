// Automatic daily incremental Google Drive backups (1.26.0):
// OAuth Desktop PKCE loopback flow, schedule + wake catch-up, incremental screenshot sync,
// resumable upload for >4 MB files, retention pruning to Drive Trash, and self-healing state rebuild.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { checkJournalFile, localDay } from '../electron/auto-backup.js';
import { DriveAuth, parseGoogleCredentialsJson, DRIVE_SCOPE } from '../electron/drive-auth.js';
import {
  isDriveBackupDue,
  parseBackupTime,
  runDriveBackup,
  listDriveBackups,
  downloadDriveBackup,
  readDriveState,
  driveStateFile,
} from '../electron/drive-backup.js';
import { swapInJournal } from '../electron/backup.js';

const ACCT = { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 10000 };
const DAY = 86400000;
const CLIENT_ID = '123456789012-abcdefg.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-test-secret-value';

function makeJournal() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-test-'));
  const store = new Store(dir, { appVersion: '1.26.0' });
  const ing = new Ingestor(store);
  ing.handle({
    type: 'open',
    account: ACCT,
    position: {
      id: '9001',
      symbol: 'EURUSD',
      direction: 'long',
      volume: 1,
      open_time: new Date(2026, 11, 25, 10, 0).getTime(),
      entry_price: 1.1,
      sl_initial: 1.099,
      risk_money: 100,
      balance: 10000,
      digits: 5,
      point: 0.00001,
    },
  });
  return { dir, store, ing };
}

function jsonResponse(body, status = 200, headers = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: k => hdrs.get(k.toLowerCase()) ?? null },
    async json() { return body; },
  };
}

// In-memory mock of Google Drive v3 API (folders, multipart, media PATCH, resumable upload, trash, 401 retry)
function createMockDrive({ failOnce401 = false } = {}) {
  let seq = 1;
  let did401 = false;
  const files = new Map(); // id -> { id, name, mimeType, parents, bytes, trashed }
  const resumable = new Map(); // sessionUrl -> { fileId, name, parentId, mimeType }
  const log = [];

  const parseMultipart = (buf, contentType) => {
    const m = /boundary=([^\s;]+)/i.exec(contentType || '');
    assert.ok(m, 'multipart boundary required');
    const delim = Buffer.from(`--${m[1]}`);
    const first = buf.indexOf(delim);
    const second = buf.indexOf(delim, first + delim.length);
    const third = buf.indexOf(delim, second + delim.length);
    const part1 = buf.subarray(first + delim.length, second);
    const part2 = buf.subarray(second + delim.length, third);
    const sep = Buffer.from('\r\n\r\n');
    const metaRaw = part1.subarray(part1.indexOf(sep) + 4).toString('utf8').replace(/\r\n$/, '');
    const bytes = part2.subarray(part2.indexOf(sep) + 4, part2.length - 2); // strip trailing \r\n before --boundary--
    return { meta: JSON.parse(metaRaw), bytes: Buffer.from(bytes) };
  };

  const matchQuery = (file, q) => {
    if (file.trashed && q.includes('trashed=false')) return false;
    const nameM = /name='([^']+)'/.exec(q);
    if (nameM && file.name !== nameM[1].replace(/\\'/g, "'")) return false;
    const mimeM = /mimeType='([^']+)'/.exec(q);
    if (mimeM && file.mimeType !== mimeM[1]) return false;
    const parentM = /'([^']+)' in parents/.exec(q);
    if (parentM) {
      const want = parentM[1];
      if (want === 'root') {
        if (file.parents.length && !file.parents.includes('root')) return false;
      } else if (!file.parents.includes(want)) {
        return false;
      }
    }
    return true;
  };

  const fetchImpl = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const u = new URL(url);
    log.push({ method, pathname: u.pathname, search: u.search });

    // Resumable PUT target
    if (u.origin === 'https://mock-upload.local') {
      const sess = resumable.get(url);
      assert.ok(sess, 'unknown resumable session');
      resumable.delete(url);
      const bytes = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
      if (sess.fileId) {
        const cur = files.get(sess.fileId);
        if (!cur || cur.trashed) return jsonResponse({ error: { message: 'Not found' } }, 404);
        cur.bytes = Buffer.from(bytes);
        return jsonResponse({ id: cur.id, name: cur.name, size: String(bytes.length) });
      }
      const id = `file_${seq++}`;
      files.set(id, { id, name: sess.name, mimeType: sess.mimeType, parents: sess.parentId ? [sess.parentId] : ['root'], bytes: Buffer.from(bytes), trashed: false });
      return jsonResponse({ id, name: sess.name, size: String(bytes.length) });
    }

    if (failOnce401 && !did401) {
      did401 = true;
      return jsonResponse({ error: { message: 'Invalid Credentials' } }, 401);
    }

    // Upload endpoints
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const uploadType = u.searchParams.get('uploadType');
      const idMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
      const fileId = idMatch ? decodeURIComponent(idMatch[1]) : null;

      if (uploadType === 'resumable') {
        const meta = opts.body ? JSON.parse(opts.body) : {};
        const sessUrl = `https://mock-upload.local/session/${seq++}`;
        resumable.set(sessUrl, {
          fileId,
          name: meta.name,
          parentId: meta.parents?.[0] || null,
          mimeType: opts.headers?.['x-upload-content-type'] || 'application/octet-stream',
        });
        return jsonResponse({}, 200, { location: sessUrl });
      }

      if (uploadType === 'media' && method === 'PATCH' && fileId) {
        const cur = files.get(fileId);
        if (!cur || cur.trashed) return jsonResponse({ error: { message: 'File not found' } }, 404);
        const bytes = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
        cur.bytes = Buffer.from(bytes);
        return jsonResponse({ id: cur.id, name: cur.name, size: String(bytes.length) });
      }

      if (uploadType === 'multipart' && method === 'POST') {
        const { meta, bytes } = parseMultipart(Buffer.from(opts.body), opts.headers?.['content-type']);
        const id = `file_${seq++}`;
        files.set(id, {
          id,
          name: meta.name,
          mimeType: 'application/octet-stream',
          parents: meta.parents || ['root'],
          bytes,
          trashed: false,
        });
        return jsonResponse({ id, name: meta.name, size: String(bytes.length) });
      }
    }

    // Standard Drive v3 /files endpoints
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const q = u.searchParams.get('q') || '';
      const matched = [...files.values()]
        .filter(f => matchQuery(f, q))
        .map(f => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          size: String(f.bytes?.length || 0),
          modifiedTime: f.modifiedTime || '2026-12-25T19:00:00.000Z',
        }));
      return jsonResponse({ files: matched });
    }

    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(opts.body);
      const id = `folder_${seq++}`;
      files.set(id, {
        id,
        name: meta.name,
        mimeType: meta.mimeType,
        parents: meta.parents || ['root'],
        bytes: Buffer.alloc(0),
        trashed: false,
      });
      return jsonResponse({ id, name: meta.name });
    }

    const single = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (single) {
      const id = decodeURIComponent(single[1]);
      const cur = files.get(id);
      if (!cur) return jsonResponse({ error: { message: 'Not found' } }, 404);
      if (method === 'GET' && u.searchParams.get('alt') === 'media') {
        if (cur.trashed) return jsonResponse({ error: { message: 'Not found' } }, 404);
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { get: () => null },
          async arrayBuffer() { return cur.bytes.buffer.slice(cur.bytes.byteOffset, cur.bytes.byteOffset + cur.bytes.byteLength); },
        };
      }
      if (method === 'GET') {
        return jsonResponse({
          id: cur.id,
          name: cur.name,
          mimeType: cur.mimeType,
          size: String(cur.bytes?.length || 0),
          modifiedTime: cur.modifiedTime || '2026-12-25T19:00:00.000Z',
          trashed: cur.trashed,
        });
      }
      if (method === 'PATCH') {
        const patch = JSON.parse(opts.body);
        if (typeof patch.trashed === 'boolean') cur.trashed = patch.trashed;
        return jsonResponse({ id: cur.id, trashed: cur.trashed });
      }
    }

    throw new Error(`Unhandled mock Drive request: ${method} ${url}`);
  };

  return { files, log, fetchImpl };
}

test('parseGoogleCredentialsJson accepts Desktop JSON and manual fields, rejects Web JSON and invalid IDs', () => {
  const desktopJson = JSON.stringify({
    installed: {
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uris: ['http://localhost'],
    },
  });
  assert.deepEqual(parseGoogleCredentialsJson(`\uFEFF${desktopJson}`), {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
  });

  assert.deepEqual(parseGoogleCredentialsJson({ clientId: `  ${CLIENT_ID} `, clientSecret: ' sec ' }), {
    clientId: CLIENT_ID,
    clientSecret: 'sec',
  });

  assert.throws(
    () => parseGoogleCredentialsJson(JSON.stringify({ web: { client_id: CLIENT_ID } })),
    /Desktop app/i,
  );
  assert.throws(() => parseGoogleCredentialsJson('{bad json'), /not valid JSON/i);
  assert.throws(() => parseGoogleCredentialsJson({ clientId: 'not-a-google-id' }), /\.apps\.googleusercontent\.com/i);
});

test('DriveAuth loopback PKCE flow, token refresh, invalid_grant handling, and disconnect', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-auth-'));
  const file = path.join(dir, 'drive-auth.json');
  let capturedAuthUrl = null;
  let tokenMode = 'ok';
  let revokedToken = null;
  let lastTokenBody = null;

  const fetchImpl = async (url, opts = {}) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      lastTokenBody = new URLSearchParams(opts.body);
      if (lastTokenBody.get('grant_type') === 'authorization_code') {
        return jsonResponse({
          access_token: 'access-1',
          refresh_token: 'refresh-1',
          expires_in: 3600,
        });
      }
      if (lastTokenBody.get('grant_type') === 'refresh_token') {
        if (tokenMode === 'invalid_grant') {
          return jsonResponse({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
        }
        return jsonResponse({ access_token: 'access-2', expires_in: 3600 });
      }
    }
    if (url.startsWith('https://www.googleapis.com/drive/v3/about')) {
      return jsonResponse({ user: { emailAddress: 'trader@example.com' } });
    }
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) {
      revokedToken = new URL(url).searchParams.get('token');
      return jsonResponse({});
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  // Simple reversible XOR cipher to prove file contents are not stored in plaintext
  const xor = buf => Buffer.from(buf.map(b => b ^ 0x5a));
  const auth = new DriveAuth({
    file,
    encrypt: txt => xor(Buffer.from(txt, 'utf8')),
    decrypt: buf => xor(buf).toString('utf8'),
    fetchImpl,
    openExternal: async url => {
      capturedAuthUrl = url;
      const u = new URL(url);
      const redirect = new URL(u.searchParams.get('redirect_uri'));
      redirect.searchParams.set('code', 'auth-code-xyz');
      redirect.searchParams.set('state', u.searchParams.get('state'));
      const res = await fetch(redirect.toString());
      assert.equal(res.status, 200);
      assert.match(await res.text(), /Google Drive connected/);
    },
  });

  auth.setCredentials({ installed: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET } });
  assert.equal(auth.status().hasCredentials, true);
  assert.equal(auth.status().connected, false);

  const st = await auth.authorize();
  assert.equal(st.connected, true);
  assert.equal(st.email, 'trader@example.com');

  // Verify PKCE S256 challenge matches verifier sent during token exchange
  const au = new URL(capturedAuthUrl);
  assert.equal(au.searchParams.get('scope'), DRIVE_SCOPE);
  assert.equal(au.searchParams.get('code_challenge_method'), 'S256');
  const expectedChallenge = crypto.createHash('sha256').update(lastTokenBody.get('code_verifier')).digest('base64url');
  assert.equal(au.searchParams.get('code_challenge'), expectedChallenge);

  // Stored file should not contain plaintext refresh token
  assert.equal(fs.readFileSync(file, 'utf8').includes('refresh-1'), false);

  // Cached access token returned without refresh; forceRefresh fetches access-2
  assert.equal(await auth.getAccessToken(), 'access-1');
  assert.equal(await auth.getAccessToken({ forceRefresh: true }), 'access-2');

  // invalid_grant clears tokens and marks needsReconnect while preserving client credentials
  tokenMode = 'invalid_grant';
  await assert.rejects(() => auth.getAccessToken({ forceRefresh: true }), e => e.code === 'DRIVE_RECONNECT');
  assert.equal(auth.status().connected, false);
  assert.equal(auth.status().needsReconnect, true);
  assert.equal(auth.status().hasCredentials, true);

  // Re-authorize then disconnect keeping client credentials
  tokenMode = 'ok';
  await auth.authorize();
  await auth.disconnect({ keepClient: true });
  assert.equal(revokedToken, 'refresh-1');
  assert.equal(auth.status().connected, false);
  assert.equal(auth.status().hasCredentials, true);

  // Disconnect removing client credentials wipes file
  await auth.disconnect({ keepClient: false });
  assert.equal(auth.status().hasCredentials, false);
  assert.equal(fs.existsSync(file), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('DriveAuth rejects tampered state and user access_denied cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-auth-err-'));
  const file = path.join(dir, 'drive-auth.json');

  const makeAuth = cbParams => new DriveAuth({
    file,
    openExternal: async url => {
      const u = new URL(url);
      const redirect = new URL(u.searchParams.get('redirect_uri'));
      for (const [k, v] of Object.entries(cbParams)) redirect.searchParams.set(k, v);
      await fetch(redirect.toString());
    },
  });

  const a1 = makeAuth({ code: 'abc', state: 'wrong-state' });
  a1.setCredentials({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  await assert.rejects(() => a1.authorize(), /Invalid OAuth callback state/i);

  const a2 = makeAuth({ error: 'access_denied' });
  await assert.rejects(() => a2.authorize(), /cancelled/i);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('isDriveBackupDue fires at 23:00 local and catches up when the PC wakes after missing a slot', () => {
  assert.deepEqual(parseBackupTime('23:00'), { hour: 23, minute: 0 });
  assert.deepEqual(parseBackupTime('07:30'), { hour: 7, minute: 30 });
  assert.deepEqual(parseBackupTime('bad'), { hour: 23, minute: 0 });

  const at = (y, m, d, h, min) => new Date(y, m - 1, d, h, min, 0, 0).getTime();

  // Disabled -> never due
  assert.equal(isDriveBackupDue({ enabled: false, time: '23:00', lastSuccessAt: null, now: at(2026, 12, 25, 23, 5) }), false);

  // Never backed up -> due immediately
  assert.equal(isDriveBackupDue({ enabled: true, time: '23:00', lastSuccessAt: null, now: at(2026, 12, 25, 10, 0) }), true);

  // Backed up yesterday at 23:01; at 09:00 today -> NOT due yet
  assert.equal(isDriveBackupDue({
    enabled: true,
    time: '23:00',
    lastSuccessAt: at(2026, 12, 24, 23, 1),
    now: at(2026, 12, 25, 9, 0),
  }), false);

  // Backed up yesterday at 23:01; at 23:00 today -> DUE
  assert.equal(isDriveBackupDue({
    enabled: true,
    time: '23:00',
    lastSuccessAt: at(2026, 12, 24, 23, 1),
    now: at(2026, 12, 25, 23, 0),
  }), true);

  // Backed up today at 23:01; at 23:30 today -> NOT due
  assert.equal(isDriveBackupDue({
    enabled: true,
    time: '23:00',
    lastSuccessAt: at(2026, 12, 25, 23, 1),
    now: at(2026, 12, 25, 23, 30),
  }), false);

  // PC was asleep last night at 23:00 (last backup was Dec 23 23:01), wakes on Dec 25 at 08:30 -> catch-up DUE
  assert.equal(isDriveBackupDue({
    enabled: true,
    time: '23:00',
    lastSuccessAt: at(2026, 12, 23, 23, 1),
    now: at(2026, 12, 25, 8, 30),
  }), true);

  // Catch-up finishes Dec 25 at 08:31 -> NOT due at 15:00, then DUE again at Dec 25 23:00 for today's trades
  assert.equal(isDriveBackupDue({
    enabled: true,
    time: '23:00',
    lastSuccessAt: at(2026, 12, 25, 8, 31),
    now: at(2026, 12, 25, 15, 0),
  }), false);
  assert.equal(isDriveBackupDue({
    enabled: true,
    time: '23:00',
    lastSuccessAt: at(2026, 12, 25, 8, 31),
    now: at(2026, 12, 25, 23, 0),
  }), true);
});

test('runDriveBackup: empty skip, incremental screenshots, resumable >4MB, retention trash, self-healing rebuild, 401 retry', async () => {
  let refreshCount = 0;
  const fakeAuth = {
    async getAccessToken({ forceRefresh } = {}) {
      if (forceRefresh) refreshCount++;
      return forceRefresh ? 'tok-refreshed' : 'tok-initial';
    },
  };

  // 1. Empty journal is skipped
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-empty-'));
  const emptyStore = new Store(emptyDir, { appVersion: '1.26.0' });
  const mock = createMockDrive({ failOnce401: true });
  const skipped = await runDriveBackup({ store: emptyStore, auth: fakeAuth, fetchImpl: mock.fetchImpl });
  assert.equal(skipped.skipped, 'empty');
  emptyStore.close();
  fs.rmSync(emptyDir, { recursive: true, force: true });

  // 2. Populated journal + 2 screenshots
  const { dir, store, ing } = makeJournal();
  const shotsDir = path.join(dir, 'screenshots');
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.writeFileSync(path.join(shotsDir, 'shot1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(path.join(shotsDir, 'shot2.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]));

  const tDay1 = new Date(2026, 11, 1, 23, 0).getTime();
  const r1 = await runDriveBackup({ store, auth: fakeAuth, now: tDay1, fetchImpl: mock.fetchImpl });
  assert.equal(r1.ok, true);
  assert.equal(r1.dbUploaded, true);
  assert.equal(r1.screenshotsUploaded, 2);
  assert.equal(r1.screenshotsTotal, 2);
  assert.equal(refreshCount, 1, '401 on first request triggered automatic token refresh');

  // Verify the uploaded ledger.db in Drive is a valid SQLite snapshot containing our trade
  const uploadedDb = [...mock.files.values()].find(f => f.name === 'ledger.db' && !f.trashed);
  assert.ok(uploadedDb, 'ledger.db uploaded to Drive');
  const checkTmp = path.join(dir, 'downloaded-check.db');
  fs.writeFileSync(checkTmp, uploadedDb.bytes);
  assert.deepEqual(checkJournalFile(checkTmp), { ok: true, trades: 1 });
  fs.rmSync(checkTmp, { force: true });

  // 3. Second run same day with unchanged DB and 2 new screenshots (one > 4 MB to test resumable upload)
  fs.writeFileSync(path.join(shotsDir, 'shot3.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 8, 9]));
  const bigBuf = Buffer.alloc(4 * 1024 * 1024 + 512, 0xab);
  fs.writeFileSync(path.join(shotsDir, 'big-shot4.png'), bigBuf);

  const r2 = await runDriveBackup({ store, auth: fakeAuth, now: tDay1 + 60000, fetchImpl: mock.fetchImpl });
  assert.equal(r2.dbUploaded, false, 'unchanged DB skipped');
  assert.equal(r2.screenshotsUploaded, 2, 'only the 2 new screenshots uploaded');
  assert.equal(r2.screenshotsTotal, 4);
  assert.equal(mock.log.some(l => l.search.includes('uploadType=resumable')), true, 'large file used resumable upload');
  const uploadedBig = [...mock.files.values()].find(f => f.name === 'big-shot4.png' && !f.trashed);
  assert.equal(uploadedBig.bytes.length, bigBuf.length);

  // 4. Modify DB (add second trade) and run same day -> updates ledger.db & Auto YYYY-MM-DD.db in place (no duplicate IDs)
  const beforeLatestId = readDriveState(dir).latestDbId;
  ing.handle({
    type: 'open',
    account: ACCT,
    position: {
      id: '9002',
      symbol: 'GBPUSD',
      direction: 'short',
      volume: 1,
      open_time: tDay1 + 120000,
      entry_price: 1.25,
      sl_initial: 1.252,
      risk_money: 100,
      balance: 10000,
      digits: 5,
      point: 0.00001,
    },
  });
  const r3 = await runDriveBackup({ store, auth: fakeAuth, now: tDay1 + 180000, fetchImpl: mock.fetchImpl });
  assert.equal(r3.dbUploaded, true);
  assert.equal(r3.screenshotsUploaded, 0);
  assert.equal(readDriveState(dir).latestDbId, beforeLatestId, 'updated ledger.db in place');

  // 5. Self-healing: delete local drive-sync-state.json -> rebuilds from Drive without duplicating existing screenshots
  fs.rmSync(driveStateFile(dir), { force: true });
  const rRebuild = await runDriveBackup({ store, auth: fakeAuth, now: tDay1 + 240000, fetchImpl: mock.fetchImpl });
  assert.equal(rRebuild.screenshotsUploaded, 0, 'existing screenshots on Drive recognized without re-upload');
  assert.equal(rRebuild.rootId, r1.rootId, 'reused existing Ledger Backups folder');

  // 6. Retention pruning: simulate 20 daily snapshots -> keeps 14 daily + earliest of month, moves pruned to Drive Trash
  for (let i = 1; i <= 19; i++) {
    await runDriveBackup({ store, auth: fakeAuth, now: tDay1 + i * DAY, fetchImpl: mock.fetchImpl });
  }
  const st = readDriveState(dir);
  const keptDays = Object.keys(st.history).sort();
  assert.equal(keptDays.length, 15, '14 most recent days + Dec 1 (first of month)');
  assert.equal(keptDays[0], localDay(tDay1));
  const trashedHistory = [...mock.files.values()].filter(f => f.name.startsWith('Auto ') && f.trashed);
  assert.equal(trashedHistory.length, 5, '5 pruned snapshots moved to Drive Trash');
  const liveShots = [...mock.files.values()].filter(f => f.name.endsWith('.png') && !f.trashed);
  assert.equal(liveShots.length, 4, 'screenshots are append-only and never trashed');

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('listDriveBackups and downloadDriveBackup: fresh-PC latest restore, point-in-time snapshot, skip existing screenshots, corrupt check', async () => {
  const fakeAuth = { async getAccessToken() { return 'tok-restore'; } };
  const mock = createMockDrive();

  // 1. Empty Drive -> exists: false and does NOT create any folders
  const emptyList = await listDriveBackups({ auth: fakeAuth, fetchImpl: mock.fetchImpl });
  assert.equal(emptyList.exists, false);
  assert.equal(mock.files.size, 0, 'listDriveBackups is strictly read-only');

  // 2. Back up Day 1 (1 trade, 2 screenshots), then Day 2 (2 trades, 3 screenshots)
  const { dir, store, ing } = makeJournal();
  const shotsDir = path.join(dir, 'screenshots');
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.writeFileSync(path.join(shotsDir, 'a.png'), Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(path.join(shotsDir, 'b.png'), Buffer.from([5, 6, 7, 8, 9]));
  const t1 = new Date(2026, 11, 20, 23, 0).getTime();
  await runDriveBackup({ store, auth: fakeAuth, now: t1, fetchImpl: mock.fetchImpl });

  ing.handle({
    type: 'open',
    account: ACCT,
    position: {
      id: '9009',
      symbol: 'USDJPY',
      direction: 'long',
      volume: 1,
      open_time: t1 + DAY - 3600000,
      entry_price: 150,
      sl_initial: 149.5,
      risk_money: 100,
      balance: 10000,
      digits: 3,
      point: 0.001,
    },
  });
  fs.writeFileSync(path.join(shotsDir, 'c.png'), Buffer.from([10, 11, 12]));
  const t2 = t1 + DAY;
  await runDriveBackup({ store, auth: fakeAuth, now: t2, fetchImpl: mock.fetchImpl });

  // Inject an unsafe filename inside Drive's screenshots folder to verify traversal protection
  const shotsFolderId = readDriveState(dir).screenshotsFolderId;
  mock.files.set('evil_1', {
    id: 'evil_1',
    name: '../escape.png',
    mimeType: 'image/png',
    parents: [shotsFolderId],
    bytes: Buffer.from([99]),
    trashed: false,
  });

  // 3. List backups with NO local dataDir (brand-new PC)
  const listed = await listDriveBackups({ auth: fakeAuth, fetchImpl: mock.fetchImpl });
  assert.equal(listed.exists, true);
  assert.equal(listed.latest.name, 'ledger.db');
  assert.deepEqual(listed.history.map(h => h.day), [localDay(t2), localDay(t1)], 'history sorted newest first');
  assert.equal(listed.screenshotsCount, 3, 'unsafe traversal filename ignored');

  // 4. Download latest onto a fresh PC -> 2 trades + all 3 screenshots, swapInJournal works end to end
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-fresh-'));
  const dlLatest = await downloadDriveBackup({
    auth: fakeAuth,
    existingScreenshotsDir: path.join(freshDir, 'screenshots'),
    fetchImpl: mock.fetchImpl,
  });
  assert.equal(dlLatest.downloadedScreenshots, 3);
  assert.equal(dlLatest.skippedScreenshots, 0);
  assert.equal(fs.existsSync(path.join(dlLatest.dir, 'escape.png')), false);
  swapInJournal(freshDir, dlLatest.dbFile, dlLatest.screenshotsDir);
  fs.rmSync(dlLatest.dir, { recursive: true, force: true });

  const restoredLatest = new Store(freshDir, { appVersion: '1.26.1' });
  assert.equal(restoredLatest.get('SELECT COUNT(*) c FROM trades').c, 2);
  assert.deepEqual(fs.readdirSync(path.join(freshDir, 'screenshots')).sort(), ['a.png', 'b.png', 'c.png']);
  restoredLatest.close();

  // 5. Point-in-time restore (Day 1 snapshot) when 2 screenshots already exist locally -> skips those 2, downloads 1
  const partialDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-drive-partial-'));
  fs.mkdirSync(path.join(partialDir, 'screenshots'), { recursive: true });
  fs.writeFileSync(path.join(partialDir, 'screenshots', 'a.png'), Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(path.join(partialDir, 'screenshots', 'b.png'), Buffer.from([5, 6, 7, 8, 9]));
  const day1Snap = listed.history.find(h => h.day === localDay(t1));
  const dlSnap = await downloadDriveBackup({
    auth: fakeAuth,
    dbFileId: day1Snap.id,
    existingScreenshotsDir: path.join(partialDir, 'screenshots'),
    fetchImpl: mock.fetchImpl,
  });
  assert.equal(dlSnap.skippedScreenshots, 2, 'skipped 2 matching local screenshots');
  assert.equal(dlSnap.downloadedScreenshots, 1, 'downloaded only missing c.png');
  assert.deepEqual(checkJournalFile(dlSnap.dbFile), { ok: true, trades: 1 }, 'Day 1 snapshot has 1 trade');
  fs.rmSync(dlSnap.dir, { recursive: true, force: true });

  // 6. Corrupt DB in Drive is rejected and temp folder is cleaned up
  mock.files.get(listed.latest.id).bytes = Buffer.from('corrupt-not-sqlite');
  await assert.rejects(
    () => downloadDriveBackup({ auth: fakeAuth, fetchImpl: mock.fetchImpl }),
    /integrity check/i,
  );

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(freshDir, { recursive: true, force: true });
  fs.rmSync(partialDir, { recursive: true, force: true });
});
