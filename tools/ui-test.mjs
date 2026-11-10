// The screen test: `npm run test:ui`. Builds the screens, makes a made-up journal in a temporary folder
// (ui-fixture.mjs), opens Ledger on it and visits every page at two window sizes, then the entry and exit prompts
// (LEDGER_SMOKE in dev-aids.js). A page fails if it shows the error screen, logs an error, draws next to nothing or
// scrolls sideways. Your own journal, settings and MT5 are never touched (separate data folder, no notifications,
// no Claude connector). Add --keep to leave the temporary folder for a look afterwards; --no-build to skip the build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildFixture } from './ui-fixture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const electron = createRequire(import.meta.url)('electron');   // the path to electron.exe

if (!args.has('--no-build')) {
  console.log('Building the screens…');
  execSync('npx vite build --logLevel error', { cwd: root, stdio: 'inherit' });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-test-'));
const dataDir = path.join(tmp, 'data'), bridgeDir = path.join(tmp, 'bridge'), out = path.join(tmp, 'result.json');
fs.mkdirSync(bridgeDir, { recursive: true });
console.log('Test journal:', buildFixture(dataDir));

const env = { ...process.env, LEDGER_DATA_DIR: dataDir, LEDGER_BRIDGE_DIR: bridgeDir, LEDGER_NO_NOTIFY: '1', LEDGER_SMOKE: out };
delete env.ELECTRON_RUN_AS_NODE;
console.log('Opening Ledger on it…');
const code = await new Promise(resolve => {
  const child = spawn(electron, ['.'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const timer = setTimeout(() => { console.error('Gave up after 4 minutes.'); child.kill(); }, 240000);
  child.on('exit', c => { clearTimeout(timer); if (!fs.existsSync(out)) console.error(log.slice(-3000)); resolve(c); });
});

if (!fs.existsSync(out)) { console.error(`No result (Ledger exited with ${code}).`); process.exit(1); }
const results = JSON.parse(fs.readFileSync(out, 'utf8'));
const problems = r => [
  r.kind === 'fatal' && `the test itself failed: ${r.error}`,
  r.crash && `error screen: ${r.crash}`,
  r.errors?.length && `logged ${r.errors.length} error(s): ${r.errors[0]}`,
  r.kind === 'page' && r.text < 40 && `drew almost nothing (${r.text} characters)`,
  r.kind === 'page' && r.overflow > 1 && `scrolls sideways by ${r.overflow}px${r.widest ? ` (${r.widest})` : ''}`,
  r.kind === 'page' && r.active !== r.name && `the page didn't open (showing ${r.active})`,
  r.kind === 'prompt' && !r.modal && 'the prompt did not open',
].filter(Boolean);

let failed = 0;
for (const r of results) {
  const p = problems(r);
  if (p.length) failed++;
  console.log(`${p.length ? '✖' : '✔'} ${String(r.width ?? '').padEnd(4)} ${r.name}${p.length ? '\n     ' + p.join('\n     ') : ''}`);
}
const pages = results.filter(r => r.kind === 'page').length, prompts = results.filter(r => r.kind === 'prompt').length;
console.log(`\n${results.length - failed} of ${results.length} passed (${pages} page views, ${prompts} prompts).`);
if (args.has('--keep')) console.log('Kept:', tmp); else fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed || !pages ? 1 : 0);
