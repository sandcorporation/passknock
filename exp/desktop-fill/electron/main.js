const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.setPath('userData', process.env.FILL_PROFILE);

app.whenReady().then(() => {
  const window = new BrowserWindow({
    x: 20,
    y: 20,
    width: 480,
    height: 360,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });

  ipcMain.on('report', (_event, line) => {
    const message = JSON.parse(line);
    if (message.type === 'ready') {
      message.hwnd = Number(window.getNativeWindowHandle().readBigUInt64LE());
      message.pid = process.pid;
      message.runtime = `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}`;
    }
    fs.appendFileSync(process.env.FILL_LOG, `${JSON.stringify(message)}\n`);
  });

  if (process.env.FILL_URL) window.loadURL(process.env.FILL_URL);
  else window.loadFile(path.join(__dirname, '..', 'web', 'index.html'));
});

app.on('window-all-closed', () => app.quit());
