// Ledger connector for the Claude desktop app: a local MCP server over stdio (JSON-RPC 2.0, one message per line).
// Read-only: it opens the journal database read-only and only answers questions; it never changes trades or settings.
// Started by Claude desktop as:  Ledger.exe <this file>  with ELECTRON_RUN_AS_NODE=1 and LEDGER_DB=<path to ledger.db>.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

// fileURLToPath decodes the URL, so install folders with spaces or accents (e.g. C:\Users\John Smith) work
const here = path.dirname(fileURLToPath(import.meta.url));
// shared/ sits next to this file in the installed app and one level up in the source tree
const sharedDir = fs.existsSync(path.join(here, 'shared', 'journal-tools.js')) ? path.join(here, 'shared') : path.join(here, '..', 'shared');
const toUrl = f => pathToFileURL(path.join(sharedDir, f)).href;
const { TOOL_DEFS, SCREENSHOT_TOOL, AI_RULES, runTool } = await import(toUrl('journal-tools.js'));
const { loadJournal, loadSettings, loadTradeExtras } = await import(toUrl('journal-read.js'));

const DB = process.env.LEDGER_DB;
const VERSION = '1.0';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const log = (...a) => process.stderr.write('[ledger-mcp] ' + a.join(' ') + '\n');

function openDb() {
  if (!DB || !fs.existsSync(DB)) throw new Error(`Journal database not found at ${DB || '(LEDGER_DB not set)'}. Open Ledger once, then restart Claude.`);
  return new DatabaseSync(DB, { readOnly: true });
}

function settings() {
  try { const db = openDb(); try { return loadSettings(db); } finally { db.close(); } } catch { return {}; }
}

function listTools() {
  const s = settings();
  const defs = s.aiShareScreenshots ? [...TOOL_DEFS, SCREENSHOT_TOOL] : TOOL_DEFS;
  return defs.map(t => ({ name: t.name, description: t.description, inputSchema: t.input_schema, annotations: { readOnlyHint: true } }));
}

function callTool(name, args) {
  const db = openDb();
  try {
    const journal = loadJournal(db);
    const s = journal.settings;
    const out = runTool(journal, name, args || {}, { shareNotes: !!s.aiShareNotes, shareScreenshots: !!s.aiShareScreenshots, extras: id => loadTradeExtras(db, id) });
    if (out?.screenshot) {
      const file = path.join(path.dirname(DB), 'screenshots', path.basename(out.screenshot.file));
      if (!fs.existsSync(file)) return { content: [{ type: 'text', text: 'Screenshot file is missing from the data folder.' }], isError: true };
      const ext = path.extname(file).slice(1).toLowerCase();
      if (ext === 'bmp') return { content: [{ type: 'text', text: 'BMP screenshots cannot be returned directly. Re-save the screenshot as PNG or JPG.' }], isError: true };
      const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/png';
      return { content: [
        { type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType },
        { type: 'text', text: `Screenshot (${out.screenshot.phase}) of trade ${out.trade_id}, ${out.symbol}.` },
      ] };
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }], isError: !!out?.error };
  } finally { db.close(); }
}

function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'); }
function fail(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n'); }

function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        return reply(id, {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'ledger', title: 'Ledger trade journal', version: VERSION },
          instructions: AI_RULES + '\nThe tools read the Ledger journal on this computer. They are read-only.',
        });
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return;
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: listTools() });
      case 'tools/call':
        try { return reply(id, callTool(params?.name, params?.arguments)); }
        catch (e) { return reply(id, { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true }); }
      case 'resources/list': return reply(id, { resources: [] });
      case 'prompts/list': return reply(id, { prompts: [] });
      default:
        if (isRequest) fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    log('error', e.stack || e.message);
    if (isRequest) fail(id, -32603, e.message);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
  if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
});
rl.on('close', () => process.exit(0));
log(`ready, journal at ${DB}`);
