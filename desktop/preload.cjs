const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  view: () => ipcRenderer.invoke('view'),
  market: () => ipcRenderer.invoke('market'),
  token: (symbol) => ipcRenderer.invoke('token', symbol),
  preview: (order) => ipcRenderer.invoke('preview', order),
  order: (order) => ipcRenderer.invoke('order', order),
  close: (id) => ipcRenderer.invoke('close', id),
  scan: () => ipcRenderer.invoke('scan'),
  pause: (value) => ipcRenderer.invoke('pause', value),
  save: (settings) => ipcRenderer.invoke('save', settings),
  reset: () => ipcRenderer.invoke('reset'),
  onChange: (fn) => ipcRenderer.on('changed', () => fn()),
  onLive: (fn) => ipcRenderer.on('live', (_e, data) => fn(data)),
});
