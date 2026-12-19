'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const {TraceStore,keyOf,identityOf,digestFile}=require('../electron/trace-store.cjs');
const {startService}=require('../electron/trace-service.cjs');
const {searchActiveDocs}=require('../electron/trace-wps.cjs');
const {helper}=require('../electron/trace-rollback.cjs');
const childProcess=require('node:child_process');
const {nativeFixture}=require('./trace-native-fixture.cjs');

const win={skip:process.platform!=='win32'};
async function fixture(t) {
  const base=require('node:os').tmpdir();
  const root=await fs.mkdtemp(path.join(base,'doctrace-history-'));
  const dir=path.join(root,'工作稿'),vault=path.join(root,'vault');
  const a=path.join(dir,'原表.xlsx'),b=path.join(dir,'改名表.xlsx');
  await fs.mkdir(dir);
  const connect=()=>startService(vault,()=>{},()=>{},{settleMs:15,missingDelayMs:50,intervalMs:60000});
  const s=connect();
  let current=s;
  t.after(async()=>{
    await current.close();
    assert.equal(path.dirname(root),base);
    assert.match(path.basename(root),/^doctrace-history-[A-Za-z0-9]+$/);
    await fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:70});
  });
  // No test may enumerate live Office sessions. Only the final replace uses
  // the production executable, and both operands belong to this fixture.
  const run=childProcess.execFile;
  let offline;
  t.mock.method(childProcess,'execFile',(exe,args,opts,cb)=>{
    assert.equal(path.basename(exe),'history-restore.exe');
    if(args[0]==='--check-open'){
      offline??=nativeFixture(root)('HistoryRestore','offline-restore.exe',
        [path.resolve(__dirname,'../electron/history-restore.cs')]);
      return run(offline,args,opts,cb);
    }
    assert.deepEqual(args,['--replace']);
    return run(exe,args,opts,cb);
  });
  await fs.writeFile(a,'第一次');
  s.add(dir,'work',['excel','word','pdf']);
  await s.rescan();
  await fs.writeFile(a,'第二次');
  await s.rescan();
  const doc=s.list().docs[0].id;
  const [head,first]=s.db.versions(doc);
  assert.equal(head.seq,2);
  const ref={doc,id:first.id,head:head.id};
  const reopen=async()=>{await current.close();current=connect();await current.rescan();return current;};
  return {s,dir,root,vault,a,b,doc,head,first,ref,reopen};
}

async function missing(s,id) {
  for(let i=0;i<12;i++) {
    await s.rescan();
    if(s.list().docs.find(x=>x.id===id)?.deletedAt)return;
    await wait(60);
  }
  assert.fail('未确认删除');
}

test('标记可多选、取消、自定义，不改变已有备注、文件与历史版本，重启可搜索',async t=>{
  const {s,a,ref,reopen}=await fixture(t);
  const mtime=(await fs.stat(a)).mtimeMs;
  s.db.note(ref.id,'核对工程量');
  for(const label of ['已发监理','已发老板','已发监理','  二期结算  '])s.tag({...ref,label,add:true});
  s.tag({...ref,label:'已发老板',add:false});
  assert.throws(()=>s.tag({...ref,doc:999,label:'标签',add:true}),/版本/);
  assert.throws(()=>s.tag({...ref,label:' '.repeat(10),add:true}),/标记/);
  assert.throws(()=>s.tag({...ref,label:'长'.repeat(31),add:true}),/标记/);
  const r=await reopen(),vs=r.db.versions(ref.doc);
  assert.equal(vs.length,2);
  assert.deepEqual(vs[1].labels,['已发监理','二期结算']);
  assert.equal(vs[1].note,'核对工程量');
  assert.deepEqual(r.list().docs[0].historyHints[0].labels,vs[1].labels);
  assert.equal(searchActiveDocs(r.db,'原表 监理 结算')[0].id,ref.doc);
  assert.equal(searchActiveDocs(r.db,'已发老板').length,0);
  assert.equal((await fs.stat(a)).mtimeMs,mtime);
});

