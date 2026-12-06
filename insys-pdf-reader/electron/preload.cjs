// Bridge between the sandboxed page and the desktop shell. Only these
// functions are visible to the page (as window.insysDesktop); it has no other
// access to Node or Electron.
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel, fn) => {
  if (typeof fn !== 'function') return;
  ipcRenderer.on(channel, (_event, payload) => { fn(payload); });
};

contextBridge.exposeInMainWorld('insysDesktop', {
  platform: process.platform,
  /** Native "open" dialog. Resolves to [{ name, path, bytes }] (empty when cancelled). */
  openFiles: (opts) => ipcRenderer.invoke('insys:open-files', { kind: String(opts?.kind || 'pdf'), multiple: !!opts?.multiple }),
  /** Native "save as" dialog, then write. Resolves to { path, name } or null when cancelled. */
  saveFile: (opts) => ipcRenderer.invoke('insys:save-file', { defaultName: String(opts?.defaultName || 'document.pdf'), kind: String(opts?.kind || 'pdf'), bytes: opts?.bytes }),
  /** Overwrite a file this window opened or saved before. */
  writeFile: (path, bytes) => ipcRenderer.invoke('insys:write-file', String(path), bytes),
  /** Choose a folder and write several files into it. Resolves to { folder, count } or null. */
  saveMany: (opts) => ipcRenderer.invoke('insys:save-many', { files: (opts?.files || []).map((f) => ({ name: String(f.name), bytes: f.bytes })) }),
  openExternal: (url) => ipcRenderer.invoke('insys:open-external', String(url)),
  /** For a File dropped onto the window: where it lives on disk, so Save can write back to it. */
  droppedFile: (file) => {
    let p = '';
    try { p = webUtils.getPathForFile(file); } catch { p = ''; }
    return p ? ipcRenderer.invoke('insys:dropped-file', p) : Promise.resolve(null);
  },
  setState: (state) => { ipcRenderer.invoke('insys:set-state', { title: String(state?.title || ''), dirty: !!state?.dirty, hasDocument: !!state?.hasDocument }); },
  onCommand: (fn) => listen('insys:command', fn),
  onOpenFile: (fn) => listen('insys:open-file', fn),
  onCloseRequest: (fn) => listen('insys:close-request', fn),
  /** What became of a file from onOpenFile: 'opened', 'declined' or 'busy'. */
  openDone: (path, result) => { ipcRenderer.invoke('insys:open-done', { path: String(path), result: String(result) }); },
  closeNow: () => { ipcRenderer.invoke('insys:close-now'); },
  closeCancelled: () => { ipcRenderer.invoke('insys:close-cancelled'); },
  ready: () => { ipcRenderer.invoke('insys:ready'); },
});
