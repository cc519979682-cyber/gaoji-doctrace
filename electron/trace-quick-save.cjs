'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { defaultProbePath, normalizeKey } = require('./trace-wps.cjs');
const { keyOf, stampOf, digestFile } = require('./trace-store.cjs');

const failures = {
  switched: '文件已切换，请回到原文件再试',
  busy: '请先完成输入或关闭弹窗再试',
  readonly: '文件只读，请另存副本',
  offline: '原文件不可用，请检查网络或路径',
  unavailable: '无法连接文档，请切回文件再试',
  failed: '保存未确认，请检查文档和网络',
  unsaved: '文件仍有未保存修改，请检查',
  unconfirmed: '未确认文件已写入，请检查',
  timeout: '保存超时，请检查文档和网络',
};
const family = {
  kwps: /\.doc[xm]?$/i, word: /\.doc[xm]?$/i,
  ket: /\.xls[xmb]?$/i, excel: /\.xls[xmb]?$/i,
  kwpp: /\.ppt[xm]?$/i,
};

// Saving requires a stricter match than browsing history. Never use search
// results, the title alone, or a path supplied by a renderer.
function saveTarget(msg, doc) {
  const active = msg.paths?.filter(c => c.active);
  if (!msg.foregroundOffice || !Number.isSafeInteger(msg.hwnd) || msg.hwnd <= 0 ||
      active?.length !== 1 || !doc?.path) return null;
  const c = active[0];
  if (!c.hwndMatch || c.readOnly !== false || !Object.hasOwn(family, c.app) ||
      !family[c.app].test(c.path) || !normalizeKey(c.path) || !normalizeKey(doc.path) ||
      !!msg.foregroundWps !== c.app.startsWith('k') ||
      ![c.path, c.unc, c.mapped].some(p => normalizeKey(p) === normalizeKey(doc.path))) return null;
  return { docId: doc.id, source: doc.path, path: c.path, hwnd: msg.hwnd, app: c.app };
}

function saveActive(target) {
  const exe = path.join(path.dirname(defaultProbePath()), 'wps-save.exe');
  return new Promise((resolve, reject) => {
    const proc = execFile(exe, ['--save-active'], {
      windowsHide: true, timeout: 30000, encoding: 'utf8', maxBuffer: 4096,
    }, (err, output) => {
      if (err) return reject(Error(err.killed ? failures.timeout : failures.failed));
      let r;
      try { r = JSON.parse(output); } catch { return reject(Error(failures.failed)); }
      if (r?.code === 'busy' && (target.app === 'ket' || target.app === 'excel')) {
        return reject(Object.assign(Error('请先按回车确认单元格，再存一版'), {code:'CELL_BUSY'}));
      }
      if (r?.ok !== true || typeof r.wrote !== 'boolean' || !Number.isSafeInteger(r.size) ||
          r.size <= 0 || !Number.isSafeInteger(r.mtime)) {
        return reject(Error(Object.hasOwn(failures, r?.code) ? failures[r.code] : failures.failed));
      }
      resolve(r);
    });
    proc.stdin.on('error', () => reject(Error(failures.failed)));
    proc.stdin.end(JSON.stringify(target) + '\n', 'utf8');
  });
}

function createQuickSave({ db, owner, changed, write = saveActive }) {
  const queue = new Map();
  const pending = new Map();

  // A delayed watcher must not publish an older read on top of the manual
  // version. Serialize only operations on this file, not the rest of the NAS.
  function serialized(p, operation) {
    const key = keyOf(p);
    const previous = queue.get(key) || Promise.resolve();
    const work = previous.then(operation, operation);
    queue.set(key, work);
    const done = () => { if (queue.get(key) === work) queue.delete(key); };
    work.then(done, done);
    return work;
  }

  function eligible(target) {
    if (!target?.source || !Number.isSafeInteger(target.docId) || db.protects(target.source)) return false;
    return !!owner(target.source) && !!db.get(
      'SELECT id FROM docs WHERE id=? AND key=? AND path=? AND NOT EXISTS ' +
      '(SELECT 1 FROM deletions WHERE doc=docs.id AND resolvedAt IS NULL)',
      target.docId, keyOf(target.source), target.source);
  }

  function save(target, stillCurrent) {
    if (!eligible(target)) throw Error('请回到正在监控的工作稿');
    if (pending.has(target.docId)) return pending.get(target.docId);
    const source = owner(target.source);
    const current = () => owner(target.source) === source && eligible(target);
    const task = serialized(target.source, async () => {
      if (!current() || !stillCurrent()) throw Error(failures.switched);
      const disk = await write(target);
      try {
        if (!current()) throw Error();
        const file = await db.read(target.source, { allowOpaque: true });
        const local = db.objectPath(file.sha);
        const info = await fs.lstat(local);
        if (!info.isFile() || info.size !== disk.size || Math.abs(file.mtime - disk.mtime) > 1 ||
            (disk.confirmedSha != null && disk.confirmedSha !== file.sha) ||
            await digestFile(local) !== file.sha) throw Error();
        const end = await fs.lstat(target.source);
        if (!end.isFile() || stampOf(end) !== file.workStamp || !current()) throw Error();
        const saved = db.tx(() => {
          const v = db.record(file);
          if (v.doc !== target.docId || db.latest(v.doc)?.sha !== file.sha) throw Error();
          return v;
        });
        changed(target.source);
        return { id: saved.id, seq: saved.seq, changed: saved.changed, wrote: disk.wrote };
      } catch {
        // The Office save and the local copy are separate commits.
        throw Error('原件已存，历史未确认，请重试');
      }
    });
    pending.set(target.docId, task);
    const done = () => pending.delete(target.docId);
    task.then(done, done);
    return task;
  }
  return { serialized, eligible, save, busy: () => pending.size > 0,
    drain: () => Promise.allSettled([...queue.values()]) };
}

module.exports = { createQuickSave, saveTarget, saveActive };