test('64 位身份不舍入，缺少有效身份或硬链接时不自动判断',()=>{
  const st={dev:1n,ino:9007199254740992n,birthtimeNs:123n,nlink:1n};
  assert.notEqual(identityOf(st),identityOf({...st,ino:st.ino+1n}));
  for(const changes of [{ino:0n},{nlink:2n},{birthtimeNs:0n}])assert.equal(identityOf({...st,...changes}),'');
});

test('改名和整层目录移动沿用同一历史，旧位置新建文件独立收录',async t=>{
  const {s,doc,dir,a,b,ref,reopen}=await fixture(t);
  s.tag({...ref,label:'最终定稿',add:true});
  await fs.rename(a,b);
  await s.rescan();
  assert.equal(s.list().docs.length,1);
  assert.equal(s.list().docs[0].path,b);
  assert.equal(s.list().docs[0].id,doc);
  assert.equal(s.db.versions(doc).length,2);
  const sub=path.join(dir,'归档'),sub2=path.join(dir,'计价');
  await fs.mkdir(sub);
  await fs.rename(b,path.join(sub,path.basename(b)));
  await s.rescan();
  await fs.rename(sub,sub2);
  const final=path.join(sub2,path.basename(b));
  await s.rescan();
  await fs.writeFile(final,'第三次');
  await fs.writeFile(a,'另一个项目');
  const r=await reopen(),docs=r.list().docs;
  assert.equal(docs.length,2);
  const moved=docs.find(x=>x.id===doc);
  assert.equal(moved.path,final);
  assert.equal(moved.count,3);
  assert.equal(moved.deletedAt,null);
  assert.equal(moved.oldPaths.length,3);
  assert.deepEqual(r.db.versions(doc).at(-1).labels,['最终定稿']);
  assert.equal(docs.find(x=>x.path===a).count,1);
  assert.equal(r.list().mail.length,0);
});

test('监控正在核实改名时退出，重开仍是原来的两版历史',{timeout:6000},async t=>{
  const {s,doc,a,b,reopen}=await fixture(t);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const read=s.db.read.bind(s.db);
  t.mock.method(s.db,'read',async(p,options)=>{
    const file=await read(p,options);
    if(p===b){started.resolve();await release.promise;}
    return file;
  });
  await fs.rename(a,b);
  const scanning=s.rescan();
  await started.promise;
  const closed=s.close();
  release.resolve();
  await Promise.all([scanning,closed]);
  const r=await reopen();
  assert.deepEqual(r.list().docs.map(d=>[d.id,d.path,d.count]),[[doc,b,2]]);
});

test('关闭后离线改名可接续，副本和同名重建不猜测为移动',async t=>{
  const {s,doc,a,b,reopen}=await fixture(t);
  await s.close();
  await fs.rename(a,b);
  const r=await reopen();
  assert.equal(r.list().docs[0].id,doc);
  assert.equal(r.list().docs[0].path,b);
  await fs.copyFile(b,a);
  await r.rescan();
  assert.equal(r.list().docs.length,2);
  assert.ok(r.list().docs.every(d=>!d.possibleMoves));
  assert.equal(r.db.versions(doc).length,2);
});

test('内容相同身份不同，保留两份直到用户确认。接续后保留标记、备注及存档，旧位置不重建',async t=>{
  const {s,doc,a,b,ref,reopen}=await fixture(t);
  await fs.copyFile(a,b);
  await fs.unlink(a);
  await missing(s,doc);
  let r=await reopen();
  const d=r.list().docs.find(x=>x.path===b);
  const m=d.possibleMoves[0];
  assert.equal(m.oldDoc,doc);
  assert.equal(m.newDoc,d.id);
  r.db.note(m.firstVersion,'新位置备注');
  r.tag({...ref,label:'已发甲方',add:true});
  await fs.writeFile(b,'新位置第三次');
  await r.rescan();
  assert.throws(()=>r.moveInfo(m),/变化/);
  const next=r.possibleMoves(d.id)[0];
  const before=await digestFile(b);
  const saved=await r.joinMove(next);
  assert.equal(saved.doc,doc);
  assert.equal(saved.seq,4);
  assert.equal(await digestFile(b),before);
  await assert.rejects(fs.stat(a),{code:'ENOENT'});
  r=await reopen();
  assert.equal(r.list().docs.length,1);
  assert.equal(r.list().docs[0].path,b);
  assert.equal(r.list().docs[0].deletedAt,null);
  const vs=r.db.versions(doc);
  assert.deepEqual(vs.map(x=>x.seq),[4,3,2,1]);
  assert.deepEqual(vs.at(-1).labels,['已发甲方']);
  assert.equal(vs[1].note,'新位置备注');
  assert.deepEqual(r.db.all('PRAGMA foreign_key_check'),[]);
  assert.ok(r.list().mail.every(mail=>mail.hits.every(h=>h.doc!==d.id)));
});

