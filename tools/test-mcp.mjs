// Drives the MCP connector the way Claude desktop does: spawn, initialize, list tools, call each tool.
//   node tools/test-mcp.mjs <ledger.db> [command] [server.js]
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';

const [db, command = process.execPath, server = path.resolve('mcp/server.js')] = process.argv.slice(2);
const env = { ...process.env, LEDGER_DB: path.resolve(db), ELECTRON_RUN_AS_NODE: '1' };
const child = spawn(command, [server], { env, stdio: ['pipe', 'pipe', 'pipe'] });
child.stderr.on('data', d => process.stderr.write('  stderr: ' + d));
const rl = readline.createInterface({ input: child.stdout });
const pending = new Map();
rl.on('line', l => { const m = JSON.parse(l); pending.get(m.id)?.(m); pending.delete(m.id); });
let next = 1;
const call = (method, params) => new Promise((res, rej) => {
  const id = next++;
  const t = setTimeout(() => rej(new Error('timeout ' + method)), 20000);
  pending.set(id, m => { clearTimeout(t); res(m); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});

const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
console.log('initialize ->', init.result.protocolVersion, init.result.serverInfo.name, '| instructions', init.result.instructions.length, 'chars');
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const list = await call('tools/list', {});
console.log('tools ->', list.result.tools.map(t => t.name).join(', '));
for (const t of list.result.tools) {
  const args = t.name === 'get_trade' || t.name === 'get_trade_screenshot' ? { trade_id: 1 } : t.name === 'list_trades' ? { limit: 2, filters: { timeframes: ['M5'] } } : {};
  const r = await call('tools/call', { name: t.name, arguments: args });
  const text = r.result.content.find(c => c.type === 'text')?.text || '';
  console.log(`  ${t.name}${r.result.isError ? ' [error]' : ''}: ${text.length} chars ${text.slice(0, 150).replace(/\s+/g, ' ')}…`);
}
const bad = await call('nope/method', {});
console.log('unknown method ->', bad.error?.code);
child.stdin.end();
