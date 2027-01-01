import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { EMPTY_FILTER, filterActive, serializeFilter, restoreSavedFilter } from '../shared/filter.js';
import { datePreset } from '../shared/sessions.js';

test('saved filter serialises active selections, returns null when empty, and survives Store restarts', () => {
  assert.equal(filterActive(EMPTY_FILTER), false);
  assert.equal(serializeFilter(EMPTY_FILTER), null);

  const custom = {
    ...EMPTY_FILTER,
    accounts: [2, 2],
    markets: ['FX'],
    symbols: ['EURUSD', 'GBPJPY'],
    setups: [3],
    tags: [5, 6],
    timeframes: ['M15', 'H1'],
    hourFrom: '8',
    hourTo: '17',
    from: '2026-11-13',
    to: '',
    lastN: 0,
    preset: '',
  };
  const saved = serializeFilter(custom);
  assert.deepEqual(saved.accounts, [2], 'deduplicated');
  assert.equal(saved.from, '2026-11-13');
  assert.equal(saved.preset, '');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-filter-'));
  const store = new Store(dir);
  store.setSettings({ savedFilter: saved });
  store.close();

  // Reopen database as if Ledger / PC restarted
  const reopened = new Store(dir);
  const restored = restoreSavedFilter(reopened.getSettings().savedFilter, {
    accounts: [{ id: 1 }, { id: 2 }],
    tags: [{ id: 3 }, { id: 5 }, { id: 6 }],
  });
  assert.deepEqual(restored, { ...custom, accounts: [2] });

  // Clearing sets savedFilter back to null
  reopened.setSettings({ savedFilter: serializeFilter(EMPTY_FILTER) });
  assert.equal(reopened.getSettings().savedFilter, null);
  assert.deepEqual(restoreSavedFilter(reopened.getSettings().savedFilter), EMPTY_FILTER);
  reopened.close();
});

test('relative date presets (e.g. This month, 3M) stay fresh across month boundaries while custom dates stay exact', () => {
  const dec15 = new Date(2026, 11, 15, 12, 0).getTime();
  const jan02 = new Date(2027, 0, 2, 12, 0).getTime();

  const monthSaved = serializeFilter({ ...EMPTY_FILTER, ...datePreset('month', dec15), preset: 'month' });
  assert.equal(monthSaved.from, '2026-12-01');
  const restoredInJan = restoreSavedFilter(monthSaved, { now: jan02 });
  assert.equal(restoredInJan.preset, 'month');
  assert.equal(restoredInJan.from, '2027-01-01', 'This month rolls forward into January');
  assert.equal(restoredInJan.to, '');

  const customSaved = serializeFilter({ ...EMPTY_FILTER, from: '2026-11-13', to: '2026-12-31', preset: '' });
  const restoredCustom = restoreSavedFilter(customSaved, { now: jan02 });
  assert.equal(restoredCustom.from, '2026-11-13', 'custom From date stays exact');
  assert.equal(restoredCustom.to, '2026-12-31', 'custom To date stays exact');
});

test('restoreSavedFilter prunes deleted account/tag IDs and ignores corrupted values safely', () => {
  const restored = restoreSavedFilter({
    accounts: [1, 999, 'bad'],
    setups: [3, 888],
    tags: [5, 777],
    markets: ['FX', 123],
    hourFrom: '99',
    hourTo: '16',
    from: 'not-a-date',
    to: '2026-12-31',
    lastN: 50,
    preset: 'bogus',
  }, {
    accounts: [{ id: 1 }, { id: 2 }],
    tags: [{ id: 3 }, { id: 5 }],
  });
  assert.deepEqual(restored.accounts, [1]);
  assert.deepEqual(restored.setups, [3]);
  assert.deepEqual(restored.tags, [5]);
  assert.deepEqual(restored.markets, ['FX']);
  assert.equal(restored.hourFrom, '');
  assert.equal(restored.hourTo, '16');
  assert.equal(restored.from, '');
  assert.equal(restored.to, '2026-12-31');
  assert.equal(restored.lastN, 50);
  assert.equal(restored.preset, '');
  assert.deepEqual(restoreSavedFilter('corrupt'), EMPTY_FILTER);
});
