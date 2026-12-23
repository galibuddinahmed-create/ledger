import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCalendarJson, mergeCoverage, hasCalendarCoverage } from '../shared/events.js';
import { Store } from '../electron/db.js';
import { CalendarWatcher } from '../electron/alerts-watch.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(here, 'fixtures', 'calendar-ledger.json');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-events-'));

test('parseCalendarJson parses real SesCompanion calendar fixture', () => {
  const raw = fs.readFileSync(fixturePath, 'utf8');
  const parsed = parseCalendarJson(raw);
  assert.ok(parsed);
  assert.equal(parsed.server, 'FusionMarkets-Demo');
  assert.ok(parsed.events.length > 10);
  assert.ok(parsed.from_utc < parsed.to_utc);
  const first = parsed.events[0];
  assert.equal(typeof first.event_key, 'string');
  assert.equal(first.event_utc % 1000, 0);
  assert.ok(first.event_utc > 1e12); // ms, not seconds
});

test('parseCalendarJson validates version and skips malformed rows', () => {
  assert.equal(parseCalendarJson('not json'), null);
  assert.equal(parseCalendarJson(JSON.stringify({ v: 2, events: [] })), null);
  const parsed = parseCalendarJson(JSON.stringify({
    v: 1,
    server: 'Demo',
    from: 1700000000,
    to: 1700086400,
    events: [
      { id: 1, ccy: 'USD', country: 'US', name: 'NFP', imp: 3, t: 1700040000, mode: 0, actual: '', forecast: '180K', previous: '150K', revised: '' },
      { id: 2, ccy: '', name: 'Bad', imp: 3, t: 1700040000 },
      { id: 3, ccy: 'EUR', name: 'BadImp', imp: 0, t: 1700040000 },
      { id: 4, ccy: 'EUR', name: 'BadTime', imp: 2, t: 0 },
      null,
    ],
  }));
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].event_key, 'Demo:1:1700040000');
});

test('Store upserts events idempotently and updates when actual arrives later', () => {
  const dir = tmpDir();
  let store;
  try {
    store = new Store(dir);
    const e1 = [{ event_key: 'Demo:1:1700040000', server: 'Demo', event_utc: 1700040000000, ccy: 'USD', country: 'US', name: 'NFP', imp: 3, mode: 0, actual: '', forecast: '180K', previous: '150K', revised: '' }];
    assert.equal(store.upsertEvents(e1, [1700000000000, 1700086400000]), 1);
    assert.equal(store.upsertEvents(e1, [1700000000000, 1700086400000]), 0);
    const e2 = [{ ...e1[0], actual: '205K', revised: '160K' }];
    assert.equal(store.upsertEvents(e2, [1700000000000, 1700086400000]), 1);
    const rows = store.listEvents();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actual, '205K');
    assert.equal(rows[0].revised, '160K');
    assert.equal(store.calendarCoverage().length, 1);
    assert.ok(hasCalendarCoverage(1700040000000, rows, store.calendarCoverage()));
    assert.equal(hasCalendarCoverage(1600000000000, rows, store.calendarCoverage()), false);
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeCoverage merges adjacent/overlapping windows', () => {
  const m = mergeCoverage([[100, 200], [500, 600]], [200 + 3600000, 500]);
  assert.deepEqual(m, [[100, 600]]);
});

test('CalendarWatcher reads calendar-ledger.json with BOM support', () => {
  const dir = tmpDir();
  const dataDir = path.join(dir, 'data');
  const calDir = path.join(dir, 'SesCompanion');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(calDir, { recursive: true });
  const raw = '\uFEFF' + fs.readFileSync(fixturePath, 'utf8');
  fs.writeFileSync(path.join(calDir, 'calendar-ledger.json'), raw, 'utf8');
  let store, w;
  try {
    store = new Store(dataDir);
    w = new CalendarWatcher({ dir: calDir, store });
    w.poll();
    assert.ok(store.listEvents().length > 10);
    assert.ok(store.calendarCoverage().length === 1);
  } finally {
    w?.stop();
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
