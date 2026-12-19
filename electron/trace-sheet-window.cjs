'use strict';

const path = require('node:path');
const { writeNewReport } = require('./trace-export.cjs');
const { BrowserWindow, dialog, ipcMain } = require('electron');

const sessions = new Map();

function comparisonOptions(raw) {
  const mode = raw?.mode ?? 'auto';
  const headerRow = raw?.headerRow;
  const keyColumn = raw?.keyColumn?.toUpperCase?.();
  if (!['auto', 'address', 'key'].includes(mode)) throw Error('请选择对齐方式。');
  if (mode === 'key' && !/^[A-Z]{1,3}$/.test(keyColumn || '')) throw Error('请填写编号所在的列字母。');
  if (headerRow != null && (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > 1048576)) {
    throw Error('表头行号应在 1 到 1048576 之间。');
  }
  return { mode, headerRow, keyColumn, reverse: raw?.reverse === true };
}

// 单独的进程解析工作簿，退出比较窗口时释放该对文件及结果。
function sheetTask(files,workers) {
  let child;
  let stopped = false;
  let pending;
  let input = files.map(({ name, data, converted }) => ({ name, data, converted }));

  function finish(response) {
    if (!pending) return;
    clearTimeout(pending.timer);
    const { resolve, reject } = pending;
    pending = null;
    if (response.error) reject(Error(response.error));
    else resolve(response.value);
  }

  function stop(message) {
    if (stopped) return;
    stopped = true;
    finish({ error: message });
    workers.stop(child);
    input = undefined;
  }

  async function run(command, options) {
    if (stopped) throw Error('比对进程已退出，请关闭窗口后重新选择文件。');
    if (pending) throw Error('请等待当前操作完成。');
    if (!child) {
      child = workers.fork('trace-sheet-process.cjs', '稿迹 Excel 比对');
      child.on('message', finish);
      child.on('exit', () => stop('Excel 比对进程已退出，请确认工作簿可读或缩小范围。'));
      child.on('error', () => stop('无法启动本机比对。'));
    }
    return new Promise((resolve, reject) => {
      pending = { resolve, reject, timer: setTimeout(() => stop('工作簿处理超时，请缩小工作簿后重试。'), 120000) };
      try {
        child.postMessage({ command, input, options });
        input = undefined;
      } catch {
        stop('无法加载工作簿，请重新选择文件。');
      }
    });
  }
  return { run, close: () => stop('已关闭比对窗口。') };
}

async function exportReport(session) {
  const { win, db, task } = session;
  if (!session.done) throw Error('请等待比对完成。');
  const result = await dialog.showSaveDialog(win, {
    title: '导出完整的 Excel 差异报告',
    defaultPath: '稿迹-Excel比对报告.xlsx',
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
  });
  if (result.canceled || !result.filePath || win.isDestroyed()) return;
  const file = result.filePath;
  if (path.extname(file).toLowerCase() !== '.xlsx') throw Error('请选择 .xlsx 格式。');
  if (db.protects(file)) {
    throw Error('请将报告保存到本机历史库以外的位置。');
  }
  const bytes = await task.run('export');
  if (win.isDestroyed()) return;
  return writeNewReport(file, bytes, target => {
    if (db.protects(target)) throw Error('请将报告保存到本机历史库以外的位置。');
  });
}

ipcMain.handle('sheet:command', async ({ sender }, command, raw) => {
  const session = sessions.get(sender);
  if (!session) return { error: '请从 Excel 比对窗口操作。' };
  if (command === 'info') return { value: { names: session.names } };
  if (session.busy) return { error: '请等待当前操作完成。' };
  session.busy = true;
  try {
    if (command === 'compare') {
      session.done = false;
      const value = await session.task.run('compare', comparisonOptions(raw));
      session.done = true;
      return { value };
    }
    if (command === 'export') return { value: await exportReport(session) };
    return { error: '不支持此操作。' };
  } catch (error) {
    return { error: error.message || '操作未完成，请重试。' };
  } finally {
    session.busy = false;
  }
});

function openSheetWindow(files, db, icon, workers) {
  const win = new BrowserWindow({
    title: '稿迹 · Excel 比对', icon, width: 1300, height: 850, minWidth: 980, minHeight: 650,
    backgroundColor: '#ffffff', autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'sheet-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  win.setMenu(null);
  const sender = win.webContents;
  sender.setWindowOpenHandler(() => ({ action: 'deny' }));
  sender.on('will-navigate', e => e.preventDefault());
  const task = sheetTask(files,workers);
  sessions.set(sender, { win, db, task, names: files.map(file => file.name) });
  win.once('closed', () => {
    sessions.delete(sender);
    task.close();
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL('app://local/sheet.html');
}

module.exports = { openSheetWindow };
