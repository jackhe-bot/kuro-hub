const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kuroShell', {
  getBootstrap: () => ipcRenderer.invoke('shell:get-bootstrap'),
  chooseRemoteMode: (payload) => ipcRenderer.invoke('shell:choose-remote', payload),
  probeRemoteUrl: (url) => ipcRenderer.invoke('shell:probe-remote', url),
  resetConnection: () => ipcRenderer.invoke('shell:reset-connection'),
  retryNow: (opts) => ipcRenderer.invoke('shell:retry', opts),
  trustPendingCert: () => ipcRenderer.invoke('shell:trust-pending-cert'),
  revokeCert: (hostPort) => ipcRenderer.invoke('shell:revoke-cert', hostPort),
  setOverlayOpen: (open) => ipcRenderer.invoke('shell:set-overlay-open', Boolean(open)),
  updatePreferences: (patch) => ipcRenderer.invoke('shell:update-prefs', patch),
  openDevTools: (target) => ipcRenderer.invoke('shell:open-devtools', target),
  setTheme: (theme) => ipcRenderer.invoke('shell:set-theme', theme),
  onStateChange: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('shell:state', listener);
    return () => ipcRenderer.removeListener('shell:state', listener);
  },
  onShellAction: (cb) => {
    const listener = (_event, action) => cb(action);
    ipcRenderer.on('shell:action', listener);
    return () => ipcRenderer.removeListener('shell:action', listener);
  },
});
