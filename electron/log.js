// The log file: everything Ledger prints (bridge events, backups, errors, the window's own errors) also goes to
// <data folder>/logs/ledger.log, so a problem can be looked into afterwards. At 1 MB the file becomes ledger.old.log
// (replacing the previous one), so the two never take more than about 2 MB.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';

export const MAX_LOG = 1024 * 1024;

// This PC's local time, e.g. 2026-11-10 11:08:29.575
const p2 = n => String(n).padStart(2, '0');
export const stamp = (d = new Date()) =>
  `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;

// Writes lines to dir/ledger.log. Returns { file, write(level, ...args) }. Never throws: a full disk or a locked file
// must not stop Ledger.
export function openLog(dir, { max = MAX_LOG } = {}) {
  const file = path.join(dir, 'ledger.log'), old = path.join(dir, 'ledger.old.log');
  let size = 0;
  try { fs.mkdirSync(dir, { recursive: true }); size = fs.statSync(file).size; } catch { /* new log */ }
  const write = (level, ...args) => {
    const line = `${stamp()} ${level.padEnd(5)} ${util.format(...args)}\n`;
    try {
      if (size > 0 && size + line.length > max) { fs.rmSync(old, { force: true }); fs.renameSync(file, old); size = 0; }
      fs.appendFileSync(file, line);
      size += Buffer.byteLength(line);
    } catch { /* logging must never break the app */ }
  };
  return { file, write };
}

// Sends console.log / warn / error to the log as well as the terminal.
export function captureConsole(log) {
  for (const [k, level] of [['log', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => { orig(...a); log.write(level, ...a); };
  }
}
