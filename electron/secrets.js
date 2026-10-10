// API keys for the Ask AI panel, encrypted with Windows' own protection (Electron safeStorage / DPAPI).
// Stored in the app's profile folder, not in the journal database, so backups never contain keys.
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

const file = () => path.join(app.getPath('userData'), 'ai-keys.json');
const readAll = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } };
const writeAll = o => fs.writeFileSync(file(), JSON.stringify(o));

export function setKey(provider, key) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is not available, so the key cannot be stored safely.');
  const all = readAll();
  if (key) all[provider] = safeStorage.encryptString(key.trim()).toString('base64');
  else delete all[provider];
  writeAll(all);
}

export function getKey(provider) {
  const v = readAll()[provider];
  if (!v) return null;
  try { return safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { return null; }
}

// What the UI may see: whether a key exists and its last 4 characters.
export function keyStatus() {
  const out = {};
  for (const p of ['anthropic', 'openai']) { const k = getKey(p); out[p] = k ? '…' + k.slice(-4) : null; }
  return out;
}
