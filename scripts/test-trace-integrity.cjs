'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const { Worker } = require('node:worker_threads');
const { TraceStore, digestFile } = require('../electron/trace-store.cjs');
const { startService } = require('../electron/trace-service.cjs');
const { scratch, loadIsolated } = require('./trace-test-support.cjs');

async function fixture(t) {
  let db;
  const dir = await scratch(t, () => db?.close());
  const vault = path.join(dir, 'vault');
  db = new TraceStore(vault);
  const a = path.join(dir, '模拟甲.xlsx'), b = path.join(dir, '模拟乙.xlsx');
  await fs.writeFile(a, 'same');
  await fs.copyFile(a, b);
  const sha = createHash('sha256').update('same').digest('hex');
  const dest = db.objectPath(sha);
  return { db, vault, a, b, sha, dest };
}

test('SQLite 遇到外部写锁会等待，锁释放后提交，零等待对照连接收到 SQLITE_BUSY', {timeout:10000}, async t => {
  const {db,vault} = await fixture(t);
  assert.equal(db.get('PRAGMA busy_timeout').timeout, 5000);
  const file = path.join(vault,'index.sqlite');
  const worker = new Worker([
    "const {workerData,parentPort} = require('node:worker_threads');",
    "const db = new (require('node:sqlite').DatabaseSync)(workerData);",
    "db.exec('BEGIN IMMEDIATE'); parentPort.postMessage('locked');",
    "parentPort.once('message',()=>setTimeout(()=>{db.exec('COMMIT');db.close();},150));",
  ].join('\n'),{eval:true,workerData:file});
  try {
    const [state] = await once(worker,'message');
    assert.equal(state,'locked');
    const control = new DatabaseSync(file);
    try {
      control.exec('PRAGMA busy_timeout=0');
      assert.throws(()=>control.exec('BEGIN IMMEDIATE'), err=>err.errcode===5);
    } finally { control.close(); }
    worker.postMessage('release');
    db.tx(()=>db.run("INSERT INTO marks VALUES('sample','complete')"));
    assert.equal(db.get("SELECT stamp FROM marks WHERE key='sample'").stamp,'complete');
  } finally { await worker.terminate(); }
});

test('同内容两路并发入库，后到的 Windows rename 遇 EPERM，保留一份正确副本与两条文档记录', {timeout:5000}, async t => {
  const {db,a,b,sha,dest} = await fixture(t);
  const both = Promise.withResolvers(), published = Promise.withResolvers();
  const rename = fs.rename;
  let calls = 0;
  t.mock.method(fs,'rename',async (tmp,target)=>{
    assert.equal(target,dest);
    if (++calls===1) {
      await both.promise;
      await rename(tmp,target);
      published.resolve();
    } else {
      both.resolve();
      await published.promise;
      throw Object.assign(Error('busy'),{code:'EPERM'});
    }
  });
  const files = await Promise.all([db.read(a), db.read(b)]);
  for(const file of files) db.tx(()=>db.record(file));
  assert.equal(calls,2);
  assert.equal(db.list().docs.length,2);
  assert.equal(db.get('SELECT count(*) AS n FROM objects').n,1);
  assert.equal(await digestFile(dest),sha);
  assert.deepEqual(await fs.readdir(db.files),[sha.slice(0,2)]);
});

test('索引尚无记录但正确副本已存在时，不重命名或改写该副本', async t => {
  const {db,a,sha,dest} = await fixture(t);
  await fs.mkdir(path.dirname(dest));
  await fs.copyFile(a,dest);
  t.mock.method(fs,'rename',()=>assert.fail('不得改写已有的正确副本'));
  assert.equal((await db.read(a)).sha,sha);
  assert.equal(db.get('SELECT size FROM objects WHERE sha=?',sha).size,4);
});

for (const code of ['EEXIST','EACCES','EPERM','EIO']) {
  test('重命名失败只接受已核实的并发副本，错误码 '+code, async t => {
    const {db,a,sha,dest} = await fixture(t);
    let good=false;
    t.mock.method(fs,'rename',async (_tmp,target)=>{
      assert.equal(target,dest);
      await fs.writeFile(dest,good?'same':'evil');
      throw Object.assign(Error(code),{code});
    });
    await assert.rejects(db.read(a),{code});
    assert.equal(db.get('SELECT count(*) AS n FROM objects').n,0);
    good=true;
    if (code==='EIO') await assert.rejects(db.read(a),{code});
    else assert.equal((await db.read(a)).sha,sha);
    assert.deepEqual(await fs.readdir(db.files),[sha.slice(0,2)]);
  });
}

test('预览索引大小失真时先核对磁盘大小，不能把大文件读进内存', async t => {
  const {db,a,dest} = await fixture(t);
  const ref=db.record(await db.read(a));
  await fs.truncate(dest,1024);
  t.mock.method(fs,'readFile',()=>assert.fail('不应读取超限文件'));
  await assert.rejects(db.resolve(ref,true,{maxBytes:32}),/上限/);
});

test('退出等待已开始的监控留版、手动写入与 SQLite 关闭，重开无残留 part 或丢版', {timeout:10000}, async t => {
  let svc;
  const dir=await scratch(t,()=>svc?.close());
  const live=path.join(dir,'输入'),vault=path.join(dir,'vault');
  await fs.mkdir(live);
  await fs.writeFile(path.join(live,'示例.xlsx'),'data');
  svc=startService(vault,()=>{},()=>{},{settleMs:10});
  const began=Promise.withResolvers(), release=Promise.withResolvers(), manual=Promise.withResolvers();
  const read=svc.db.read.bind(svc.db);
  t.mock.method(svc.db,'read',async(...args)=>{
    const file=await read(...args);
    began.resolve();
    await release.promise;
    return file;
  });
  svc.add(live,'work',['excel']);
  await began.promise;
  const closing=svc.close([manual.promise]);
  assert.equal(svc.close(),closing);
  assert.equal(svc.db.db.isOpen,true);
  release.resolve();
  await svc.quickSave.drain();
  assert.equal(svc.db.db.isOpen,true);
  manual.resolve();
  await closing;
  assert.equal(svc.db.db.isOpen,false);
  const reopened=new TraceStore(vault);
  try {
    assert.equal(reopened.get('PRAGMA integrity_check').integrity_check,'ok');
    assert.equal(reopened.get('SELECT count(*) AS n FROM versions').n,1);
    assert.equal((await reopened.resolve({id:1})).bytes.toString(),'data');
    assert.equal((await fs.readdir(reopened.files)).some(n=>n.endsWith('.part')),false);
  } finally {reopened.close();}
});

test('草稿队列完成、失败及同路径排队后都释放引用', async t => {
  const dir=await scratch(t);
  const queues=[];
  class Tracked extends Map {constructor(){super();queues.push(this);}}
  const {saveDraft}=loadIsolated('draft-save.cjs',{}, {Map:Tracked});
  const file=path.join(dir,'草稿.docx');
  const first=Promise.withResolvers();
  const req={path:file,expect:null,data:Buffer.from('new')};
  const a=saveDraft(req,{afterTemp:()=>first.promise});
  const b=saveDraft(req);
  assert.equal(queues[0].size,1);
  first.resolve();
  assert.equal((await a).ok,true);
  assert.equal((await b).code,'exists');
  assert.equal(queues[0].size,0);
  await assert.rejects(saveDraft({...req,path:path.join(dir,'失败.docx')},
    {afterTemp(){throw Error('模拟中断');}}), /模拟中断/);
  assert.equal(queues[0].size,0);
  assert.deepEqual(await fs.readdir(dir),[path.basename(file)]);
});
