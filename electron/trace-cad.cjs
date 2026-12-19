'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {normalizeKey}=require('./trace-wps.cjs');
const {covers}=require('./trace-restore.cjs');
const drawing=p=>/\.(dwg|dxf)$/i.test(p);
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join('/');
const stat=p=>fs.lstat(p,{bigint:true});

// Do not use TraceStore.read: even an unrecorded read there publishes an object.
async function fingerprint(file,signal) {
  const start=await stat(file);
  if(!start.isFile() || start.size===0n)throw Error('not stable');
  const token=stamp(start);
  await delay(160,undefined,{signal});
  const handle=await fs.open(file,'r');
  try {
    const same=async()=>stamp(await handle.stat({bigint:true}))===token;
    if(!await same())throw Error('changed');
    const hash=crypto.createHash('sha256');
    let bytes=0n;
    for await(const chunk of handle.createReadStream({highWaterMark:1024*1024,autoClose:false,signal})){
      bytes+=BigInt(chunk.length);hash.update(chunk);
    }
    if(signal.aborted || bytes!==start.size || !await same() || stamp(await stat(file))!==token)throw Error('changed');
    return {token,sha:hash.digest('hex')};
  } finally {await handle.close();}
}

function identify(db,m) {
  const file=m.path,key=normalizeKey(file);
  if(!key || !drawing(key) || (m.name && path.win32.basename(key)!==m.name.normalize('NFC').toLowerCase()))return null;
  const keys=new Set([key]);
  for(const alias of [m.unc,m.mapped]) {
    const k=normalizeKey(alias);
    if(k && path.win32.basename(k)===path.win32.basename(key))keys.add(k);
  }
  const hits=[];
  for(const k of keys){
    const d=db.get('SELECT id,path,EXISTS(SELECT 1 FROM deletions WHERE doc=docs.id AND resolvedAt IS NULL) AS missing FROM docs WHERE key=?',k);
    if(d && normalizeKey(d.path)===k)hits.push(d);
  }
  if(hits.length>1)return null;
  if(!hits.length)return {tracked:db.roots().some(r=>[...keys].some(k=>covers(r,k)))};
  const d=hits[0];
  return {...d,tracked:db.roots().some(r=>covers(r,d.path))};
}
function message(db,m,proof) {
  const name=path.win32.basename(m.path||m.name||'AutoCAD');
  const show=(text,tone='info',doc=0)=>({name,text,tone,doc});
  if(m.state==='untitled')return show('图纸尚未保存，无法确认版本');
  if(!['ready','dirty'].includes(m.state))return show('暂时无法确认活动图纸');
  const d=identify(db,m);
  if(!d)return show('路径无法唯一确认');
  const id=d.missing?0:d.id;
  if(m.state==='dirty')return show('有未保存改动，当前版本未确认','warn',id);
  if(d.missing)return show('原路径缺失，版本未确认','warn');
  if(!id)return show(d.tracked?'当前图纸尚未留版':'此路径未收录');
  if(!d.tracked)return show('已停止监控，未核对当前文件','info',id);
  if(!proof)return {read:true,doc:id,path:d.path};
  if(proof.error)return show(proof.error==='ENOENT'?'原文件缺失，版本未确认':'文件暂不可核对，版本未确认','warn',id);
  const vs=db.all('SELECT seq,sha FROM versions WHERE doc=? ORDER BY seq DESC',id);
  const matches=vs.filter(v=>v.sha===proof.sha);
  if(!matches.length)return show('当前内容尚未留版 · 历史 '+vs.length+' 版','info',id);
  if(matches.length>1)return show('内容匹配 '+matches.length+' 个版本，无法唯一确认','info',id);
  const hit=matches[0],old=hit!==vs[0];
  return show('当前第'+hit.seq+'版，共'+vs.length+'版'+(old?' · 旧版':''),old?'old':'latest',id);
}

// A successful hash still waits for another foreground + Saved sample. A switch
// invalidates the previous job, including any in-flight read or window load.
function createCadTracker({db,show,hide,read=fingerprint,clock=Date.now}) {
  let current=null,last=null,stale,closed=false;
  function leave(){
    clearTimeout(stale);
    current?.abort.abort();
    current=null;
    hide();
  }
  function start(m,key){
    leave();
    const job=current={key,m,at:clock(),abort:new AbortController(),samples:1};
    const before=message(db,m);
    job.doc=before.doc;
    if(!before.read){job.proof={};return;}
    const timeout=setTimeout(()=>{job.abort.abort();job.proof={error:'timeout'};},12000);
    read(m.path,job.abort.signal).then(p=>{if(!job.abort.signal.aborted)job.proof=p;},
      e=>{if(!job.abort.signal.aborted)job.proof={error:e.code||'unstable'};}).finally(()=>clearTimeout(timeout));
  }
  function publish(job){
    if(job!==current || closed)return;
    const result=message(db,job.m,(job.proof?.sha||job.proof?.error)?job.proof:null);
    if(result.read || (result.doc && result.doc!==job.doc)){start(job.m,job.key);return;}
    job.doc=result.doc;
    const sig=job.key+'|'+result.text;
    if(job.sig===sig)return;
    job.sig=sig;
    if(last?.sig===sig && clock()-last.at<12000)return;
    last={sig,at:clock()};
    show(result,job.m.rect);
  }
  async function sample(m){
    if(closed)return;
    try{
      if(!m || m.state==='inactive' || !m.hwnd || !m.rect){leave();return;}
      const key=[m.hwnd,normalizeKey(m.path)||m.name,m.state,m.unc,m.mapped].join('|');
      if(current?.key!==key)start(m,key);
      else {
        current.m=m;
        ++current.samples;
      }
      clearTimeout(stale);
      stale=setTimeout(leave,2400);
      const job=current;
      if(!job.proof || job.samples<(m.state==='unknown'?4:2) || job.checking || job.sig)return;
      job.checking=true;
      if(job.proof.token){
        try{
          const observed=message(db,m);
          if(!observed.read || observed.doc!==job.doc ||
            stamp(await stat(m.path))!==job.proof.token ||
            (normalizeKey(m.path)!==normalizeKey(observed.path) &&
             stamp(await stat(observed.path))!==job.proof.token))job.proof={error:'changed'};
        } catch(e){job.proof={error:e.code||'read'};}
      }
      if(current===job)publish(job);
    }catch{leave();}
  }
  return {
    sample,
    history(){return current && {id:current.doc,rect:current.m.rect,name:current.m.name};},
    changed(){
      const j=current;
      if(!j || !j.sig || j.m.state!=='ready' || clock()-j.at>15000)return;
      try{
        const next=message(db,j.m);
        if(next.doc!==j.doc || next.read && !j.proof.sha)start(j.m,j.key);
        else if(next.read && j.proof.sha) {
          const updated=message(db,j.m,j.proof);
          if(j.sig!==j.key+'|'+updated.text)start(j.m,j.key);
        }
      }catch{ leave(); }
    },
    reset(){last=null;leave();},
    close(){closed=true;leave();}
  };
}
module.exports={createCadTracker,identify,message,fingerprint};
