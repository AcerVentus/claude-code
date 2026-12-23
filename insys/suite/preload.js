// The only bridge between the home window and the operating system: the list of apps, and starting one.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('insysSuite', {
  apps: () => ipcRenderer.invoke('apps'),
  launch: (id) => ipcRenderer.invoke('launch', id),
});
