// The only bridge between the page and the operating system.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('insysNative', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writeFile: (path, data, opts) => ipcRenderer.invoke('write-file', path, data, opts),
  chooseFolder: (opts) => ipcRenderer.invoke('choose-folder', opts),
  writeInFolder: (folder, name, data) => ipcRenderer.invoke('write-in-folder', folder, name, data),
  setState: (state) => ipcRenderer.invoke('set-state', state),
  closeNow: () => ipcRenderer.invoke('close-now'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  showInFolder: (path) => ipcRenderer.invoke('show-in-folder', path),
  print: () => ipcRenderer.invoke('print'),
  listWindows: () => ipcRenderer.invoke('list-windows'),
  moveDoc: (doc, target, at) => ipcRenderer.invoke('move-doc', doc, target, at),
  claimTab: (fromWindow, docId) => ipcRenderer.invoke('claim-tab', fromWindow, docId),
  mergeAllWindows: () => ipcRenderer.invoke('merge-all-windows'),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
  onAdoptDoc: (fn) => ipcRenderer.on('adopt-doc', (_e, doc) => fn(doc)),
  onReleaseDocs: (fn) => ipcRenderer.on('release-docs', (_e, req) => fn(req)),
});
