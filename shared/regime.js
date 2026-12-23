// Frozen regime & trade-context labels (spec: 2026-12-23 — do not change after January sample starts).
// Pure functions over (idea, events, alerts). Derived at read time; never stored on trades.
// `unknown` is a real value: missing calendar coverage yields `unknown`, never `clear`.
import { normalizeSymbol } from './symbols.js';
import { hasCalendarCoverage } from './events.js';
import { matchedSesAlertForIdea } from './coils.js';

export const REGIME_DEFINITION_FROZEN = '2026-12-23';
export const PRE_EVENT_MIN = 30;            // entry 0 < event_utc - open <= 30m -> pre-event
export const POST_EVENT_MIN = 60;           // entry 0 <= open - event_utc <= 60m -> post-event
export const CB_WEEK_MIN_DECISIONS = 3;     // >= 3 central-bank rate decisions in London Mon-Sun week
export const BURST_WINDOW_MIN = 60;         // SES alerts in [open-60m, open)
export const BURST_MIN_ALERTS = 5;          // >= 5 alerts in the burst window
export const BURST_QUIET_MIN = 120;         // quiet stretch before the burst window: [open-180m, open-60m)
export const BURST_QUIET_MAX_ALERTS = 1;    // <= 1 alert in the quiet stretch

export const SES_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'SGD', 'MXN']);
const CB_NAME_RE = /rate decision|interest rate|monetary policy/i;
const HOLIDAY_RE = /holiday|bank holiday|day off|market closed|good friday|christmas|new year|thanksgiving|independence day|labor day|memorial day|juneteenth|presidents|martin luther king|veterans|easter monday|boxing day/i;

// Fallback UK / US market holiday dates (London YYYY-MM-DD) used only when no all-day calendar holiday data covers the year.
export const FALLBACK_HOLIDAYS = {
  // 2025
  '2025-01-01': 'New Year’s Day', '2025-01-20': 'MLK Day (US)', '2025-02-17': 'Presidents’ Day (US)',
  '2025-04-18': 'Good Friday', '2025-04-21': 'Easter Monday (UK)', '2025-05-05': 'Early May Bank Holiday (UK)',
  '2025-05-26': 'Spring Bank Holiday / Memorial Day', '2025-06-19': 'Juneteenth (US)', '2025-07-04': 'Independence Day (US)',
  '2025-08-25': 'Summer Bank Holiday (UK)', '2025-09-01': 'Labor Day (US)', '2025-11-27': 'Thanksgiving (US)',
  '2025-12-25': 'Christmas Day', '2025-12-26': 'Boxing Day (UK)',
  // 2026
  '2026-01-01': 'New Year’s Day', '2026-01-19': 'MLK Day (US)', '2026-02-16': 'Presidents’ Day (US)',
  '2026-04-03': 'Good Friday', '2026-04-06': 'Easter Monday (UK)', '2026-05-04': 'Early May Bank Holiday (UK)',
  '2026-05-25': 'Spring Bank Holiday / Memorial Day', '2026-06-19': 'Juneteenth (US)', '2026-07-03': 'Independence Day observed (US)',
  '2026-08-31': 'Summer Bank Holiday (UK)', '2026-09-07': 'Labor Day (US)', '2026-11-26': 'Thanksgiving (US)',
  '2026-12-25': 'Christmas Day', '2026-12-28': 'Boxing Day observed (UK)',
  // 2027
  '2027-01-01': 'New Year’s Day', '2027-01-18': 'MLK Day (US)', '2027-02-15': 'Presidents’ Day (US)',
  '2027-03-26': 'Good Friday', '2027-03-29': 'Easter Monday (UK)', '2027-05-03': 'Early May Bank Holiday (UK)',
  '2027-05-31': 'Spring Bank Holiday / Memorial Day', '2027-06-18': 'Juneteenth observed (US)', '2027-07-05': 'Independence Day observed (US)',
  '2027-08-30': 'Summer Bank Holiday (UK)', '2027-09-06': 'Labor Day (US)', '2027-11-25': 'Thanksgiving (US)',
  '2027-12-27': 'Christmas observed (UK)', '2027-12-28': 'Boxing Day observed (UK)',
};

const londonFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function londonDateKey(utcMs) {
  if (!Number.isFinite(utcMs)) return null;
  const p = Object.fromEntries(londonFmt.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export function londonWeekKey(utcMs) {
  const dk = londonDateKey(utcMs);
  if (!dk) return null;
  const d = new Date(dk + 'T12:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7; // Mon = 0 .. Sun = 6
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

// Currencies implied by a normalised instrument symbol (e.g. EURUSD -> ['EUR','USD'], XAUUSD -> ['XAU','USD'], US500 -> ['USD']).
const INDEX_CCY = { US30: 'USD', NAS100: 'USD', US500: 'USD', US2000: 'USD', USOIL: 'USD', UKOIL: 'GBP', NATGAS: 'USD', GER40: 'EUR', EU50: 'EUR', FRA40: 'EUR', UK100: 'GBP', JP225: 'JPY', AUS200: 'AUD', HK50: 'HKD' };
export function symbolCurrencies(symbol) {
  const s = normalizeSymbol(symbol);
  if (!s) return [];
  if (INDEX_CCY[s]) return [INDEX_CCY[s]];
  if (s.length === 6) {
    const a = s.slice(0, 3), b = s.slice(3, 6);
    const out = [];
    if (SES_CURRENCIES.has(a)) out.push(a);
    if (SES_CURRENCIES.has(b) && b !== a) out.push(b);
    return out;
  }
  return [];
}

const isCbDecision = e => e?.imp === 3 && e?.mode === 0 && SES_CURRENCIES.has(String(e.ccy || '').toUpperCase()) && CB_NAME_RE.test(e.name || '');

export function cbWeekCounts(events = []) {
  const byWeek = new Map();
  const seen = new Set();
  for (const e of events || []) {
    if (!isCbDecision(e) || !Number.isFinite(e.event_utc)) continue;
    const wk = londonWeekKey(e.event_utc);
    if (!wk) continue;
    // Deduplicate identical event occurrences (same currency + date + name)
    const dedup = `${wk}:${e.ccy}:${londonDateKey(e.event_utc)}:${e.name}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    byWeek.set(wk, (byWeek.get(wk) || 0) + 1);
  }
  return byWeek;
}

export function calendarHolidays(events = []) {
  const map = new Map();
  for (const e of events || []) {
    if (e?.mode !== 1 || !Number.isFinite(e.event_utc)) continue;
    const ccy = String(e.ccy || '').toUpperCase();
    const country = String(e.country || '').toUpperCase();
    const isUkUs = ccy === 'USD' || ccy === 'GBP' || country === 'US' || country === 'GB' || country === 'UK';
    if (!isUkUs || !HOLIDAY_RE.test(e.name || '')) continue;
    const dk = londonDateKey(e.event_utc);
    if (dk && !map.has(dk)) map.set(dk, e.name);
  }
  return map;
}

// ---------- context buckets (section 5) ----------
export function decisionLatencyBucket(min) {
  if (!Number.isFinite(min) || min < 0) return 'unknown';
  if (min < 2) return '<2';
  if (min < 5) return '2-5';
  if (min < 15) return '5-15';
  return '15+';
}

export function alertsBeforeBucket(n) {
  if (!Number.isFinite(n) || n < 0) return 'unknown';
  if (n === 0) return '0';
  if (n <= 4) return '1-4';
  if (n <= 9) return '5-9';
  return '10+';
}

export function pdhRoomBucket(roomR) {
  if (!Number.isFinite(roomR)) return 'unknown';
  if (roomR < 0) return '2+'; // already closed beyond yesterday H/L (unrestricted room)
  if (roomR < 1) return '<1';
  if (roomR < 1.5) return '1-1.5';
  if (roomR < 2) return '1.5-2';
  return '2+';
}

export function stochBucket(v) {
  if (!Number.isFinite(v)) return 'unknown';
  if (v < 20) return '<20';
  if (v < 40) return '20-40';
  if (v < 60) return '40-60';
  if (v < 80) return '60-80';
  return '80+';
}

export function closePctBucket(v) {
  if (!Number.isFinite(v)) return 'unknown';
  if (v < 50) return '<50';
  if (v < 75) return '50-75';
  if (v < 90) return '75-90';
  return '90+';
}

const normDir = d => {
  const v = String(d || '').trim().toLowerCase();
  if (v === 'long' || v === 'buy') return 1;
  if (v === 'short' || v === 'sell') return -1;
  return 0;
};

// Build reusable index maps once when labeling a list of ideas.
export function buildRegimeIndex(events = [], alerts = []) {
  const calEvents = (events || []).filter(e => Number.isFinite(e?.event_utc));
  const sesAlerts = (alerts || []).filter(a => (!a?.scanner || a.scanner === 'ses') && Number.isFinite(a?.alert_utc));
  const cbWeeks = cbWeekCounts(calEvents);
  const calHols = calendarHolidays(calEvents);
  const hiEvents = calEvents.filter(e => e.imp === 3 && e.mode === 0);
  const alertsByDay = new Map();
  for (const a of sesAlerts) {
    const dk = londonDateKey(a.alert_utc);
    if (!dk) continue;
    let arr = alertsByDay.get(dk);
    if (!arr) { arr = []; alertsByDay.set(dk, arr); }
    arr.push(a.alert_utc);
  }
  return { events: calEvents, hiEvents, cbWeeks, calHols, sesAlerts, alertsByDay };
}

export function tradeRegimeLabels(idea, {
  events = [], alerts = [], coverage = null, matchedAlert = undefined, index = null,
} = {}) {
  const open = idea?.open_time;
  const sym = normalizeSymbol(idea?.symbol_norm || idea?.symbol || '');
  const idx = index || buildRegimeIndex(events, alerts);
  const covered = hasCalendarCoverage(open, idx.events, coverage);

  // 1. eventProximity (high-impact timed events in either traded currency)
  const ccys = new Set(symbolCurrencies(sym));
  let eventProximity = covered ? 'clear' : 'unknown';
  let eventName = null, eventDeltaMin = null;
  if (Number.isFinite(open) && ccys.size > 0) {
    let bestAbs = Infinity, bestEv = null, bestDelta = null;
    for (const e of idx.hiEvents) {
      if (!ccys.has(String(e.ccy || '').toUpperCase())) continue;
      const deltaMin = (e.event_utc - open) / 60000;
      const inPre = deltaMin > 0 && deltaMin <= PRE_EVENT_MIN;
      const inPost = deltaMin <= 0 && -deltaMin <= POST_EVENT_MIN;
      if (!inPre && !inPost) continue;
      const ad = Math.abs(deltaMin);
      if (ad < bestAbs) { bestAbs = ad; bestEv = e; bestDelta = deltaMin; }
    }
    if (bestEv) {
      eventProximity = bestDelta > 0 ? 'pre-event' : 'post-event';
      eventName = `${bestEv.name} (${bestEv.ccy})`;
      eventDeltaMin = bestDelta;
    }
  }

  // 2. cbWeek (Mon-Sun London week with >= 3 central-bank rate decisions)
  const wk = londonWeekKey(open);
  const cbCount = wk ? (idx.cbWeeks.get(wk) || 0) : 0;
  const cbWeek = covered ? cbCount >= CB_WEEK_MIN_DECISIONS : null;

  // 3. holiday (prefer calendar all-day holiday events, fall back to hardcoded table only when calendar lacks them)
  const dk = londonDateKey(open);
  let holiday = null, holidayName = null, holidaySource = 'none';
  if (dk) {
    if (idx.calHols.has(dk)) {
      holiday = true;
      holidayName = idx.calHols.get(dk);
      holidaySource = 'calendar';
    } else if (idx.calHols.size > 0 && covered) {
      holiday = false;
      holidaySource = 'calendar';
    } else if (Object.hasOwn(FALLBACK_HOLIDAYS, dk)) {
      holiday = true;
      holidayName = FALLBACK_HOLIDAYS[dk];
      holidaySource = 'fallback';
    } else {
      holiday = false;
      holidaySource = 'fallback';
    }
  }

  // 4. alertBurst (SES alerts in [open-60m, open) >= 5 after [open-180m, open-60m) with <= 1)
  let recent = 0, quiet = 0;
  if (Number.isFinite(open)) {
    const burstStart = open - BURST_WINDOW_MIN * 60000;
    const quietStart = burstStart - BURST_QUIET_MIN * 60000;
    for (const a of idx.sesAlerts) {
      if (a.alert_utc >= open) continue;
      if (a.alert_utc >= burstStart) recent++;
      else if (a.alert_utc >= quietStart) quiet++;
    }
  }
  const alertBurst = {
    active: recent >= BURST_MIN_ALERTS && quiet <= BURST_QUIET_MAX_ALERTS,
    recent,
    quiet,
  };

  // 5. alertsTodayBefore (SES alerts on the same London date strictly before entry)
  let alertsTodayBefore = 0;
  if (dk && Number.isFinite(open)) {
    const arr = idx.alertsByDay.get(dk) || [];
    for (const t of arr) if (t < open) alertsTodayBefore++;
  }

  // 6. Free trade-context labels from matched SES alert (section 5)
  const alert = matchedAlert === undefined ? matchedSesAlertForIdea(idea, idx.sesAlerts) : matchedAlert;
  const dir = normDir(idea?.direction);
  const csm = alert?.csm;
  const csmAligned = Number.isFinite(csm) && csm !== 0 && dir !== 0 ? (csm * dir > 0) : null;
  const decisionLatencyMin = alert && Number.isFinite(alert.alert_utc) && Number.isFinite(open)
    ? Math.max(0, (open - alert.alert_utc) / 60000) : null;
  const pdhRoomR = Number.isFinite(alert?.pdh_room_r) ? alert.pdh_room_r : null;

  return {
    eventProximity,
    eventName,
    eventDeltaMin,
    cbWeek,
    cbWeekCount: cbCount,
    holiday,
    holidayName,
    holidaySource,
    alertBurst,
    alertsTodayBefore,
    alertsTodayBucket: alertsBeforeBucket(alertsTodayBefore),
    tf: alert?.tf || idea?.timeframe || null,
    csmAligned,
    decisionLatencyMin,
    decisionLatencyBucket: decisionLatencyBucket(decisionLatencyMin),
    stochBucket: stochBucket(alert?.stoch),
    closePctBucket: closePctBucket(alert?.close_pct),
    pdhRoomR,
    pdhRoomBucket: pdhRoomBucket(pdhRoomR),
    matchedAlertId: alert?.alert_id || null,
  };
}

export function regimeLabelsForIdeas(ideas = [], { events = [], alerts = [], coverage = null } = {}) {
  const index = buildRegimeIndex(events, alerts);
  const out = new Map();
  for (const idea of ideas) out.set(idea.key, tradeRegimeLabels(idea, { index, coverage }));
  return out;
}

// Per-London-day CB week / holiday flags for calendar markers.
export function regimeDayInfo(dateKey, events = [], coverage = null, index = null) {
  if (!dateKey) return { cbWeek: false, cbWeekCount: 0, holiday: false, holidayName: null };
  const idx = index || buildRegimeIndex(events, []);
  const noonUtc = Date.parse(dateKey + 'T12:00:00Z');
  const wk = londonWeekKey(noonUtc);
  const cbCount = wk ? (idx.cbWeeks.get(wk) || 0) : 0;
  const covered = hasCalendarCoverage(noonUtc, idx.events, coverage);
  let holiday = false, holidayName = null;
  if (idx.calHols.has(dateKey)) { holiday = true; holidayName = idx.calHols.get(dateKey); }
  else if (!(idx.calHols.size > 0 && covered) && Object.hasOwn(FALLBACK_HOLIDAYS, dateKey)) {
    holiday = true; holidayName = FALLBACK_HOLIDAYS[dateKey];
  }
  return { cbWeek: cbCount >= CB_WEEK_MIN_DECISIONS, cbWeekCount: cbCount, holiday, holidayName };
}
