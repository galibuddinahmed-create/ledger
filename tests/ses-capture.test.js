import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Store } from '../electron/db.js';
import { startCaptures } from '../electron/ses-capture.js';
import { captureCandidates, parseCaptureName, sesSetups } from '../shared/ses-capture.js';

const BASE = Date.UTC(2026, 0, 1, 12);
const MINUTE = 60000;
const png = value => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, value]);
const alert = (id, time = BASE, extra = {}) => ({
  alert_id: id, alert_utc: time, scanner: 'ses', server: 'test', pair: 'UK100', symbol: 'UK100', tf: 'M12',
  side: 'BUY', ...extra,
});

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-capture-'));
  const dir = path.join(root, 'captures');
  const store = new Store(path.join(root, 'journal'));
  const gallery = path.join(store.dataDir, 'screenshots');
  fs.mkdirSync(dir);
  let service;
  t.after(() => {
    service?.stop();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function start(overrides = {}) {
    service?.stop();
    service = startCaptures({ store, dir, isImage: bytes => bytes.length === 9, settleMs: 0, ...options, ...overrides });
    return service;
  }
  function put(value, time = BASE + MINUTE, name = 'UK100M12.png') {
    const file = path.join(dir, name);
    fs.writeFileSync(file, Buffer.isBuffer(value) ? value : png(value));
    fs.utimesSync(file, time / 1000, time / 1000);
    return file;
  }
  const shots = () => store.all('SELECT alert_id,file,created_at FROM alert_screenshots ORDER BY created_at,id')
    .map(row => ({ ...row }));
  return { gallery, store, start, put, shots };
}

test('filename and window match scanner, normalized symbol and timeframe on any alert in a setup', () => {
  assert.deepEqual(parseCaptureName('UK100M12.png'), { symbol: 'UK100', tf: 'M12' });
  assert.deepEqual(parseCaptureName('US2000M6.png'), { symbol: 'US2000', tf: 'M6' });
  assert.deepEqual(parseCaptureName('ftse100.rawm12.PNG'), { symbol: 'UK100', tf: 'M12' });
  assert.equal(parseCaptureName('../UK100M12.png'), null);
  assert.equal(parseCaptureName('UK100 personal notes M12.png'), null);
  assert.equal(parseCaptureName('Screenshot (1) M12.png'), null);
  assert.equal(parseCaptureName('UK100M21.png'), null);
  const setups = sesSetups([
    alert('first', BASE - MINUTE, { tf: 'M6' }),
    alert('second', BASE, { tf: 'm12', symbol: 'FTSE100' }),
    alert('other', BASE, { scanner: 'other', side: 'SELL' }),
  ]);
  const at = time => captureCandidates(setups, { symbol: 'UK100', tf: 'M12', time }).map(s => s.key);
  assert.deepEqual(at(BASE - 1), []);
  assert.deepEqual(at(BASE), ['first']);
  assert.deepEqual(at(BASE + 5 * MINUTE), ['first']);
  assert.deepEqual(at(BASE + 5 * MINUTE + 1), []);
});

test('baseline, delayed alert, unreadable capture, chronology, dedupe and restart', t => {
  const f = fixture(t);
  f.put(1);
  let service = f.start();
  f.store.upsertAlerts([alert('first', BASE - MINUTE, { tf: 'M6' })]);
  service.scan();
  assert.deepEqual(fs.readdirSync(f.gallery), []);
  f.put(Buffer.from('partial'));
  service.scan();
  assert.deepEqual(fs.readdirSync(f.gallery), []);
  f.put(2, BASE + 2 * MINUTE);
  service.scan();
  assert.deepEqual(fs.readdirSync(f.gallery), []);
  f.store.upsertAlerts([alert('second')]);
  service.scan();
  assert.equal(f.shots()[0].alert_id, 'first');
  f.put(2, BASE + 3 * MINUTE);
  service.scan();
  assert.equal(f.shots().length, 1);
  service.stop();
  f.put(3, BASE + MINUTE);
  service = f.start();
  assert.equal(f.shots().length, 2);
  assert.equal(fs.readdirSync(f.gallery).length, 2);
  assert.deepEqual(f.shots().map(row => row.created_at), [BASE + MINUTE, BASE + 2 * MINUTE]);
  service.scan();
  assert.equal(f.shots().length, 2);
});

test('ambiguous captures persist for review and dismiss leaves the source intact', t => {
  const f = fixture(t);
  f.store.upsertAlerts([alert('buy'), alert('sell', BASE, { side: 'SELL' })]);
  let service = f.start();
  const source = f.put(1);
  service.scan();
  assert.equal(f.shots().length, 0);
  const [item] = service.pending();
  assert.deepEqual(item.candidates.map(candidate => candidate.id), ['buy', 'sell']);
  assert.equal(item.symbol, 'UK100');
  service = f.start();
  assert.equal(service.resolve(item.id, 'unrelated'), false);
  assert.equal(service.resolve(item.id, 'sell'), true);
  assert.equal(f.shots()[0].alert_id, 'sell');
  f.put(2, BASE + 2 * MINUTE);
  service.scan();
  assert.equal(service.resolve(service.pending()[0].id, null), true);
  assert.equal(service.pending().length, 0);
  assert.equal(fs.readdirSync(f.gallery).length, 1);
  assert.ok(fs.existsSync(source));
});

test('cleanup follows a manual linked decision and persists retries while checking the gallery copy', async t => {
  const attempts = [];
  const f = fixture(t, { removeOriginal: async source => { attempts.push(source); return 'retry'; } });
  f.store.upsertAlerts([alert('first', BASE - MINUTE, { tf: 'M6' }), alert('second')]);
  let service = f.start();
  f.put(1);
  service.scan();
  await service.retryCleanup();
  assert.deepEqual(attempts, []);
  await service.decision({ alertIds: ['unrelated'] });
  assert.deepEqual(attempts, []);
  await service.decision({ alertIds: ['second'] });
  assert.equal(attempts.length, 1);
  assert.match(attempts[0].dev, /^\d+$/);
  assert.match(attempts[0].ino, /^\d+$/);
  assert.equal(attempts[0].mtimeMs, BASE + MINUTE);
  const saved = path.join(f.gallery, f.shots()[0].file);
  fs.writeFileSync(saved, png(9));
  service = f.start({ removeOriginal: async source => { attempts.push(source); return 'changed'; } });
  await service.retryCleanup();
  assert.equal(attempts.length, 1);
  fs.writeFileSync(saved, png(1));
  await service.retryCleanup();
  assert.equal(attempts.length, 2);
  await service.retryCleanup();
  assert.equal(attempts.length, 2);
});

test('the filesystem watcher settles a new capture, and entry decisions use linked trade IDs', async t => {
  const removals = [];
  const f = fixture(t, { settleMs: 25, removeOriginal: async source => { removals.push(source); return 'deleted'; } });
  f.store.upsertAlerts([alert('first')]);
  const account = f.store.run("INSERT INTO accounts(login,server,created_at) VALUES('1','test',?)", [BASE]).lastInsertRowid;
  const addTrade = (positionId, direction) => f.store.insertTrade({
    account_id: Number(account), position_id: positionId, symbol: 'UK100', symbol_norm: 'UK100',
    direction, source: 'test', status: 'open', open_time: BASE + MINUTE,
  });
  const unrelated = addTrade('1', 'short');
  const linked = addTrade('2', 'long');
  const signal = Promise.withResolvers();
  const service = f.start({ onChange: signal.resolve });
  const timeout = setTimeout(() => signal.reject(new Error('No filesystem notification')), 2500);
  t.after(() => clearTimeout(timeout));
  f.put(1);
  await signal.promise;
  assert.equal(f.shots().length, 1);
  await service.decision({ tradeIds: [unrelated] });
  assert.equal(removals.length, 0);
  await service.decision({ tradeIds: [linked] });
  assert.equal(removals.length, 1);
});
