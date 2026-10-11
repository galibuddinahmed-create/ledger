import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setConnector, connectorStatus, configPaths, keepConnector } from '../electron/claude-connector.js';

test('connector merges into Claude desktop config, keeps other servers, backs up, removes cleanly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-conn-'));
  const saved = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
  process.env.APPDATA = path.join(root, 'Roaming');
  process.env.LOCALAPPDATA = path.join(root, 'Local');
  try {
    assert.equal(setConnector(true, {}).ok, false, 'no Claude install → clear error');
    const roam = path.join(root, 'Roaming', 'Claude'), store = path.join(root, 'Local', 'Packages', 'Claude_abc', 'LocalCache', 'Roaming', 'Claude');
    fs.mkdirSync(roam, { recursive: true }); fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(roam, 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }));
    assert.equal(configPaths().length, 2);
    const entry = { command: 'C:\\Ledger\\Ledger.exe', args: ['C:\\Ledger\\resources\\mcp\\server.js'], env: { ELECTRON_RUN_AS_NODE: '1', LEDGER_DB: 'C:\\data\\ledger.db' } };
    const r = setConnector(true, entry);
    assert.ok(r.results.every(x => x.ok));
    const cfg = JSON.parse(fs.readFileSync(path.join(roam, 'claude_desktop_config.json'), 'utf8'));
    assert.deepEqual(cfg.mcpServers.other, { command: 'x' });
    assert.equal(cfg.theme, 'dark');
    assert.deepEqual(cfg.mcpServers.ledger, entry);
    assert.ok(fs.existsSync(path.join(roam, 'claude_desktop_config.json.before-ledger')));
    assert.ok(connectorStatus(entry).every(s => s.current));
    assert.ok(connectorStatus({ ...entry, args: ['moved'] }).every(s => s.installed && !s.current));
    setConnector(false, entry);
    const after = JSON.parse(fs.readFileSync(path.join(roam, 'claude_desktop_config.json'), 'utf8'));
    assert.equal(after.mcpServers.ledger, undefined);
    assert.deepEqual(after.mcpServers.other, { command: 'x' });
    fs.writeFileSync(path.join(roam, 'claude_desktop_config.json'), '{ broken');
    const bad = setConnector(true, entry);
    assert.match(bad.results.find(x => x.file.startsWith(roam)).error, /not valid JSON/);
    assert.equal(fs.readFileSync(path.join(roam, 'claude_desktop_config.json'), 'utf8'), '{ broken', 'malformed config left untouched');
  } finally { Object.assign(process.env, saved); }
});

test('keepConnector puts the entry back when Claude desktop overwrites its config, and stops when off', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-keep-'));
  const saved = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
  process.env.APPDATA = path.join(root, 'Roaming');
  process.env.LOCALAPPDATA = path.join(root, 'Local');
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    const dir = path.join(root, 'Roaming', 'Claude'), file = path.join(dir, 'claude_desktop_config.json');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ preferences: { theme: 'dark' } }));
    const entry = { command: 'C:\\Ledger\\Ledger.exe', args: ['server.js'], env: { ELECTRON_RUN_AS_NODE: '1', LEDGER_DB: 'C:\\d\\ledger.db' } };
    let on = true, repairs = 0;
    const stop = keepConnector({ entry: () => entry, isOn: () => on, onRepair: () => repairs++, delayMs: 50, pollMs: 200 });
    await wait(400);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.ledger, entry, 'added on start');

    // Claude quits and writes back the copy it loaded before Ledger was added
    fs.writeFileSync(file, JSON.stringify({ preferences: { theme: 'light' } }));
    await wait(500);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(after.mcpServers.ledger, entry, 'entry restored');
    assert.equal(after.preferences.theme, 'light', "Claude's own preferences are kept");
    const n = repairs;
    await wait(600);
    assert.equal(repairs, n, 'no write loop once the entry is back');

    // switched off: an overwrite is left alone
    on = false;
    fs.writeFileSync(file, JSON.stringify({ preferences: {} }));
    await wait(500);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers, undefined);
    stop();
  } finally { Object.assign(process.env, saved); }
});