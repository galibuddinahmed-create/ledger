// Google Drive OAuth 2.0 (Desktop / Installed App loopback flow, RFC 8252 + PKCE S256).
// Credentials and tokens are stored encrypted in the app's profile folder (outside ledger.db and backups).
// Uses only the least-privilege `drive.file` scope so Ledger can access only the folder and files it creates.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const ABOUT_URL = 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)';
const AUTH_TIMEOUT_MS = 5 * 60000;

export function parseGoogleCredentialsJson(input) {
  let obj = input;
  if (typeof input === 'string') {
    try { obj = JSON.parse(input.replace(/^\uFEFF/, '')); }
    catch { throw new Error('That file is not valid JSON.'); }
  }
  if (!obj || typeof obj !== 'object') throw new Error('Invalid Google credentials.');
  if (obj.web && !obj.installed) {
    throw new Error('That JSON is for a Web application client. In Google Cloud Console, create an OAuth client of type "Desktop app" instead.');
  }
  const src = obj.installed || obj;
  const clientId = String(src.client_id ?? src.clientId ?? '').trim();
  const clientSecret = String(src.client_secret ?? src.clientSecret ?? '').trim();
  if (!clientId) throw new Error('No client_id found in the Google credentials.');
  if (!clientId.includes('.apps.googleusercontent.com')) {
    throw new Error('The Client ID should end with .apps.googleusercontent.com.');
  }
  return { clientId, clientSecret };
}

export function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

const okHtml = email => `<!doctype html><html><head><meta charset="utf-8"><title>Ledger · Google Drive</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0b1210;color:#e7efe9;display:grid;place-items:center;min-height:100vh;margin:0}
.box{max-width:440px;padding:28px 32px;border:1px solid #22352c;border-radius:12px;background:#111c18;text-align:center}
h1{font-size:20px;margin:0 0 10px;color:#62d29b}p{color:#a8bbb0;line-height:1.5;margin:0}</style></head>
<body><div class="box"><h1>Google Drive connected</h1><p>Ledger is linked to <b>${String(email || 'your Google account').replace(/[<>&"]/g, '')}</b>. You can close this tab and return to Ledger.</p></div></body></html>`;

const errHtml = msg => `<!doctype html><html><head><meta charset="utf-8"><title>Ledger · Google Drive</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0b1210;color:#e7efe9;display:grid;place-items:center;min-height:100vh;margin:0}
.box{max-width:440px;padding:28px 32px;border:1px solid #4a2323;border-radius:12px;background:#1b1111;text-align:center}
h1{font-size:20px;margin:0 0 10px;color:#f07178}p{color:#d0b4b4;line-height:1.5;margin:0}</style></head>
<body><div class="box"><h1>Sign-in was not completed</h1><p>${String(msg || 'Cancelled').replace(/[<>&"]/g, '')}. You can close this tab and try again in Ledger.</p></div></body></html>`;

export class DriveAuth {
  constructor({
    file,
    isEncryptionAvailable = () => true,
    encrypt = text => Buffer.from(text, 'utf8'),
    decrypt = buf => buf.toString('utf8'),
    openExternal = async () => {},
    fetchImpl = fetch,
    timeoutMs = AUTH_TIMEOUT_MS,
  }) {
    Object.assign(this, { file, isEncryptionAvailable, encrypt, decrypt, openExternal, fetchImpl, timeoutMs });
    this._pending = null;
  }

