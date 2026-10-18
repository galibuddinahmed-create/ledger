import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { findTerminals, installBridge } from '../electron/ea-install.js';
import { parseRunning, terminalStatus, GRACE_MS, STALE_MS } from '../electron/mt5-watch.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-bridge-'));
const HASH = '0123456789ABCDEF0123456789ABCDEF';
const acct = { login: '10000001', server: 'Demo-Server', company: 'Test Broker', currency: 'USD', balance: 10000 };

test('a heartbeat counts from when the bridge wrote it, not when Ledger read it', () => {
  const store = new Store(tmp());
  const ing = new Ingestor(store);
  const old = Date.now() - 3 * 86400000;
  ing.handle({ v: 1, type: 'heartbeat', ea: '2.0', sent: old, terminal: `${HASH}_10000001`, account: acct });
  assert.equal(store.listTerminals()[0].last_seen, old, 'an old heartbeat file read at start-up is not "connected"');
  const fresh = Date.now() - 5000;
  ing.handle({ v: 1, type: 'heartbeat', ea: '2.0', sent: fresh, terminal: `${HASH}_10000001`, account: acct });
  ing.handle({ v: 1, type: 'heartbeat', ea: '1.1', sent: old, terminal: `${HASH}_10000001`, account: acct });
  assert.equal(store.listTerminals()[0].last_seen, fresh, 'an older heartbeat never moves last_seen back');
  ing.handle({ v: 1, type: 'heartbeat', ea: '2.0', sent: Date.now() + 3600000, terminal: `${HASH}_10000001`, account: acct });
  assert.ok(store.listTerminals()[0].last_seen <= Date.now(), 'a clock ahead of this PC is capped at now');
});

test('running terminals are parsed from the process list', () => {
  const out = 'C:\\Program Files\\Fusion Markets MetaTrader 5\\terminal64.exe|2026-10-17T08:00:00.0000000Z\r\n\r\n|\r\n';
  assert.deepEqual(parseRunning(out), [{ dir: 'C:\\Program Files\\Fusion Markets MetaTrader 5', started: Date.parse('2026-10-17T08:00:00Z') }]);
});

test('an open terminal with no recent heartbeat is silent, after a grace period', () => {
  const now = Date.UTC(2026, 9, 17, 9);
  const terminals = [{ id: HASH, origin: 'C:\\Program Files\\Fusion Markets MetaTrader 5', name: 'Fusion Markets MetaTrader 5', installed: true }];
  const run = started => [{ dir: 'c:\\program files\\fusion markets metatrader 5\\', started }];
  const hb = (seen, login = '10000001') => ({ id: `${HASH}_${login}`, last_seen: seen, path: 'C:\\Program Files\\Fusion Markets MetaTrader 5' });

  let [s] = terminalStatus({ running: run(now - 3600000), terminals, heartbeats: [hb(now - 30000)], now });
  assert.equal(s.reporting, true);
  assert.equal(s.silent, false);
  assert.equal(s.id, HASH, 'matched by install folder, whatever the case or trailing slash');

  [s] = terminalStatus({ running: run(now - 3600000), terminals, heartbeats: [hb(now - STALE_MS - 1000)], now });
  assert.equal(s.silent, true, 'heartbeat too old');

  [s] = terminalStatus({ running: run(now - GRACE_MS + 30000), terminals, heartbeats: [], now });
  assert.equal(s.silent, false, 'just started: still logging in');

  [s] = terminalStatus({ running: run(now - 3600000), terminals, heartbeats: [hb(now - 86400000, '10000002'), hb(now - 20000)], now });
  assert.equal(s.reporting, true, 'two logins in one terminal: any fresh one counts');

  [s] = terminalStatus({ running: [{ dir: 'D:\\Other MT5', started: null }], terminals, heartbeats: [], now });
  assert.equal(s.silent, true);
  assert.equal(s.name, 'Other MT5');
  assert.equal(s.installed, false);
});

test('installing the bridge puts the service in MQL5\\Services and removes the old chart EA', () => {
  const appdata = tmp(), eaDir = tmp();
  const before = process.env.APPDATA;
  process.env.APPDATA = appdata;
  try {
    const dir = path.join(appdata, 'MetaQuotes', 'Terminal', HASH);
    fs.mkdirSync(path.join(dir, 'MQL5', 'Experts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'origin.txt'), Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('C:\\Program Files\\Test MT5', 'utf16le')]));
    for (const ext of ['.ex5', '.mq5']) fs.writeFileSync(path.join(dir, 'MQL5', 'Experts', 'TradeJournalBridge' + ext), 'old');
    for (const ext of ['.ex5', '.mq5']) fs.writeFileSync(path.join(eaDir, 'LedgerBridge' + ext), 'new');

    let [t] = findTerminals();
    assert.deepEqual([t.name, t.installed, t.legacyEa], ['Test MT5', false, true]);
    const r = installBridge([HASH], eaDir);
    assert.deepEqual(r.map(x => x.ok), [true]);
    [t] = findTerminals();
    assert.deepEqual([t.installed, t.legacyEa], [true, false]);
    assert.equal(fs.readFileSync(path.join(dir, 'MQL5', 'Services', 'LedgerBridge.mq5'), 'utf8'), 'new');

    assert.equal(installBridge([HASH], tmp())[0].ok, false, 'no bridge files: nothing is touched');
  } finally {
    process.env.APPDATA = before;
  }
});
