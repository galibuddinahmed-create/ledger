import { scannerIdOf, setupsOf } from './alerts.js';
import { MT5_TIMEFRAMES, normalizeSymbol, timeframeFromComment } from './symbols.js';

export const CAPTURE_WINDOW_MS = 5 * 60000;
const TIMEFRAME_SUFFIX = new RegExp(`^(.+?)((?:${MT5_TIMEFRAMES.join('|')}))\\.png$`, 'i');

export function parseCaptureName(name) {
  if (typeof name !== 'string' || /[\\/:\0]/.test(name)) return null;
  const match = TIMEFRAME_SUFFIX.exec(name);
  // normalizeSymbol deliberately discards text after separators. Exclude
  // descriptive filenames before normalization so a note cannot become a trade.
  if (!match || !/^[#.!$+_-]?[a-z0-9]+(?:[._#+!-][a-z0-9]{0,6})?$/i.test(match[1])) return null;
  const symbol = normalizeSymbol(match[1]);
  return symbol ? { symbol, tf: match[2].toUpperCase() } : null;
}

export function sesSetups(alerts) {
  return setupsOf(alerts.filter(a => scannerIdOf(a) === 'ses'));
}

// A setup qualifies if any one of its alerts fits, even if its first alert was on another timeframe.
export function captureCandidates(setups, { symbol, tf, time }) {
  return setups.filter(setup => setup.alerts.some(alert =>
    (normalizeSymbol(alert.symbol) === symbol || normalizeSymbol(alert.pair) === symbol) &&
    timeframeFromComment(alert.tf) === tf &&
    alert.alert_utc <= time && time - alert.alert_utc <= CAPTURE_WINDOW_MS));
}
