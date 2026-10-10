// Renders build/icon.svg to build/icon.png (512x512, transparent corners) via a canvas in Electron.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const path = require('path');
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<canvas width=512 height=512></canvas>');
  const dataUrl = await win.webContents.executeJavaScript(`new Promise(res => {
    const img = new Image();
    img.onload = () => { const c = document.querySelector('canvas'); c.getContext('2d').drawImage(img, 0, 0, 512, 512); res(c.toDataURL('image/png')); };
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
  })`);
  fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
  app.quit();
});
