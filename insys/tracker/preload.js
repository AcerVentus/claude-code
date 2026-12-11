// The only bridge between the page and the operating system.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('insysNative', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writeFile: (path, data, opts) => ipcRenderer.invoke('write-file', path, data, opts),
  createWorkspace: (name) => ipcRenderer.invoke('create-workspace', name),
  setState: (state) => ipcRenderer.invoke('set-state', state),
  closeNow: () => ipcRenderer.invoke('close-now'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  showInFolder: (path) => ipcRenderer.invoke('show-in-folder', path),
  print: () => ipcRenderer.invoke('print'),
  savePdf: (opts) => ipcRenderer.invoke('save-pdf', opts),
  notify: (note) => ipcRenderer.invoke('notify', note),
  userName: () => ipcRenderer.invoke('user-name'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
  onOpenTask: (fn) => ipcRenderer.on('open-task', (_e, id) => fn(id)),
});
