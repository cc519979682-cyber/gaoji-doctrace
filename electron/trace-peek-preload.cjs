'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_EVENTS = new Set(['peek:fresh', 'peek:pill', 'peek:report', 'peek:vault-pulse']);

contextBridge.exposeInMainWorld('peek', {
  call: async (op, val) => {
    const res = await ipcRenderer.invoke('peek:op', op, val);
    if (!res?.ok) throw Error(res?.error || '操作未完成');
    return res.data;
  },
  on: (channel, fn) => {
    if (!ALLOWED_EVENTS.has(channel) || typeof fn !== 'function') return () => {};
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.off(channel, handler);
  },
});
