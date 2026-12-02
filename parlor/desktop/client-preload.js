'use strict';

// The only things a page inside the Parlor window can ask the app to do.
// The main process checks which page is asking before acting on any of them.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('parlorShell', {
  connect: (url) => ipcRenderer.send('shell:connect', String(url)),
  changeServer: () => ipcRenderer.send('shell:change-server'),
  callState: (state) => ipcRenderer.send('shell:call-state', String(state)),
});
