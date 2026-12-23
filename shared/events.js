// MT5 economic calendar parser for SesCompanion's calendar-ledger.json (format v1).
// Pure functions shared by ingestion, regime derivation, UI, and tests.

const numOrNull = v => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const str = v => (v == null ? '' : String(v).trim());

export function parseCalendarJson(text, fallbackServer = '') {
  let obj;
  try { obj = JSON.parse(String(text || '').replace(/^\uFEFF/, '')); } catch { return null; }
  if (!obj || typeof obj !== 'object' || obj.v !== 1 || !Array.isArray(obj.events)) return null;
  const server = str(obj.server || fallbackServer);
  const fromSec = numOrNull(obj.from), toSec = numOrNull(obj.to), genSec = numOrNull(obj.generated);
  const from_utc = fromSec != null ? Math.round(fromSec * 1000) : null;
  const to_utc = toSec != null ? Math.round(toSec * 1000) : null;
  const generated_utc = genSec != null ? Math.round(genSec * 1000) : null;
  const events = [];
  for (const r of obj.events) {
    if (!r || typeof r !== 'object') continue;
    const id = str(r.id);
    const ccy = str(r.ccy).toUpperCase();
    const tSec = numOrNull(r.t);
    const imp = numOrNull(r.imp);
    const mode = numOrNull(r.mode);
    if (!id || !ccy || tSec == null || tSec <= 0 || imp == null || imp < 1 || imp > 3) continue;
    const tInt = Math.round(tSec);
    const event_utc = tInt * 1000;
    events.push({
      event_key: `${server}:${id}:${tInt}`,
      server,
      event_utc,
      ccy,
      country: str(r.country).toUpperCase(),
      name: str(r.name),
      imp: Math.round(imp),
      mode: mode == null ? 0 : Math.round(mode),
      actual: str(r.actual),
      forecast: str(r.forecast),
      previous: str(r.previous),
      revised: str(r.revised),
    });
  }
  return { server, from_utc, to_utc, generated_utc, events };
}

// Merge coverage intervals `[from_utc, to_utc]` (in ms) cleanly.
export function mergeCoverage(existing = [], add = null) {
  const ranges = [...(existing || [])]
    .filter(r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] >= r[0])
    .map(r => [r[0], r[1]]);
  if (add && Number.isFinite(add[0]) && Number.isFinite(add[1]) && add[1] >= add[0]) {
    ranges.push([add[0], add[1]]);
  }
  if (!ranges.length) return [];
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = out[out.length - 1], cur = ranges[i];
    if (cur[0] <= prev[1] + 86400000) prev[1] = Math.max(prev[1], cur[1]);
    else out.push(cur);
  }
  return out;
}

// Does the stored calendar cover timestamp `utcMs`?
// Prefers explicit export coverage ranges; falls back to the min/max span of stored events if ranges are absent.
export function hasCalendarCoverage(utcMs, events = [], coverage = null) {
  if (!Number.isFinite(utcMs)) return false;
  if (Array.isArray(coverage) && coverage.length > 0) {
    return coverage.some(r => Array.isArray(r) && utcMs >= r[0] && utcMs <= r[1]);
  }
  if (!events?.length) return false;
  let min = Infinity, max = -Infinity;
  for (const e of events) {
    if (!Number.isFinite(e?.event_utc)) continue;
    if (e.event_utc < min) min = e.event_utc;
    if (e.event_utc > max) max = e.event_utc;
  }
  return Number.isFinite(min) && utcMs >= min - 86400000 && utcMs <= max + 86400000;
}
