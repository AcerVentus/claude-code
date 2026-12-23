// The only bridge between the page and the operating system.
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('insysNative', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  openPath: (path) => ipcRenderer.invoke('open-path', path),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writeFile: (path, data, opts) => ipcRenderer.invoke('write-file', path, data, opts),
  chooseFolder: (opts) => ipcRenderer.invoke('choose-folder', opts),
  writeInFolder: (folder, name, data) => ipcRenderer.invoke('write-in-folder', folder, name, data),
  recent: () => ipcRenderer.invoke('recent'),
  setState: (state) => ipcRenderer.invoke('set-state', state),
  closeNow: () => ipcRenderer.invoke('close-now'),
  cancelClose: () => ipcRenderer.invoke('cancel-close'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  showInFolder: (path) => ipcRenderer.invoke('show-in-folder', path),
  print: (opts) => ipcRenderer.invoke('print', opts),
  savePdf: (opts) => ipcRenderer.invoke('save-pdf', opts),
  saveRecovery: (id, meta, data) => ipcRenderer.invoke('save-recovery', id, meta, data),
  clearRecovery: (id) => ipcRenderer.invoke('clear-recovery', id),
  displays: () => ipcRenderer.invoke('displays'),
  setFullScreen: (on) => ipcRenderer.invoke('set-full-screen', on),
  setSpellLanguage: (lang) => ipcRenderer.invoke('set-spell-language', lang),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  revealLinkedFile: (target, base) => ipcRenderer.invoke('reveal-linked-file', target, base),
  listWindows: () => ipcRenderer.invoke('list-windows'),
  moveDoc: (doc, target, at) => ipcRenderer.invoke('move-doc', doc, target, at),
  claimTab: (fromId, docId) => ipcRenderer.invoke('claim-tab', fromId, docId),
  mergeAllWindows: () => ipcRenderer.invoke('merge-all-windows'),
  // A file dropped on the window: where it is on disk, so that Save can write back to it.
  pathOf: (file) => {
    try { const p = webUtils.getPathForFile(file); if (p) ipcRenderer.invoke('dropped-file', p); return p || null; } catch { return null; }
  },
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
  onAdoptDoc: (fn) => ipcRenderer.on('adopt-doc', (_e, doc) => fn(doc)),
  onReleaseDocs: (fn) => ipcRenderer.on('release-docs', (_e, req) => fn(req)),
});
