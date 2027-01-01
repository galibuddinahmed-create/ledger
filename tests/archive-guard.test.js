import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import {
  ARCHIVE_MIN_REASON_LEN, archiveConfirmPhrase, extractArchiveNote, validateArchiveRequest,
} from '../shared/archive-guard.js';

const T0 = Date.UTC(2026, 11, 30, 10, 0);

test('archive guard rejects incomplete friction gates and accepts a complete request', () => {
  const trade = { symbol_norm: 'EURUSD', open_time: T0 };
  const phrase = archiveConfirmPhrase(trade);
  assert.match(phrase, /^ARCHIVE EURUSD 2026-12-\d{2}$/);

  const valid = {
    category: 'accidental_test',
    reason: 'Accidental order placed while testing hotkeys on demo.',
    acknowledgedLoss: true,
    acknowledgedRisk: true,
    confirmPhrase: phrase,
  };

  assert.equal(validateArchiveRequest(trade, null).ok, false, 'missing guard rejected');
  assert.equal(validateArchiveRequest(trade, { ...valid, category: 'bad_loss' }).ok, false, 'unknown category rejected');
  assert.equal(validateArchiveRequest(trade, { ...valid, reason: 'too short' }).ok, false, `under ${ARCHIVE_MIN_REASON_LEN} chars rejected`);
  assert.equal(validateArchiveRequest(trade, { ...valid, acknowledgedLoss: false }).ok, false, 'unchecked loss ack rejected');
  assert.equal(validateArchiveRequest(trade, { ...valid, acknowledgedRisk: false }).ok, false, 'unchecked risk ack rejected');
  assert.equal(validateArchiveRequest(trade, { ...valid, confirmPhrase: phrase.toLowerCase() }).ok, false, 'wrong-case phrase rejected');

  const ok = validateArchiveRequest(trade, valid, { now: Date.UTC(2026, 11, 31, 12, 0) });
  assert.equal(ok.ok, true);
  assert.match(ok.stamp, /^\[Archived 2026-12-31 · Accidental order \/ non-strategy test\]: Accidental order placed/);
  assert.equal(extractArchiveNote(`Exit as planned.\n${ok.stamp}`), ok.stamp);
});

test('Ingestor.editTrade mechanically blocks casual archiving, logs audit stamp across sibling fills, and allows unarchiving', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-arch-guard-'));
  const store = new Store(dir);
  const ing = new Ingestor(store);
  const a1 = { login: '10000001', server: 'S1', company: 'Broker A', currency: 'USD', balance: 10000 };
  const a2 = { login: '10000002', server: 'S2', company: 'Broker B', currency: 'USD', balance: 10000 };
  const base = { symbol: 'EURUSD', direction: 'long', volume: 1, open_time: T0, entry_price: 1.1, sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001 };
  const t1 = ing.handle({ type: 'open', account: a1, position: { ...base, id: '101' } });
  const t2 = ing.handle({ type: 'open', account: a2, position: { ...base, id: '102', open_time: T0 + 2000 } });
  ing.handle({ type: 'close', account: a1, position: { ...base, id: '101', close_time: T0 + 3600000, exit_price: 1.099, gross_profit: -100, commission: -5, swap: 0, fee: 0, exit_reason: 'sl' } });
  ing.handle({ type: 'close', account: a2, position: { ...base, id: '102', open_time: T0 + 2000, close_time: T0 + 3600000, exit_price: 1.099, gross_profit: -100, commission: -5, swap: 0, fee: 0, exit_reason: 'sl' } });
  ing.editTrade(t1.id, { exit_notes: 'Original exit note.' });

  // Casual archive without guard throws and leaves both fills active
  assert.throws(() => ing.editTrade(t1.id, { archived: true }), /integrity check/);
  assert.equal(store.listTrades().every(t => t.archived === 0), true);

  // Archiving with full guard succeeds across both sibling fills and preserves existing exit notes
  const row = store.trade(t1.id);
  const phrase = archiveConfirmPhrase(row);
  ing.editTrade(t1.id, {
    archived: true,
    archiveGuard: {
      category: 'data_error',
      reason: 'Duplicate broker feed record imported twice on reconnect.',
      acknowledgedLoss: true,
      acknowledgedRisk: true,
      confirmPhrase: phrase,
    },
  });
  const after = store.listTrades();
  assert.equal(after.length, 2);
  assert.equal(after.every(t => t.archived === 1), true, 'both fills of the decision are archived');
  for (const x of after) {
    assert.ok(x.exit_notes.includes('Original exit note.'), 'existing exit note preserved');
    assert.match(extractArchiveNote(x.exit_notes), /Broker \/ import duplicate or data error/);
  }
  assert.equal(after.find(t => t.id === t2.id).archived, 1);

  // Unarchiving works cleanly without friction
  ing.editTrade(t1.id, { archived: false });
  assert.equal(store.listTrades().every(t => t.archived === 0), true);
  store.close();
});
