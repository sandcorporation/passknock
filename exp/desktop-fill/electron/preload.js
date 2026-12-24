const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopHost', { report: (line) => ipcRenderer.send('report', line) });
