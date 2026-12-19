'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sheet', {
  call: (command, options) => ipcRenderer.invoke('sheet:command', command, options),
});
