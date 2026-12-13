'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('translatorAPI', {
  translate: (text, mode) => ipcRenderer.invoke('translate', { text, mode }),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setCollapsed: (collapsed) => ipcRenderer.invoke('window:set-collapsed', collapsed),
  hideWindow: () => ipcRenderer.invoke('window:hide'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  startDrag: (screenX, screenY) => ipcRenderer.send('window:drag-start', { screenX, screenY }),
  moveDrag: (screenX, screenY) => ipcRenderer.send('window:drag-move', { screenX, screenY }),
  endDrag: () => ipcRenderer.send('window:drag-end'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  onQuickTranslate: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('quick-translate', handler);
    return () => ipcRenderer.removeListener('quick-translate', handler);
  },
  onFocusInput: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('focus-input', handler);
    return () => ipcRenderer.removeListener('focus-input', handler);
  },
  onStateSync: (cb) => {
    const handler = (_event, state) => cb(state);
    ipcRenderer.on('state-sync', handler);
    return () => ipcRenderer.removeListener('state-sync', handler);
  }
});
