// The only bridge between the page and the operating system.
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('insysNative', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writeFile: (path, data, opts) => ipcRenderer.invoke('write-file', path, data, opts),
  remember: (path) => ipcRenderer.invoke('remember', path),
  // footage: files dropped on the window are named by the system, never by the page
  mediaFromFiles: (files) => ipcRenderer.invoke('media-from-paths', Array.from(files, (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } })),
  mediaResolve: (entries, projectPath) => ipcRenderer.invoke('media-resolve', entries, projectPath),
  mediaSearch: (names) => ipcRenderer.invoke('media-search', names),
  relativePath: (from, to) => ipcRenderer.invoke('relative-path', from, to),
  recoveryWrite: (data, note) => ipcRenderer.invoke('recovery-write', data, note),
  recoveryClear: () => ipcRenderer.invoke('recovery-clear'),
  streamOpen: (target) => ipcRenderer.invoke('stream-open', target),
  streamWrite: (id, position, data) => ipcRenderer.invoke('stream-write', id, position, data),
  streamClose: (id, keep) => ipcRenderer.invoke('stream-close', id, keep),
  proxyFind: (key) => ipcRenderer.invoke('proxy-find', key),
  proxyClear: () => ipcRenderer.invoke('proxy-clear'),
  setState: (state) => ipcRenderer.invoke('set-state', state),
  closeNow: () => ipcRenderer.invoke('close-now'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  showInFolder: (path) => ipcRenderer.invoke('show-in-folder', path),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, action) => fn(action)),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
});
