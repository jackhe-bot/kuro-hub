const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kuroDesktop', {
  isDesktop: true,
  platform: process.platform,
  notify: (payload) => ipcRenderer.invoke('hub:notify', payload),
  openExtensionsDir: () => ipcRenderer.invoke('hub:open-extensions-dir'),
  openSwitcher: () => ipcRenderer.invoke('hub:open-switcher'),
  getRuntimeInfo: () => ipcRenderer.invoke('hub:runtime-info'),
});
