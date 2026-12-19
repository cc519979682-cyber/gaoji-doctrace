'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { auditVault } = require('../electron/trace-audit.cjs');
const { startService } = require('../electron/trace-service.cjs');

async function sample(t) {
  const work = require('node:os').tmpdir();
  const dir = await fs.mkdtemp(path.join(work,'test-audit-'));
  const vault = path.join(dir,'vault');
  const svc = startService(vault,()=>{},()=>{}), db = svc.db;
  t.after(async()=>{
    await svc.close();
    assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(work));
    assert.match(path.basename(dir),/^test-audit-[a-z0-9]+$/i);
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  async function write(name,bytes,mail=false){
    const file = path.join(dir,name+'.xlsx');
    await fs.writeFile(file,bytes);
    const object = await db.read(file);
    const ref = mail ? await db.receive(object,true) : db.record(object);
    return {...ref,path:file,sha:object.sha,bin:db.objectPath(object.sha)};
  }
  return {vault,svc,db,write};
}

test('校验按内容去重，只读本机库，可复查旧版、来稿和遗留的 docx 副本',async t=>{
  const {vault,write,db}=await sample(t);
  const a=await write('清单','101');
  const b=await write('清单','102');
  await write('副本','102');
  const m=await write('来稿','103',true);
  const old=a.bin.replace(/\.bin$/,'.docx');
  await fs.rename(a.bin,old);
  await fs.unlink(b.path);
  const check=await auditVault(vault);
  assert.equal(check.done,3);
  assert.equal(check.bytes,9);
  assert.equal(check.errors,0);
  await fs.writeFile(old,'202');
  await fs.unlink(m.bin);
  db.run('UPDATE objects SET md5=? WHERE sha=?','0'.repeat(32),b.sha);
  const next=await auditVault(vault);
  assert.equal(next.errors,3);
  assert.equal(next.issues.find(i=>i.doc===a.doc&&i.id===a.id).seq,1);
  assert.equal(next.issues.find(i=>!i.doc).name,'来稿.xlsx');
  assert.ok(next.issues.some(i=>i.problem.includes('MD5')));
  assert.equal(await fs.readFile(old,'utf8'),'202');
  await assert.rejects(fs.stat(m.bin),{code:'ENOENT'});
  assert.equal(db.get('SELECT md5 FROM objects WHERE sha=?',b.sha).md5,'0'.repeat(32));
});

test('只有当前未删除工作稿的最新内容相同才入组，旧备注可定位且不向列表发送原始摘要',async t=>{
  const {write,svc,db}=await sample(t);
  const old=await write('合同','A');
  db.note(old.id,'已发监理');
  const a=await write('合同','B');
  const b=await write('复核','B');
  const c=await write('旧稿','A');
  const find=id=>svc.list().docs.find(doc=>doc.id===id);
  assert.equal(find(a.doc).sameGroup,find(b.doc).sameGroup);
  assert.ok(find(a.doc).sameGroup);
  assert.equal(find(c.doc).sameGroup,undefined);
  assert.equal(find(a.doc).historyHints[0].id,old.id);
  assert.equal(find(a.doc).latestSha,undefined);
  db.markMissing(b.path,path.dirname(b.path),Date.now());
  assert.equal(find(a.doc).sameGroup,undefined);
  assert.equal(find(b.doc).sameGroup,undefined);
});
