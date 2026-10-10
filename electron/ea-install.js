// Finds MT5 terminals on this computer and copies the bridge EA into their MQL5\Experts folder.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const terminalsRoot = () => path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'MetaQuotes', 'Terminal');
const EA = 'TradeJournalBridge';

function readOrigin(dir) {
  try {
    const buf = fs.readFileSync(path.join(dir, 'origin.txt'));
    const text = buf[0] === 0xFF && buf[1] === 0xFE ? buf.slice(2).toString('utf16le') : buf.toString('utf8');
    return text.replace(/\0/g, '').trim();
  } catch { return null; }
}

export function findTerminals() {
  const root = terminalsRoot();
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && /^[0-9A-F]{32}$/i.test(d.name)).map(d => d.name); } catch { return []; }
  return dirs.map(id => {
    const dir = path.join(root, id);
    const experts = path.join(dir, 'MQL5', 'Experts');
    if (!fs.existsSync(experts)) return null;
    const origin = readOrigin(dir);
    return { id, dir, origin, name: origin ? path.basename(origin) : id.slice(0, 8),
      installed: fs.existsSync(path.join(experts, EA + '.ex5')) || fs.existsSync(path.join(experts, EA + '.mq5')) };
  }).filter(Boolean);
}

export function installEa(ids, eaDir) {
  const results = [];
  const files = [EA + '.ex5', EA + '.mq5'].filter(f => fs.existsSync(path.join(eaDir, f)));
  if (!files.length) return [{ ok: false, error: 'EA files not found in ' + eaDir }];
  for (const t of findTerminals().filter(t => ids.includes(t.id))) {
    try {
      for (const f of files) fs.copyFileSync(path.join(eaDir, f), path.join(t.dir, 'MQL5', 'Experts', f));
      results.push({ id: t.id, name: t.name, ok: true });
    } catch (e) { results.push({ id: t.id, name: t.name, ok: false, error: e.message }); }
  }
  return results;
}