test('接续后同一来稿只保留每份工作稿的最佳命中，优先精确、再高分、同分取新版',async t=>{
  const {s,doc,a,b,root,reopen}=await fixture(t);
  await fs.copyFile(a,b);
  await fs.unlink(a);
  await missing(s,doc);
  const moved=s.list().docs.find(d=>d.path===b).possibleMoves[0];
  const [older]=s.db.versions(doc), [newer]=s.db.versions(moved.newDoc);
  const mailFile=path.join(root,'模拟来稿.xlsx');
  await fs.copyFile(b,mailFile);
  const mail=await s.db.read(mailFile);
  const ids=[];
  for(const [oldKind,oldScore,newKind,newScore] of [
    ['exact',1,'similar',1],['similar',0.72,'similar',0.89],['exact',1,'exact',1]
  ]){
    const hits=[
      {id:newer.id,doc:moved.newDoc,seq:1,kind:newKind,score:newScore,summary:'新'},
      {id:older.id,doc,seq:2,kind:oldKind,score:oldScore,summary:'旧'},
    ];
    ids.push(s.db.run('INSERT INTO mail(path,name,sha,mtime,saved,hits) VALUES(?,?,?,?,?,?)',
      mail.p,mail.name,mail.sha,mail.mtime,Date.now(),JSON.stringify(hits)).lastInsertRowid);
  }
  await s.joinMove(moved);
  const r=await reopen();
  const rows=ids.map(id=>JSON.parse(r.db.get('SELECT hits FROM mail WHERE id=?',id).hits));
  assert.deepEqual(rows.map(x=>x.length),[1,1,1]);
  assert.deepEqual(rows.map(([h])=>[h.doc,h.id,h.seq,h.atLatest]),[
    [doc,older.id,2,newer.id],[doc,newer.id,3,newer.id],[doc,newer.id,3,newer.id],
  ]);
});

test('旧位置重新出现时拒绝合并，分开保留选择跨重启生效',async t=>{
  const {s,doc,a,b,reopen}=await fixture(t);
  await fs.copyFile(a,b);await fs.unlink(a);
  await missing(s,doc);
  const m=s.list().docs.find(d=>d.path===b).possibleMoves[0];
  await fs.writeFile(a,'别的表格');
  await assert.rejects(Promise.resolve().then(()=>s.joinMove(m)),/还有文件|变化/);
  await s.rescan();
  assert.equal(s.list().docs.length,2);
  const c=a+'.xlsx';
  await fs.copyFile(b,c);await fs.unlink(b);
  await missing(s,m.newDoc);
  const n=s.list().docs.find(d=>d.path===c).possibleMoves[0];
  s.dismissMove(n);
  const r=await reopen();
  assert.equal(r.possibleMoves(n.newDoc).length,0);
  assert.equal(r.list().docs.length,3);
});

