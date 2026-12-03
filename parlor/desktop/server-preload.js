'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('parlorServer', {
  getState: () => ipcRenderer.invoke('ui:state'),
  onState: (handler) => ipcRenderer.on('state', (_event, model) => handler(model)),
  save: (settings) => ipcRenderer.invoke('ui:save', settings),
  copyLink: () => ipcRenderer.send('ui:copy-link'),
  newCode: () => ipcRenderer.invoke('ui:new-code'),
  copyCode: () => ipcRenderer.send('ui:copy-code'),
  newRoomPassword: () => ipcRenderer.invoke('ui:new-room-password'),
  copyRoomPassword: () => ipcRenderer.send('ui:copy-room-password'),
  openLocal: () => ipcRenderer.send('ui:open-local'),
  openData: () => ipcRenderer.send('ui:open-data'),
});
