const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kuroDesktop', {
  isDesktop: true,
  platform: process.platform,
  notify: (payload) => ipcRenderer.invoke('hub:notify', payload),
  getRuntimeInfo: () => ipcRenderer.invoke('hub:runtime-info'),
  syncTheme: (theme) => ipcRenderer.invoke('hub:sync-theme', theme),
});
