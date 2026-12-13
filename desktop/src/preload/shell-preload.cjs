const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kuroShell', {
  getBootstrap: () => ipcRenderer.invoke('shell:get-bootstrap'),
  selectProfile: (id) => ipcRenderer.invoke('shell:select-profile', id),
  upsertRemoteProfile: (payload) => ipcRenderer.invoke('shell:upsert-remote', payload),
  deleteRemoteProfile: (id) => ipcRenderer.invoke('shell:delete-remote', id),
  retryNow: (opts) => ipcRenderer.invoke('shell:retry', opts),
  restartLocalBackend: () => ipcRenderer.invoke('shell:restart-local'),
  trustPendingCert: () => ipcRenderer.invoke('shell:trust-pending-cert'),
  revokeCert: (hostPort) => ipcRenderer.invoke('shell:revoke-cert', hostPort),
  setOverlayOpen: (open) => ipcRenderer.invoke('shell:set-overlay-open', Boolean(open)),
  openDirectory: (kind) => ipcRenderer.invoke('shell:open-dir', kind),
  updatePreferences: (patch) => ipcRenderer.invoke('shell:update-prefs', patch),
  openDevTools: (target) => ipcRenderer.invoke('shell:open-devtools', target),
  onStateChange: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('shell:state', listener);
    return () => ipcRenderer.removeListener('shell:state', listener);
  },
  onShortcutAction: (cb) => {
    const listener = (_event, action) => cb(action);
    ipcRenderer.on('shell:action', listener);
    return () => ipcRenderer.removeListener('shell:action', listener);
  },
});
