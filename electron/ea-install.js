// Finds MT5 terminals on this computer and copies the bridge service into their MQL5\Services folder.
// The bridge used to be a chart EA (TradeJournalBridge, 1.x); installing the service removes those files.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const terminalsRoot = () => path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'MetaQuotes', 'Terminal');
export const BRIDGE = 'LedgerBridge';
const LEGACY_EA = 'TradeJournalBridge';

function readOrigin(dir) {
  try {
    const buf = fs.readFileSync(path.join(dir, 'origin.txt'));
    const text = buf[0] === 0xFF && buf[1] === 0xFE ? buf.slice(2).toString('utf16le') : buf.toString('utf8');
    return text.replace(/\0/g, '').trim();
  } catch { return null; }
}

const anyExists = (dir, base) => ['.ex5', '.mq5'].some(ext => fs.existsSync(path.join(dir, base + ext)));

// MT5 data folders (32-hex names). origin = the terminal's install folder, as MT5 records it in origin.txt.
export function findTerminals() {
  const root = terminalsRoot();
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && /^[0-9A-F]{32}$/i.test(d.name)).map(d => d.name); } catch { return []; }
  return dirs.map(id => {
    const dir = path.join(root, id);
    const mql5 = path.join(dir, 'MQL5');
    if (!fs.existsSync(path.join(mql5, 'Experts'))) return null;   // MT4 or not an MT5 data folder
    const origin = readOrigin(dir);
    return { id, dir, origin, name: origin ? path.basename(origin) : id.slice(0, 8),
      installed: fs.existsSync(path.join(mql5, 'Services', BRIDGE + '.ex5')),
      legacyEa: anyExists(path.join(mql5, 'Experts'), LEGACY_EA) };
  }).filter(Boolean);
}

export function installBridge(ids, eaDir) {
  const results = [];
  const files = [BRIDGE + '.ex5', BRIDGE + '.mq5'].filter(f => fs.existsSync(path.join(eaDir, f)));
  if (!files.includes(BRIDGE + '.ex5')) return [{ ok: false, error: 'Bridge files not found in ' + eaDir }];
  for (const t of findTerminals().filter(t => ids.includes(t.id))) {
    try {
      const services = path.join(t.dir, 'MQL5', 'Services');
      fs.mkdirSync(services, { recursive: true });
      for (const f of files) fs.copyFileSync(path.join(eaDir, f), path.join(services, f));
      // the old chart EA would keep reporting next to the service; a chart still running it stops at the next MT5 start
      for (const ext of ['.ex5', '.mq5']) fs.rmSync(path.join(t.dir, 'MQL5', 'Experts', LEGACY_EA + ext), { force: true });
      results.push({ id: t.id, name: t.name, ok: true });
    } catch (e) { results.push({ id: t.id, name: t.name, ok: false, error: e.message }); }
  }
  return results;
}
