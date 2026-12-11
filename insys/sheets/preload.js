// The only bridge between the page and the operating system.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('insysNative', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writeFile: (path, data, opts) => ipcRenderer.invoke('write-file', path, data, opts),
  setState: (state) => ipcRenderer.invoke('set-state', state),
  closeNow: () => ipcRenderer.invoke('close-now'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  showInFolder: (path) => ipcRenderer.invoke('show-in-folder', path),
  print: () => ipcRenderer.invoke('print'),
  openInNewWindow: (path) => ipcRenderer.invoke('open-in-new-window', path),
  newWindow: () => ipcRenderer.invoke('new-window'),
  clipboardRead: () => ipcRenderer.invoke('clipboard-read'),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard-write', text),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
});
