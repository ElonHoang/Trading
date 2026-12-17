const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  view: () => ipcRenderer.invoke('view'),
  market: () => ipcRenderer.invoke('market'),
  token: (symbol) => ipcRenderer.invoke('token', symbol),
  preview: (order) => ipcRenderer.invoke('preview', order),
  order: (order) => ipcRenderer.invoke('order', order),
  close: (id) => ipcRenderer.invoke('close', id),
  edit: (id, changes) => ipcRenderer.invoke('edit', id, changes),
  scan: () => ipcRenderer.invoke('scan'),
  pause: (value) => ipcRenderer.invoke('pause', value),
  save: (settings) => ipcRenderer.invoke('save', settings),
  reset: () => ipcRenderer.invoke('reset'),
  hl: {
    status: () => ipcRenderer.invoke('hl-status'),
    connect: (input) => ipcRenderer.invoke('hl-connect', input),
    disconnect: () => ipcRenderer.invoke('hl-disconnect'),
    open: (order) => ipcRenderer.invoke('hl-open', order),
    close: (id) => ipcRenderer.invoke('hl-close', id),
    closeAll: () => ipcRenderer.invoke('hl-close-all'),
  },
  onChange: (fn) => ipcRenderer.on('changed', () => fn()),
  onLive: (fn) => ipcRenderer.on('live', (_e, data) => fn(data)),
});
