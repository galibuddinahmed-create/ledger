// Adds or removes Ledger's read-only connector (MCP server) in the Claude desktop app's config.
// Claude desktop reads %APPDATA%\Claude\claude_desktop_config.json; the Microsoft Store build reads a
// virtualised copy under %LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude. Both are updated.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const KEY = 'ledger';

export function configPaths() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const out = [];
  if (fs.existsSync(path.join(appData, 'Claude'))) out.push(path.join(appData, 'Claude', 'claude_desktop_config.json'));
  try {
    for (const d of fs.readdirSync(path.join(local, 'Packages'))) {
      if (!/^Claude_/i.test(d)) continue;
      const dir = path.join(local, 'Packages', d, 'LocalCache', 'Roaming', 'Claude');
      if (fs.existsSync(dir)) out.push(path.join(dir, 'claude_desktop_config.json'));
    }
  } catch { /* no Store packages */ }
  return out;
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (!text.trim()) return {};
  return JSON.parse(text); // throws on a malformed file: never overwrite what we can't read
}

function writeJson(file, obj) {
  if (fs.existsSync(file) && !fs.existsSync(file + '.before-ledger')) fs.copyFileSync(file, file + '.before-ledger');
  const tmp = file + '.ledger-tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

// entry: { command, args, env }
export function setConnector(enabled, entry) {
  const paths = configPaths();
  if (!paths.length) return { ok: false, error: 'The Claude desktop app was not found on this computer (no Claude folder in AppData).' };
  const results = [];
  for (const file of paths) {
    try {
      const cfg = readJson(file);
      cfg.mcpServers = cfg.mcpServers && typeof cfg.mcpServers === 'object' ? cfg.mcpServers : {};
      if (enabled) cfg.mcpServers[KEY] = entry;
      else delete cfg.mcpServers[KEY];
      writeJson(file, cfg);
      results.push({ file, ok: true });
    } catch (e) {
      results.push({ file, ok: false, error: e instanceof SyntaxError ? 'its config file is not valid JSON, so it was left untouched' : e.message });
    }
  }
  return { ok: results.some(r => r.ok), results };
}

function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

export function connectorStatus(entry) {
  return configPaths().map(file => {
    try {
      const cur = readJson(file).mcpServers?.[KEY];
      return { file, installed: !!cur, current: !!cur && sameValue(cur, entry) };
    } catch { return { file, installed: false, current: false, error: 'unreadable config' }; }
  });
}

// Claude desktop keeps its own preferences in the same config file and writes back the copy it loaded at
// startup (for example when it quits). If the connector was added while Claude was open, that write erases
// it. keepConnector watches the config files and puts the entry back within about a second; once Claude
// has started with the entry present, its own writes keep it. Returns a stop function.
// entry: () => entry object; isOn: () => boolean; onRepair: called after the entry was re-added.
export function keepConnector({ entry, isOn = () => true, onRepair = () => {}, delayMs = 300, pollMs = 20000 }) {
  const fsWatchers = [];
  let debounce = null;
  const check = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      try {
        if (!isOn()) return;
        const e = entry();
        if (connectorStatus(e).some(s => !s.current) && setConnector(true, e).ok) onRepair();
      } catch { /* a half-written file: the next event or poll retries */ }
    }, delayMs);
  };
  for (const file of configPaths()) {
    try { fsWatchers.push(fs.watch(path.dirname(file), { persistent: false }, (_ev, name) => { if (!name || name === path.basename(file)) check(); })); }
    catch { /* folder missing: the poll still covers it */ }
  }
  const timer = setInterval(check, pollMs);
  check();
  return () => { clearTimeout(debounce); clearInterval(timer); fsWatchers.forEach(w => { try { w.close(); } catch { /* closed */ } }); };
}