'use strict';
const {test}=require('node:test');
const {fixtureLink}=require('./trace-test-support.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {startService}=require('../electron/trace-service.cjs');
const {TraceStore}=require('../electron/trace-store.cjs');

async function fixture(t) {
  const work=require('node:os').tmpdir();
  const tmp=await fs.mkdtemp(path.join(work,'retained-'));
  const live=path.join(tmp,'项目'), vault=path.join(tmp,'本机历史');
  const folder=path.join(live,'进度'),p=path.join(folder,'工程进度.xlsx');
  const events=[];
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(p,'V1');
  const open=()=>startService(vault,()=>{},()=>{},{intervalMs:60000,settleMs:25,missingDelayMs:90,onDeleted:e=>events.push(e)});
  const ctx={live,vault,folder,p,tmp,events,service:open(),open};
  t.after(async()=>{
    await ctx.service.close();
    assert.equal(path.dirname(await fs.realpath(tmp)),await fs.realpath(work));
    assert.match(path.basename(tmp),/^retained-[a-z0-9]+$/i);
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});
  });
  ctx.service.add(live,'work',['excel']);
  await ctx.service.rescan();
  ctx.doc=ctx.service.list().docs[0].id;
  return ctx;
}
async function missing(s) {
  await s.rescan();
  for(let i=0;i<80;i++) {
    const doc=s.list().docs.find(d=>d.deletedAt!=null);
    if(doc)return doc;
    await delay(25);
  }
  assert.fail('缺失未确认');
}

test('新旧文件按修改时间排列，同内容时间更新不增加版本，迁移前旧记录仍可排序',async t=>{
  const {service:s,live,p,doc}=await fixture(t);
  const other=path.join(live,'后收录的旧文件.xlsx');
  await fs.writeFile(other,'other');
  await fs.utimes(other,1600000000,1600000000);
  await s.rescan();
  assert.equal(s.list().docs[0].id,doc);
  s.db.run('UPDATE docs SET modifiedAt=NULL');
  assert.equal(s.list().docs[0].id,doc);
  await fs.utimes(p,1500000000,1500000000);
  await s.rescan();
  const list=s.list().docs;
  assert.equal(list[1].id,doc);
  assert.equal(list[1].mtime,1500000000000);
  assert.equal(s.db.versions(doc)[0].mtime,list[1].mtime);
  assert.equal(s.db.versions(doc).length,1);
});

test('删除可跨重启保留，父目录被移走后确认恢复 V1，V2 仍保留，重复恢复拒绝',async t=>{
  const ctx=await fixture(t);
  const {service:s,p,folder,doc,events}=ctx;
  await fs.writeFile(p,'new-v2');
  await s.rescan();
  const [latest,first]=s.db.versions(doc);
  await fs.rename(folder,path.join(ctx.tmp,'移出的文件夹'));
  const d=await missing(s);
  assert.equal(d.path,p);
  assert.equal(d.canRestore,true);
  assert.equal(events.length,1);
  await s.close();
  const restart=ctx.service=ctx.open();
  await restart.rescan();
  assert.equal(restart.list().docs[0].deletedAt,d.deletedAt);
  assert.equal(events.length,1);
  await assert.rejects(restart.restoreOriginal({doc:doc+10,id:first.id}));
  const ref={doc,id:first.id};
  const event=restart.restoreInfo(ref).event;
  await assert.rejects(restart.restoreOriginal(ref,event+1),/状态/);
  assert.equal(await restart.restoreOriginal(ref,event),p);
  assert.equal(await fs.readFile(p,'utf8'),'V1');
  await restart.rescan();
  assert.equal(restart.list().docs[0].deletedAt,null);
  assert.equal(restart.db.versions(doc).length,3);
  assert.equal((await restart.db.resolve({id:latest.id})).bytes.toString(),'new-v2');
  assert.equal(restart.db.get('SELECT restoredVersion FROM deletions WHERE doc=?',doc).restoredVersion,first.id);
  await assert.rejects(restart.restoreOriginal(ref));
  assert.equal(await fs.readFile(p,'utf8'),'V1');
});

