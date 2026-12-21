// The only bridge between the page and the operating system.
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('insysNative', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  openPath: (path) => ipcRenderer.invoke('open-path', path),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writeFile: (path, data, opts) => ipcRenderer.invoke('write-file', path, data, opts),
  recent: () => ipcRenderer.invoke('recent'),
  setState: (state) => ipcRenderer.invoke('set-state', state),
  closeNow: () => ipcRenderer.invoke('close-now'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  cancelClose: () => ipcRenderer.invoke('cancel-close'),
  print: () => ipcRenderer.invoke('print'),
  savePdf: (opts) => ipcRenderer.invoke('save-pdf', opts),
  saveRecovery: (id, name, data) => ipcRenderer.invoke('save-recovery', id, name, data),
  clearRecovery: (id) => ipcRenderer.invoke('clear-recovery', id),
  setSpellLanguage: (lang) => ipcRenderer.invoke('set-spell-language', lang),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  // A file dropped on the window: where it is on disk, so that Save can write back to it.
  pathOf: (file) => {
    try { const p = webUtils.getPathForFile(file); if (p) ipcRenderer.invoke('dropped-file', p); return p || null; } catch { return null; }
  },
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
});
