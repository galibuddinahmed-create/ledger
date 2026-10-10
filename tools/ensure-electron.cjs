// Runs after `npm install` / `npm ci`. npm 11 can skip Electron's own install script (which downloads
// electron.exe); if the binary is missing, download it here so a fresh clone works without extra steps.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = path.join(__dirname, '..', 'node_modules', 'electron');
const exe = path.join(dir, 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
if (!fs.existsSync(dir)) process.exit(0);          // production install without devDependencies
if (fs.existsSync(exe)) process.exit(0);
console.log('Downloading the Electron binary…');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(process.execPath, [path.join(dir, 'install.js')], { stdio: 'inherit', env });
if (!fs.existsSync(exe)) { console.error('Electron download failed; run: node node_modules/electron/install.js'); process.exit(1); }