test('同名文件被别人放回时拒绝写入，停止监控后只允许另存',async t=>{
  const {service:s,live,p,tmp,doc}=await fixture(t);
  const ref={doc,id:s.db.latest(doc).id};
  await fs.unlink(p);
  await missing(s);
  await fs.writeFile(p,'同事放回的不同内容',{flag:'wx'});
  await assert.rejects(s.restoreOriginal(ref));
  assert.equal(await fs.readFile(p,'utf8'),'同事放回的不同内容');
  await s.rescan();
  assert.equal(s.list().docs[0].deletedAt,null);
  await fs.unlink(p);
  await missing(s);
  s.remove(live);
  assert.equal(s.list().docs[0].canRestore,false);
  await assert.rejects(s.restoreOriginal(ref));
  const backup=path.join(tmp,'另存的副本.xlsx');
  await s.db.restore(ref,backup);
  assert.equal(await fs.readFile(backup,'utf8'),'V1');
  await assert.rejects(fs.stat(p),{code:'ENOENT'});
});

test('监控根离线不创建目录，拒绝向被替换的联接目录恢复',async t=>{
  const {service:s,live,folder,p,tmp,doc}=await fixture(t);
  const ref={doc,id:s.db.latest(doc).id};
  const outside=path.join(tmp,'其他目录'),away=path.join(tmp,'离线');
  await fs.mkdir(outside);
  await fs.unlink(p);
  await missing(s);
  await fs.rename(live,away);
  await assert.rejects(s.restoreOriginal(ref),/不可用/);
  await assert.rejects(fs.stat(live),{code:'ENOENT'});
  await fs.rename(away,live);
  await fs.rename(folder,path.join(tmp,'旧目录'));
  await fixtureLink(outside,folder,process.platform==='win32'?'junction':'dir');
  await assert.rejects(s.restoreOriginal(ref),/联接/);
  assert.deepEqual(await fs.readdir(outside),[]);
  await fs.unlink(folder);
});

test('损坏快照不会写入原路径，单文件删除记录可经重启后重新放回清除',async t=>{
  const ctx=await fixture(t);
  const {service:s,p,doc,live,vault}=ctx;
  const ref={doc,id:s.db.latest(doc).id};
  const bytes=await fs.readFile(p);
  s.remove(live);
  s.add(p,'work',['excel']);
  await s.rescan();
  await fs.unlink(p);
  await missing(s);
  await fs.writeFile(s.db.snapshot(ref).path,'损坏');
  await assert.rejects(s.restoreOriginal(ref),/校验/);
  await assert.rejects(fs.stat(p),{code:'ENOENT'});
  await s.close();
  await fs.writeFile(p,bytes);
  const restart=ctx.service=ctx.open();
  await restart.rescan();
  assert.equal(restart.list().docs[0].deletedAt,null);
  assert.equal(restart.list().docs[0].count,1);
  assert.deepEqual((await restart.db.resolve(ref)).bytes,bytes);
  await restart.close();
  const store=new TraceStore(vault);
  try{assert.equal(store.list().docs[0].deletedAt,null);}finally{store.close();}
});

test('恢复准备期间停止监控，撤销发布并保留删除记录和原有历史',async t=>{
  const { service:s, p, folder, live, doc }=await fixture(t);
  const ref={doc,id:s.db.latest(doc).id};
  await fs.unlink(p);
  await missing(s);
  const open=fs.open;
  t.mock.method(fs,'open',async (...args)=>{
    const handle=await open(...args);
    if(args[1]==='wx')s.remove(live);
    return handle;
  });
  await assert.rejects(s.restoreOriginal(ref),/状态已经改变/);
  assert.deepEqual(await fs.readdir(folder),[]);
  assert.ok(s.list().docs[0].deletedAt);
  assert.equal((await s.db.resolve(ref)).bytes.toString(),'V1');
});

test('正常恢复后编辑文件不会改动历史对象，修改时间与所选版本相符',async t=>{
  const { service:s, p, doc }=await fixture(t);
  const {id,mtime}=s.db.latest(doc);
  await fs.unlink(p);
  await missing(s);
  await s.restoreOriginal({doc,id});
  assert.ok(Math.abs((await fs.stat(p)).mtimeMs-mtime)<2);
  await fs.writeFile(p,'V2');
  await s.rescan();
  assert.equal((await s.db.resolve({id})).bytes.toString(),'V1');
  assert.equal(s.db.latest(doc).seq,2);
});
