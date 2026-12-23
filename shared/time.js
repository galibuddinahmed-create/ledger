// Broker server time -> UTC. Most MT5 brokers (Fusion Markets, FundingPips, FundedNext) run
// "New York close" server time: GMT+2 in winter and GMT+3 in summer, switching on US DST dates,
// which is the same as New York time + 7 hours.

function tzOffsetMs(utcMs, timeZone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

export function zonedToUtc(fieldsMs, timeZone) {
  // fieldsMs: the wall-clock time encoded as if it were UTC
  let guess = fieldsMs - tzOffsetMs(fieldsMs, timeZone);
  const off2 = tzOffsetMs(guess, timeZone);
  return fieldsMs - off2;
}

// Parses "2024.05.01 10:15:30" (MT5) or "2024-05-01 10:15:30" / ISO. Returns wall-clock ms as if UTC.
export function parseWallClock(s) {
  if (s == null) return null;
  if (s instanceof Date) return Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate(), s.getUTCHours(), s.getUTCMinutes(), s.getUTCSeconds());
  const m = String(s).trim().match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?)?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), m[7] ? +String(m[7]).padEnd(3, '0').slice(0, 3) : 0);
}

const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

// mode: 'nyclose' | 'utc' | 'fixed:<minutes>'
export function serverToUtc(s, mode = 'nyclose') {
  if (typeof s === 'string' && ISO_TZ_RE.test(s.trim())) {
    const parsed = Date.parse(s.trim().replace(' ', 'T'));
    if (Number.isFinite(parsed)) return parsed;
  }
  const wall = parseWallClock(s);
  if (wall == null) return null;
  if (mode === 'utc') return wall;
  if (mode.startsWith('fixed:')) return wall - Number(mode.slice(6)) * 60000;
  return zonedToUtc(wall - 7 * 3600000, 'America/New_York');
}
