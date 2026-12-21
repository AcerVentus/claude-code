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
  openInNewWindow: (path) => ipcRenderer.invoke('open-in-new-window', path),
  newWindow: (spec) => ipcRenderer.invoke('new-window', spec),
  clipboardReadImage: () => ipcRenderer.invoke('clipboard-read-image'),
  clipboardWriteImage: (png) => ipcRenderer.invoke('clipboard-write-image', png),
  editCommand: (name) => ipcRenderer.invoke('edit-command', name),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
});
