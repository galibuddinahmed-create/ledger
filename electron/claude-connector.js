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
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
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

export function connectorStatus(entry) {
  return configPaths().map(file => {
    try {
      const cur = readJson(file).mcpServers?.[KEY];
      return { file, installed: !!cur, current: !!cur && JSON.stringify(cur) === JSON.stringify(entry) };
    } catch { return { file, installed: false, current: false, error: 'unreadable config' }; }
  });
}
