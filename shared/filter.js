// Top-bar trade filter shape, serialisation and restoration across restarts.
// Stored in SQLite settings (`savedFilter`) so filters survive app restarts, PC restarts and backups.
import { DATE_PRESETS, datePreset } from './sessions.js';

export const EMPTY_FILTER = {
  accounts: [], markets: [], symbols: [], setups: [], tags: [], timeframes: [],
  hourFrom: '', hourTo: '', from: '', to: '', lastN: 0, preset: '',
};

const VALID_PRESETS = new Set(DATE_PRESETS.map(p => p.value).filter(Boolean));
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const numList = (arr, validIds) => {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const x of arr) {
    const n = Number(x);
    if (!Number.isInteger(n)) continue;
    if (validIds && !validIds.has(n)) continue;
    if (!out.includes(n)) out.push(n);
  }
  return out;
};
const strList = arr => {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const x of arr) {
    if (typeof x !== 'string' || !x) continue;
    if (!out.includes(x)) out.push(x);
  }
  return out;
};
const cleanHour = v => {
  if (v === '' || v == null) return '';
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 24 ? String(n) : '';
};
const cleanDate = v => (typeof v === 'string' && YMD_RE.test(v) ? v : '');

export function filterActive(f) {
  if (!f || typeof f !== 'object') return false;
  return Object.values(f).some(v => (Array.isArray(v) ? v.length > 0 : !!v));
}

// Convert a filter object into a clean value for `settings.savedFilter` (null when cleared).
export function serializeFilter(f) {
  if (!f || typeof f !== 'object') return null;
  const preset = typeof f.preset === 'string' && VALID_PRESETS.has(f.preset) ? f.preset : '';
  const clean = {
    accounts: numList(f.accounts),
    markets: strList(f.markets),
    symbols: strList(f.symbols),
    setups: numList(f.setups),
    tags: numList(f.tags),
    timeframes: strList(f.timeframes),
    hourFrom: cleanHour(f.hourFrom),
    hourTo: cleanHour(f.hourTo),
    from: cleanDate(f.from),
    to: cleanDate(f.to),
    lastN: Number.isInteger(Number(f.lastN)) && Number(f.lastN) > 0 ? Number(f.lastN) : 0,
    preset,
  };
  return filterActive(clean) ? clean : null;
}

// Restore a saved filter on startup. Relative presets (e.g. "This month", "3M") are re-evaluated
// against `now` so they stay current across day/month boundaries, while custom From/To dates stay exact.
export function restoreSavedFilter(saved, { now = Date.now(), accounts = null, tags = null } = {}) {
  if (!saved || typeof saved !== 'object') return { ...EMPTY_FILTER };
  const validAcctIds = Array.isArray(accounts) ? new Set(accounts.map(a => a.id)) : null;
  const validTagIds = Array.isArray(tags) ? new Set(tags.map(t => t.id)) : null;
  const preset = typeof saved.preset === 'string' && VALID_PRESETS.has(saved.preset) ? saved.preset : '';
  const dates = preset ? datePreset(preset, now) : { from: cleanDate(saved.from), to: cleanDate(saved.to) };
  return {
    accounts: numList(saved.accounts, validAcctIds),
    markets: strList(saved.markets),
    symbols: strList(saved.symbols),
    setups: numList(saved.setups, validTagIds),
    tags: numList(saved.tags, validTagIds),
    timeframes: strList(saved.timeframes),
    hourFrom: cleanHour(saved.hourFrom),
    hourTo: cleanHour(saved.hourTo),
    from: dates.from,
    to: dates.to,
    lastN: preset ? 0 : (Number.isInteger(Number(saved.lastN)) && Number(saved.lastN) > 0 ? Number(saved.lastN) : 0),
    preset,
  };
}
