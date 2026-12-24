// The only bridge between the home window and the operating system: the list of apps, starting
// one, and hearing what the suite has to say (an app that was asked for is not installed).
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('insysSuite', {
  apps: () => ipcRenderer.invoke('apps'),
  launch: (id) => ipcRenderer.invoke('launch', id),
  onNotice: (heard) => { ipcRenderer.on('notice', (_e, text) => heard(String(text || ''))); },
});
