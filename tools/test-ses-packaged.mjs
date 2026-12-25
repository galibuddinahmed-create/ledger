// Usage: node tools/test-ses-packaged.mjs <absolute path to packaged Ledger.exe>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildFixture } from './ui-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const exe = process.argv[2];
assert(exe && path.isAbsolute(exe) && path.basename(exe).toLowerCase() === 'ledger.exe' && fs.statSync(exe).isFile(),
  'Supply the absolute path to a packaged Ledger.exe.');

const sandbox = path.join(root, 'sandbox');
fs.mkdirSync(sandbox, { recursive: true });
const tmp = fs.mkdtempSync(path.join(sandbox, 'ses-packaged-'));
const dataDir = path.join(tmp, 'data');
const bridgeDir = path.join(tmp, 'bridge');
const captureDir = path.join(tmp, 'captures');
const output = path.join(tmp, 'result.json');
const original = path.join(captureDir, 'USDCADM5.png');
const image = path.join(root, 'build', 'icon.png');
const alertId = 'FIX-NOW';

function readDatabase(read) {
  const db = new DatabaseSync(path.join(dataDir, 'ledger.db'), { readOnly: true });
  try { return read(db); }
  finally { db.close(); }
}

function captureDirectoryReady() {
  return readDatabase(db =>
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ses_capture_dirs'").get() &&
    db.prepare('SELECT dir FROM ses_capture_dirs WHERE dir=?').get(captureDir));
}

const attachments = () => readDatabase(db =>
  db.prepare('SELECT file FROM alert_screenshots WHERE alert_id=?').all(alertId));

function verifyScreens(results) {
  let failed = 0;
  for (const r of results) {
    const problems = [
      r.kind === 'fatal' && `the test itself failed: ${r.error}`,
      r.crash && `error screen: ${r.crash}`,
      r.errors?.length && `logged ${r.errors.length} error(s): ${r.errors[0]}`,
      r.kind === 'page' && r.text < 40 && `drew almost nothing (${r.text} characters)`,
      r.kind === 'page' && r.overflow > 1 && `scrolls sideways by ${r.overflow}px${r.widest ? ` (${r.widest})` : ''}`,
      r.kind === 'page' && r.active !== r.name && `the page didn't open (showing ${r.active})`,
      r.kind === 'prompt' && !r.modal && 'the prompt did not open',
    ].filter(Boolean);
    if (problems.length) failed++;
    console.log(`${problems.length ? '✖' : '✔'} ${String(r.width ?? '').padEnd(4)} ${r.name}${problems.length ? '\n     ' + problems.join('\n     ') : ''}`);
  }
  const pages = results.filter(r => r.kind === 'page').length;
  const prompts = results.filter(r => r.kind === 'prompt').length;
  console.log(`\n${results.length - failed} of ${results.length} passed (${pages} page views, ${prompts} prompts).`);
  assert(pages && !failed, 'The packaged Ledger screen smoke test failed.');
}

let child, closed, timer, outcome;
let log = '';
let timedOut = false;
async function waitFor(check, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (outcome) throw new Error(`Ledger exited while waiting for ${label}.`, { cause: outcome.error });
    const result = check();
    if (result) return result;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}.`);
}

try {
  fs.mkdirSync(bridgeDir);
  fs.mkdirSync(captureDir);
  console.log('Test journal:', buildFixture(dataDir));
  const env = {
    ...process.env,
    LEDGER_DATA_DIR: dataDir,
    LEDGER_BRIDGE_DIR: bridgeDir,
    LEDGER_SCREENSHOT_DIR: captureDir,
    LEDGER_NO_NOTIFY: '1',
    LEDGER_SMOKE: output,
  };
  for (const flag of ['ELECTRON_RUN_AS_NODE', 'LEDGER_DEV', 'LEDGER_SHOTS', 'LEDGER_SHOTS_LIVE', 'LEDGER_CLICKSAVE']) delete env[flag];
  child = spawn(exe, ['--hidden'], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { log = (log + chunk).slice(-4000); });
  }
  closed = new Promise(resolve => {
    let error;
    child.on('error', e => { error = e; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      outcome = { code, signal, error };
      resolve(outcome);
    });
  });
  timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 180000);

  await waitFor(captureDirectoryReady, 'SES capture directory initialization');
  assert.equal(attachments().length, 0, 'The fixture should start with no SES attachment.');
  fs.copyFileSync(image, original, fs.constants.COPYFILE_EXCL);
  const now = new Date();
  fs.utimesSync(original, now, now);
  await waitFor(() => attachments().length, 'the SES screenshot attachment');
  const { code, signal, error } = await closed;
  assert(!timedOut, 'The packaged Ledger process exceeded 180 seconds.');
  if (error) throw error;
  assert.equal(code, 0, `Ledger exited with ${signal || code}.`);

  const shots = attachments();
  assert.equal(shots.length, 1, 'Expected exactly one screenshot attached to FIX-NOW.');
  const file = shots[0].file;
  assert.equal(path.basename(file), file, 'Expected a screenshot filename.');
  const supplied = fs.readFileSync(image);
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'screenshots', file)), supplied, 'The saved copy must match the capture.');
  assert.deepEqual(fs.readFileSync(original), supplied, 'The capture original must be retained.');
  console.log('✔ SES capture attached once, saved intact, and retained at the source.');
  assert(fs.existsSync(output), 'Ledger did not produce a smoke test result.');
  verifyScreens(JSON.parse(fs.readFileSync(output, 'utf8')));
} catch (error) {
  if (log) console.error(log);
  throw error;
} finally {
  if (child && !outcome) {
    child.kill();
    await closed;
  }
  clearTimeout(timer);
  fs.rmSync(tmp, { recursive: true, force: true });
}
