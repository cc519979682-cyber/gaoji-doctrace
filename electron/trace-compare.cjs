'use strict';

// Only the main process supplies the snapshot paths. The comparison window
// receives plain in-memory DocDiff documents, never a writable snapshot path.
const { ipcMain } = require('electron');
const path = require('node:path');

const pairs = new WeakMap();
const listening = new WeakSet();
const formats = new Set(['docx', 'pdf', 'txt', 'md', 'text', 'log', 'csv']);

function descriptor(file) {
  if (!file || !path.isAbsolute(file.path || '') || typeof file.name !== 'string' || !file.name.trim()) {
    throw new Error('版本路径或显示名称无效');
  }
  const ext = file.ext || path.extname(file.name).slice(1).toLowerCase();
  if (!formats.has(ext)) throw new Error('此文件格式暂不支持内容比较');
  if (!Buffer.isBuffer(file.data)) throw new Error('请重新选择要比较的文档。');
  return { ...file, name: path.basename(file.name), ext };
}

function setPair(win, files) {
  if (!Array.isArray(files) || files.length !== 2) throw new Error('请选择两个版本');
  const target = win.webContents;
  pairs.set(target, files.map(descriptor));
  // On cold start the renderer pulls the latest pair once it has subscribed.
  if (listening.has(target) && !target.isDestroyed()) target.send('trace-compare:changed');
}

function readSnapshot(file) {
  return {
    path: '', name: file.name, ext: file.ext, size: file.data.byteLength,
    mtime: file.mtime, birthtime: file.birthtime, traceSnapshot: true, data: file.data,
  };
}

function isSource(sender, destination) {
  const target = path.resolve(destination).toLowerCase();
  return pairs.get(sender)?.some(f => path.resolve(f.path).toLowerCase() === target);
}

ipcMain.handle('trace-compare:pair', async ({ sender }) => {
  listening.add(sender);
  const pair = pairs.get(sender);
  if (!pair) return null;
  return { files: pair.map(readSnapshot) };
});

module.exports = { setPair, isSource };
