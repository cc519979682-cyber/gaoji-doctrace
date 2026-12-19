'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const childProcess=require('node:child_process');
const {keyOf,stampOf,identityOf,digestFile}=require('./trace-store.cjs');
const {ensureParent}=require('./trace-restore.cjs');
const {defaultProbePath}=require('./trace-wps.cjs');

const stale='原件或历史已经改变。请刷新版本，确认最新内容后再恢复。';
const errors={
  open:'原件可能仍在使用。请先保存并关闭这份文件，再点「恢复到这一版」。',
  busy:'暂时无法确认 WPS / Office 的打开状态。请保存并关闭这份文件后重试。',
  changed:stale,
  denied:'原件只读或没有替换权限，请另存副本。',
  unsafe:'无法安全替换该文件，请检查原件、权限和目录，或另存副本。',
  unsupported:'此位置可能不支持安全替换，原件内容已核对未变。请另存副本，网络盘请检查共享权限。',
  verify:'替换结果需要核对。请先检查原路径和历史版本，暂勿再次恢复。',
};

function helper(mode,request) {
  if(process.platform!=='win32')throw Error('原位恢复目前仅支持 Windows，请另存副本。');
  const exe=path.join(path.dirname(defaultProbePath()),'history-restore.exe');
  return new Promise((resolve,reject)=>{
    // The Office probe has a deadline. Never kill a replacement in progress.
    const proc=childProcess.execFile(exe,[mode],{windowsHide:true,encoding:'utf8',
      timeout:mode==='--check-open'?7000:0,maxBuffer:2048},(err,out)=>{
      const code=err?(mode==='--check-open'?'busy':'verify'):out.trim();
      if(code==='ok')resolve();
      else reject(Error(code==='verify' && request.backup
        ? errors.verify+' 原件可能保留在 '+request.backup
        : Object.hasOwn(errors,code)?errors[code]:errors.unsafe));
    });
    proc.stdin.on('error',()=>{});
    proc.stdin.end(JSON.stringify(request)+'\n','utf8');
  });
}

async function unlocked(dest) {
  const name=path.basename(dest),dir=path.dirname(dest);
  const markers=new Set(['~$'+name,'.~lock.'+name+'#','.~'+name]);
  if(/\.do[ct]/i.test(name))markers.add('~$'+name.slice(2));
  for(const marker of markers) {
    const lock=await fs.lstat(path.join(dir,marker)).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(lock)throw Error(errors.open);
  }
}

function rollbackInfo(db,ref,owner) {
  if(!ref||![ref.doc,ref.id,ref.head].every(x=>Number.isSafeInteger(x)&&x>0))throw Error(stale);
  const d=db.get("SELECT * FROM docs d WHERE id=? AND path<>'' AND NOT EXISTS " +
    "(SELECT 1 FROM deletions WHERE doc=d.id AND resolvedAt IS NULL)",ref.doc);
  if(!d || !owner(d.path) || !path.isAbsolute(d.path) || d.key!==keyOf(d.path) || db.protects(d.path))
    throw Error('只可恢复正在监控的工作稿。原件缺失时请去「已删除文件」。');
  if(/\.(dwg|dxf)$/i.test(d.path))throw Error('图纸请另存副本，不可覆盖当前文件。');
  const head=db.latest(d.id);
  const v=db.get('SELECT id,seq,sha,name FROM versions WHERE doc=? AND id=?',d.id,ref.id);
  if(!v || head?.id!==ref.head || v.seq>=head.seq || !d.stamp ||
      path.extname(v.name).toLowerCase()!==path.extname(d.path).toLowerCase())throw Error(stale);
  return {doc:d.id,path:d.path,name:d.name,stamp:d.stamp,identity:d.fileId,
    head:head.id,current:head.seq,before:head.sha,id:v.id,seq:v.seq,after:v.sha};
}

async function checkOriginal(db,item,source,check) {
  const dest=item.path;
  await ensureParent(dest,source,check,false);
  const real=await fs.realpath(dest);
  if(db.protects(real))throw Error(errors.unsafe);
  const st=await fs.lstat(dest,{bigint:true});
  if(!st.isFile() || st.nlink>1n || stampOf(st)!==item.stamp ||
      (item.identity && item.identity!==identityOf(st)))throw Error(stale);
  await unlocked(dest);
  check();
  return real;
}

// Only called after the native dialog has confirmed this exact path, version and head.
// No renderer can provide a destination, choose a replacement binary or skip the prompt.
async function rollback(db,item,source,check,beginCommit) {
  const dest=item.path;
  let real;
  try { real=await checkOriginal(db,item,source,check); }
  catch(e) {if(e.code)throw Error('原件不可用，请检查文件位置和网络。');throw e;}
  const [current,snap]=await Promise.all([item.head,item.id].map(id=>db.resolve({type:'version',id},false)));
  if(current.sha!==item.before || snap.sha!==item.after)throw Error(stale);
  if(await digestFile(dest)!==current.sha)throw Error(stale);
  check();
  const temp=path.join(path.dirname(dest),'.doctrace-'+randomUUID()+'.part');
  const backup=temp+'.previous';
  let created=false,swapped=false,committed=false;
  try {
    const out=await fs.open(temp,'wx');
    created=true;
    try {
      await out.writeFile(require('node:fs').createReadStream(snap.path));
      await out.sync();
    } finally {await out.close();}
    if(await digestFile(temp)!==snap.sha)throw Error('临时副本校验未通过，已停止恢复。');
    await helper('--check-open',{dest});
    if(real!==await checkOriginal(db,item,source,check))throw Error(stale);
    check();
    beginCommit();
    await helper('--replace',{dest,temp,backup,before:item.before,after:item.after});
    swapped=true;
    const st=await fs.lstat(dest,{bigint:true});
    if(!st.isFile() || !(await fs.lstat(backup)).isFile() ||
        await digestFile(backup)!==item.before || await digestFile(dest)!==item.after ||
        stampOf(st)!==stampOf(await fs.lstat(dest,{bigint:true})))throw Error(errors.verify);
    check();
    const result=db.tx(()=>{
      const file={p:dest,name:item.name,sha:item.after,mtime:Math.round(Number(st.mtimeNs)/1e6),
        sig:db.feature(item.after),workStamp:stampOf(st),fileId:identityOf(st),rollback:item.seq};
      const saved=db.record(file);
      if(saved.doc!==item.doc || saved.seq!==item.current+1)throw Error(stale);
      return saved;
    });
    committed=true;
    let warning='';
    try {await fs.unlink(backup);}catch{warning='已恢复，原目录还有一份临时备份 '+backup;}
    return {...result,from:item.seq,warning};
  } catch(e) {
    const kept=await fs.lstat(backup).catch(()=>null);
    if(!committed && (swapped || kept))
      throw Error(errors.verify+(kept?' 已保留替换前文件 '+backup:''));
    if(e.code==='EBUSY'||e.code==='EPERM')throw Error(errors.open);
    if(e.code==='EACCES')throw Error(errors.denied);
    throw e;
  } finally {
    if(created && !swapped)await fs.unlink(temp).catch(()=>{});
  }
}

module.exports={rollbackInfo,rollback,helper};