  _readRaw() {
    try {
      const stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!stored?.data) return {};
      const plain = this.decrypt(Buffer.from(stored.data, 'base64'));
      return JSON.parse(plain);
    } catch { return {}; }
  }

  _writeRaw(obj) {
    if (!this.isEncryptionAvailable()) {
      throw new Error('Windows encryption is not available, so Google Drive credentials cannot be stored safely.');
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const data = this.encrypt(JSON.stringify(obj)).toString('base64');
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, data }));
    fs.renameSync(tmp, this.file);
  }

  status() {
    const d = this._readRaw();
    return {
      hasCredentials: !!d.clientId,
      clientIdHint: d.clientId ? `${d.clientId.slice(0, 12)}…${d.clientId.slice(-28)}` : null,
      connected: !!(d.clientId && d.refreshToken),
      needsReconnect: !!d.needsReconnect,
      email: d.email || null,
      authorizing: !!this._pending,
    };
  }

  setCredentials(input) {
    const { clientId, clientSecret } = parseGoogleCredentialsJson(input);
    const cur = this._readRaw();
    const sameClient = cur.clientId === clientId;
    this._writeRaw({
      clientId,
      clientSecret,
      ...(sameClient ? {
        refreshToken: cur.refreshToken || null,
        accessToken: cur.accessToken || null,
        expiresAt: cur.expiresAt || 0,
        email: cur.email || null,
        needsReconnect: !!cur.needsReconnect,
      } : { refreshToken: null, accessToken: null, expiresAt: 0, email: null, needsReconnect: false }),
    });
    return this.status();
  }

  cancelAuthorize() {
    if (!this._pending) return false;
    const p = this._pending;
    this._pending = null;
    p.cancel('Sign-in cancelled.');
    return true;
  }

  async authorize() {
    const cur = this._readRaw();
    if (!cur.clientId) throw new Error('Import your Google OAuth Desktop credentials JSON first.');
    if (this._pending) this.cancelAuthorize();

    const { verifier, challenge } = pkcePair();
    const state = crypto.randomBytes(16).toString('hex');

    let server;
    let timer;
    let settle;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    done.catch(() => {}); // prevent unhandledRejection if callback/cancel settles while openExternal is resolving
    const cleanup = () => {
      clearTimeout(timer);
      if (this._pending?.server === server) this._pending = null;
      try { server?.close(); } catch { /* closed */ }
    };

    server = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/callback') { res.writeHead(404); res.end('Not found'); return; }
        const err = u.searchParams.get('error');
        const gotState = u.searchParams.get('state');
        const code = u.searchParams.get('code');
        if (err) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(errHtml(err === 'access_denied' ? 'Access was denied' : err));
          cleanup();
          settle.reject(new Error(err === 'access_denied' ? 'Google sign-in was cancelled.' : `Google sign-in failed: ${err}`));
          return;
        }
        if (!code || gotState !== state) {
          res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
          res.end(errHtml('Invalid sign-in response'));
          cleanup();
          settle.reject(new Error('Invalid OAuth callback state.'));
          return;
        }
        const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
        const tokens = await this._exchangeCode({ clientId: cur.clientId, clientSecret: cur.clientSecret, code, verifier, redirectUri });
        const refreshToken = tokens.refresh_token || cur.refreshToken;
        if (!refreshToken) {
          throw new Error('Google did not return a refresh token. Disconnect Ledger in your Google Account permissions and try again.');
        }
        const email = await this._fetchEmail(tokens.access_token);
        const expiresAt = Date.now() + (Number(tokens.expires_in) || 3600) * 1000;
        this._writeRaw({
          clientId: cur.clientId,
          clientSecret: cur.clientSecret,
          refreshToken,
          accessToken: tokens.access_token,
          expiresAt,
          email: email || cur.email || null,
          needsReconnect: false,
        });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(okHtml(email));
        cleanup();
        settle.resolve(this.status());
      } catch (e) {
        try {
          res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
          res.end(errHtml(e.message));
        } catch { /* already sent */ }
        cleanup();
        settle.reject(e);
      }
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    const port = server.address().port;
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const params = new URLSearchParams({
      client_id: cur.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    const authUrl = `${AUTH_URL}?${params.toString()}`;

    this._pending = {
      server,
      authUrl,
      redirectUri,
      state,
      cancel: msg => { cleanup(); settle.reject(new Error(msg)); },
    };

    timer = setTimeout(() => {
      cleanup();
      settle.reject(new Error('Google sign-in timed out. Try connecting again.'));
    }, this.timeoutMs);
    timer.unref?.();

    try {
      await this.openExternal(authUrl);
    } catch (e) {
      cleanup();
      throw e;
    }

    return done;
  }

  async _exchangeCode({ clientId, clientSecret, code, verifier, redirectUri }) {
    const body = new URLSearchParams({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) {
      throw new Error(json.error_description || json.error || `Token exchange failed (${res.status})`);
    }
    return json;
  }

  async _fetchEmail(accessToken) {
    try {
      const res = await this.fetchImpl(ABOUT_URL, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json?.user?.emailAddress || null;
    } catch { return null; }
  }

  async getAccessToken({ forceRefresh = false } = {}) {
    const d = this._readRaw();
    if (!d.clientId || !d.refreshToken) {
      const err = new Error('Google Drive is not connected.');
      err.code = 'DRIVE_NOT_CONNECTED';
      throw err;
    }
    if (!forceRefresh && d.accessToken && d.expiresAt > Date.now() + 60000) {
      return d.accessToken;
    }
    const body = new URLSearchParams({
      client_id: d.clientId,
      ...(d.clientSecret ? { client_secret: d.clientSecret } : {}),
      refresh_token: d.refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) {
      if (json.error === 'invalid_grant') {
        this._writeRaw({ ...d, refreshToken: null, accessToken: null, expiresAt: 0, needsReconnect: true });
        const err = new Error('Google Drive sign-in expired or was revoked. Reconnect in Settings → App & Backups.');
        err.code = 'DRIVE_RECONNECT';
        throw err;
      }
      throw new Error(json.error_description || json.error || `Could not refresh Google token (${res.status})`);
    }
    const expiresAt = Date.now() + (Number(json.expires_in) || 3600) * 1000;
    this._writeRaw({
      ...d,
      accessToken: json.access_token,
      refreshToken: json.refresh_token || d.refreshToken,
      expiresAt,
      needsReconnect: false,
    });
    return json.access_token;
  }

  async disconnect({ keepClient = true } = {}) {
    this.cancelAuthorize();
    const d = this._readRaw();
    const token = d.refreshToken || d.accessToken;
    if (token) {
      try {
        await this.fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, { method: 'POST' });
      } catch { /* best effort */ }
    }
    if (keepClient && d.clientId) {
      this._writeRaw({ clientId: d.clientId, clientSecret: d.clientSecret || '', refreshToken: null, accessToken: null, expiresAt: 0, email: null, needsReconnect: false });
    } else {
      try { fs.rmSync(this.file, { force: true }); } catch { /* gone */ }
    }
    return this.status();
  }
}

export function createElectronDriveAuth({ app, safeStorage, shell }) {
  return new DriveAuth({
    file: path.join(app.getPath('userData'), 'drive-auth.json'),
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: text => safeStorage.encryptString(text),
    decrypt: buf => safeStorage.decryptString(buf),
    openExternal: url => shell.openExternal(url),
  });
}
