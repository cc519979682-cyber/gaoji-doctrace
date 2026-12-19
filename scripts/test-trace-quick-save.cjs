'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { TraceStore } = require('../electron/trace-store.cjs');
const { createQuickSave, saveTarget } = require('../electron/trace-quick-save.cjs');

const base = { path: 'Z:\\example\\demo.xlsx', unc: '\\\\server.invalid\\fixtures\\example\\demo.xlsx',
  app: 'ket', active: true, readOnly: false, hwndMatch: true };
const info = { hwnd: 10, paths: [base], foregroundWps: true, foregroundOffice: true };
const document = { id: 1, path: base.unc };

test('快捷保存只认当前可编辑文件，支持映射盘，拒绝同名、错误窗口、只读和多选', () => {
  assert.deepEqual(saveTarget(info, document), { docId: 1, path: base.path, source: base.unc, hwnd: 10, app: 'ket' });
  for (const change of [{ foregroundOffice: false }, { hwnd: 0 }, { paths: [base, base] }, { foregroundWps: false }])
    assert.equal(saveTarget({ ...info, ...change }, document), null);
  for (const change of [{active:false}, {readOnly:true}, {readOnly:null}, {hwndMatch:false}, {app:'kwps'}, {app:'constructor'}])
    assert.equal(saveTarget({ ...info, paths: [{ ...base, ...change }] }, document), null);
  assert.equal(saveTarget(info, { id: 2, path: 'Z:\\other\\demo.xlsx' }), null);
});

async function fixture(t, write) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gaoji-save-'));
  const p = path.join(root, '清单.xlsx');
  const db = new TraceStore(path.join(root, 'vault'));
  t.after(async () => { db.close(); await fs.rm(root, { recursive: true, force: true }); });
  await fs.writeFile(p, 'one');
  const first = db.record(await db.read(p));
  db.note(first.id, '第一版');
  const target = { docId: first.doc, source: p };
  const source = { path: p };
  let calls = 0, events = 0, attached = true;
  const job = createQuickSave({
    db, owner: file => attached && file === p && source,
    changed: () => { events++; },
    async write() {
      ++calls;
      const override = await write(p, calls, db);
      const stat = await fs.stat(p);
      return { wrote: true, size: stat.size, mtime: Math.floor(stat.mtimeMs), ...override };
    },
  });
  return { p, db, first, job, target, run: () => job.save(target, () => true),
    versions: () => db.versions(first.doc), detach: () => {attached = false;}, calls: () => calls, events: () => events };
}

test('首次存一版、连点合并、没有修改不增加版本，已有备注不变', async t => {
  const f = await fixture(t, async (p, n) => n === 1 ? fs.writeFile(p, 'two') : {wrote:false});
  const pending = f.run();
  assert.equal(f.job.busy(), true);
  assert.equal(f.run(), pending);
  const r = await pending;
  assert.equal(r.seq, 2);
  assert.equal(r.changed, true);
  assert.equal(f.calls(), 1);
  f.db.note(r.id, '已发监理');
  assert.equal((await f.run()).changed, false);
  assert.equal(f.job.busy(), false);
  assert.deepEqual(f.versions().map(v => v.note), ['已发监理', '第一版']);
  assert.equal((await f.db.resolve({ type: 'version', id: r.id })).bytes.toString(), 'two');
});

test('监控已读到旧数据但尚未入库时，手动保存串行执行，最后一份为用户刚存的版本', async t => {
  const f = await fixture(t, p => fs.writeFile(p, 'three'));
  await fs.writeFile(f.p, 'two');
  const old = f.job.serialized(f.p, async () => {
    const file = await f.db.read(f.p);
    await new Promise(r => setTimeout(r, 25));
    assert.equal(f.calls(), 0);
    return f.db.record(file);
  });
  const manual = f.run();
  const watcher = f.job.serialized(f.p, async () => f.db.record(await f.db.read(f.p)));
  assert.equal((await old).seq, 2);
  assert.equal((await manual).seq, 3);
  assert.equal((await watcher).changed, false);
  assert.equal(f.versions().length, 3);
});

test('窗口切换、已删除或已停止监控时，不得调用保存程序', async t => {
  const f = await fixture(t, async () => { throw Error('unexpected write'); });
  await assert.rejects(f.job.save(f.target, () => false), /切换/);
  assert.throws(() => f.job.save({ ...f.target, docId: f.target.docId + 1 }, () => true), /监控/);
  f.db.markMissing(f.p, path.dirname(f.p), Date.now());
  assert.throws(f.run, /监控/);
  f.detach();
  assert.throws(f.run, /监控/);
  assert.equal(f.calls(), 0);
});

test('断网、程序拒绝保存均不新增历史，错误后可重试', async t => {
  const f = await fixture(t, async (p, n) => {
    if (n === 1) throw Error('原文件不可用，请检查网络或路径');
    if (n === 2) throw Error('文件只读');
    await fs.writeFile(p, 'two');
  });
  await assert.rejects(f.run(), /网络/);
  await assert.rejects(f.run(), /只读/);
  assert.equal(f.versions().length, 1);
  assert.equal(f.events(), 0);
  assert.equal((await f.run()).seq, 2);
});

test('写入后文件被替换或本机历史校验失败，区分原件成功与留版失败', async t => {
  const f = await fixture(t, async (p, n) => {
    await fs.writeFile(p, 'two');
    if (n === 1) return { size: 555 };
  });
  await assert.rejects(f.run(), /原件已存，历史未确认/);
  const real = f.db.read.bind(f.db);
  f.db.read = async (...args) => {
    const file = await real(...args);
    await fs.writeFile(f.db.objectPath(file.sha), 'bad');
    return file;
  };
  await assert.rejects(f.run(), /历史未确认/);
  assert.equal(f.versions().length, 1);
  f.db.read = real;
  assert.equal((await f.run()).seq, 2);
});

test('同长度同时间的保存需要与辅助程序确认的摘要一致，不一致拒绝入版', async t => {
  const {createHash}=require('node:crypto');
  const f=await fixture(t,async(p,n)=>{
    await fs.writeFile(p,'two');
    return {confirmedSha:createHash('sha256').update(n===1?'old':'two').digest('hex')};
  });
  await assert.rejects(f.run(),/历史未确认/);
  assert.equal(f.versions().length,1);
  assert.equal((await f.run()).seq,2);
  assert.equal(f.versions().length,2);
});

test('保存期间停止监控会阻止新记录发布', async t => {
  const f = await fixture(t, async p => { await fs.writeFile(p, 'two'); f.detach(); });
  await assert.rejects(f.run(), /历史未确认/);
  assert.equal(f.versions().length, 1);
});
