// Integrity guard for archiving trades.
// Archiving hides a trade from every statistic, equity curve, sizing calculation and AI report, so
// it must never be a casual one-click action. Both the Settings UI and Ingestor.editTrade enforce
// these checks so losing trades or mistakes cannot be quietly swept out of the journal.
import { dayKey } from './decisions.js';

export const ARCHIVE_MIN_REASON_LEN = 20;
export const ARCHIVE_COOLDOWN_SEC = 10;

export const ARCHIVE_CATEGORIES = [
  { id: 'retired_strategy', label: 'Retired / different strategy' },
  { id: 'data_error', label: 'Broker / import duplicate or data error' },
  { id: 'accidental_test', label: 'Accidental order / non-strategy test' },
];

const CATEGORY_MAP = new Map(ARCHIVE_CATEGORIES.map(c => [c.id, c.label]));

// Exact phrase the user must type to archive a specific trade: e.g. "ARCHIVE EURUSD 2026-12-30".
export function archiveConfirmPhrase(trade) {
  const sym = String(trade?.symbol_norm || trade?.symbol || '').trim().toUpperCase();
  const day = trade?.day || (trade?.open_time ? dayKey(trade.open_time) : '');
  return `ARCHIVE ${sym}${day ? ' ' + day : ''}`.trim();
}

// Validate all integrity-guard gates before archiving a trade.
export function validateArchiveRequest(trade, guard, { now = Date.now() } = {}) {
  if (!guard || typeof guard !== 'object') {
    return { ok: false, error: 'Archiving a trade requires completing the integrity check in Settings.' };
  }
  const catLabel = CATEGORY_MAP.get(guard.category);
  if (!catLabel) {
    return { ok: false, error: 'Choose a valid non-performance reason category before archiving.' };
  }
  const reason = String(guard.reason || '').trim();
  if (reason.length < ARCHIVE_MIN_REASON_LEN) {
    return { ok: false, error: `Write at least ${ARCHIVE_MIN_REASON_LEN} characters explaining why this trade should be archived.` };
  }
  if (guard.acknowledgedLoss !== true || guard.acknowledgedRisk !== true) {
    return { ok: false, error: 'Confirm both integrity acknowledgements before archiving.' };
  }
  const expected = archiveConfirmPhrase(trade);
  if (String(guard.confirmPhrase || '').trim() !== expected) {
    return { ok: false, error: `Confirmation phrase must exactly match "${expected}".` };
  }
  const stamp = `[Archived ${dayKey(now)} · ${catLabel}]: ${reason}`;
  return { ok: true, stamp, categoryLabel: catLabel, reason };
}

// Extract the newest [Archived ...]: ... line from exit_notes, if present.
export function extractArchiveNote(exitNotes) {
  if (!exitNotes) return '';
  const lines = String(exitNotes).split(/\r?\n/).filter(l => /^\[Archived\b/.test(l.trim()));
  return lines.length ? lines[lines.length - 1].trim() : '';
}