test('恢复 V1 生成 V3，保留 V2，能再次恢复 V2，监控补扫无额外版本',win,async t=>{
  const {s,ref,doc,dir,a,head,first,reopen}=await fixture(t);
  const result=await s.rollback(s.rollbackInfo(ref));
  assert.equal(result.seq,3);
  assert.equal(await fs.readFile(a,'utf8'),'第一次');
  await s.rescan();
  assert.equal(s.db.versions(doc).length,3);
  assert.match(s.db.latest(doc).summary,/从 V1.*V2/);
  assert.equal((await s.db.resolve({id:head.id})).bytes.toString(),'第二次');
  assert.throws(()=>s.rollbackInfo(ref),/改变/);
  const next=await s.rollback(s.rollbackInfo({doc,id:head.id,head:result.id}));
  assert.equal(next.seq,4);
  assert.equal(await fs.readFile(a,'utf8'),'第二次');
  assert.deepEqual(await fs.readdir(dir),[path.basename(a)]);
  const r=await reopen();
  assert.deepEqual(r.db.versions(doc).map(x=>x.seq),[4,3,2,1]);
  assert.equal((await r.db.resolve({id:first.id})).bytes.toString(),'第一次');
});

test('禁止错配、恢复当前版本、停止监控后恢复、文件变化后恢复',win,async t=>{
  const {s,ref,dir,a}=await fixture(t);
  assert.throws(()=>s.rollbackInfo({...ref,doc:999}));
  assert.throws(()=>s.rollbackInfo({...ref,id:ref.head}));
  const item=s.rollbackInfo(ref);
  await fs.writeFile(a,'别人保存的修改');
  await assert.rejects(Promise.resolve().then(()=>s.rollback(item)),/改变/);
  assert.equal(await fs.readFile(a,'utf8'),'别人保存的修改');
  await s.rescan();
  s.remove(dir);
  assert.throws(()=>s.rollbackInfo(ref),/监控/);
});

test('原件使用中、历史损坏、当前备份损坏都不得覆盖',win,async t=>{
  const {s,ref,dir,a}=await fixture(t);
  const item=s.rollbackInfo(ref);
  const lock=path.join(dir,'~$'+path.basename(a));
  await fs.writeFile(lock,'busy');
  await assert.rejects(s.rollback(item),/使用/);
  await fs.unlink(lock);
  for(const id of [ref.id,ref.head]) {
    const snap=s.db.snapshot({id}),bytes=await fs.readFile(snap.path);
    await fs.writeFile(snap.path,'损坏');
    await assert.rejects(s.rollback(item),/校验/);
    await fs.writeFile(snap.path,bytes);
  }
  assert.equal(await fs.readFile(a,'utf8'),'第二次');
  assert.deepEqual(await fs.readdir(dir),[path.basename(a)]);
});

test('Windows 最终替换时再核对磁盘内容，拒绝未见修改及被占用的工作稿',win,async t=>{
  const {s,ref,dir,a}=await fixture(t);
  const item=s.rollbackInfo(ref),temp=path.join(dir,'.doctrace-fixture.part');
  const request={...item,temp,backup:temp+'.previous',dest:a};
  await fs.writeFile(temp,'第一次');
  const keep=await fs.open(a,'r');
  try{await assert.rejects(helper('--replace',request),/使用/);}finally{await keep.close();}
  await fs.writeFile(a,'另一次');
  await assert.rejects(helper('--replace',request),/改变/);
  assert.equal(await fs.readFile(a,'utf8'),'另一次');
  await assert.rejects(fs.stat(request.backup),{code:'ENOENT'});
});

test('0.9 索引原位升级保留版本并补齐身份，不用重新下载相同文件',async t=>{
  const {s,ref,vault,a,reopen}=await fixture(t);
  s.db.note(ref.id,'原有备注');
  await s.close();
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(vault,'index.sqlite'));
  db.exec('DROP INDEX file_identity; ALTER TABLE docs DROP COLUMN fileId; ALTER TABLE versions DROP COLUMN labels; DROP TABLE dismissed_moves; DROP TABLE moves;');
  db.close();
  let reads=0;
  const read=TraceStore.prototype.read;
  t.mock.method(TraceStore.prototype,'read',async function(...args){reads++;return read.apply(this,args);});
  const r=await reopen();
  assert.equal(r.db.versions(ref.doc)[1].note,'原有备注');
  assert.deepEqual(r.db.versions(ref.doc)[1].labels,[]);
  assert.equal(reads,0);
  assert.equal(r.db.get('SELECT fileId FROM docs WHERE key=?',keyOf(a)).fileId,identityOf(await fs.lstat(a,{bigint:true})));
});
