'use strict';
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const {keyOf,under,validName,stampOf,identityOf}=require('./trace-store.cjs');
const {ignored}=require('./trace-formats.cjs');

// 只有仍在监控范围内的工作稿可回到原处。路径完全来自数据库。
function covers(source,p) {
  if(!source || source.role!=='work' || !under(p,source.path) || !validName(p,source.formats))return false;
  const relative=path.relative(source.path,p);
  return !relative || !relative.split(path.sep).some(ignored);
}

async function ensureParent(p,source,check,create=true) {
  const parent=path.dirname(p);
  const root=keyOf(source.path)===keyOf(p)?parent:source.path;
  const rel=path.relative(root,parent);
  if(!under(parent,root) || path.isAbsolute(rel))throw Error('无法定位原文件夹。');
  let current=root;
  // 不重建监控根或单文件的父目录。逐级检查，避免写进后来放置的目录联接。
  for(const part of ['',...(rel?rel.split(path.sep):[])]) {
    if(part)current=path.join(current,part);
    let stat;
    try {stat=await fsp.lstat(current);}
    catch(e) {
      if(!part||!create)throw Error('原位置暂时不可用，请检查 NAS 连接或另存副本。');
      if(e.code!=='ENOENT')throw e;
      check();
      try {await fsp.mkdir(current);}catch(err){if(err.code!=='EEXIST')throw err;}
      stat=await fsp.lstat(current);
    }
    if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('原文件夹已改变或含目录联接，请另存副本。');
  }
}

// 只允许创建新文件。禁止用覆盖、删除后重试等方式处理并发写入。
async function recover(db,item,source,check) {
  const p=item.path;
  if(!covers(source,p)||!path.isAbsolute(p)||db.protects(p))throw Error('请核实监控位置，或将该版本另存副本。');
  const snapshot=await db.resolve({type:'version',id:item.id},false);
  if(snapshot.sha!==item.sha || path.extname(snapshot.name).toLowerCase()!==path.extname(p).toLowerCase())
    throw Error('所选版本和原文件不匹配。');
  await ensureParent(p,source,check);
  const end=await db.publishCopy(snapshot,p,check);
  const info=await fsp.lstat(p,{bigint:true});
  if(stampOf(info)!==stampOf(end))throw Error('原件刚有变化，请重新检查。');
  const sha=snapshot.sha;
  check();
  db.tx(()=>db.record({p,name:path.basename(p),sha,sig:db.feature(sha),mtime:Math.round(end.mtimeMs),
    workStamp:stampOf(end),fileId:identityOf(info),restoredVersion:item.id,restoredSeq:item.seq}));
  return p;
}
module.exports={covers,recover,ensureParent};
