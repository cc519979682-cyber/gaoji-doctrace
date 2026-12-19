'use strict';
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {hashFile,lookup,normalizeMD5,backfill}=require('./trace-hash.cjs');

function reference(db,ref) {
  if(!ref || !Number.isSafeInteger(ref.id) || !['version','mail'].includes(ref.type))
    throw Error('请选择有效的版本或来稿。');
  const row=ref.type==='mail'
    ? db.get(`SELECT m.id,m.path,m.name,m.mtime,m.sha,o.md5,o.size FROM mail m JOIN objects o ON m.sha=o.sha WHERE m.id=?`,ref.id)
    : db.get(`SELECT v.id,d.path,v.name,v.sha,o.md5,o.size,x.detectedAt AS deletedAt,
        CASE WHEN v.seq=(SELECT MAX(seq) FROM versions WHERE doc=v.doc)
          THEN COALESCE(d.modifiedAt,v.mtime) ELSE v.mtime END AS mtime
        FROM versions v JOIN docs d ON d.id=v.doc JOIN objects o ON o.sha=v.sha
        LEFT JOIN deletions x ON x.doc=v.doc AND x.resolvedAt IS NULL WHERE v.id=?`,ref.id);
  if(!row)throw Error('找不到这条记录，请刷新后再试。');
  return row;
}

function hashSearch(db,changed) {
  let stopped=false, running=false;
  const pending=()=>db.get("SELECT COUNT(*) AS n FROM objects WHERE md5 IS NULL OR md5=''").n;
  const status=()=>({total:db.get('SELECT COUNT(*) AS n FROM objects').n,pending:pending(),running});
  const active=()=>{if(stopped)throw Error('稿迹正在退出');};

  let ready=Promise.resolve();
  if(pending()) {
    running=true;
    ready=backfill(db,{stopped:()=>stopped,onProgress:()=>{if(!stopped)changed();}})
      .catch(()=>{ /* 未完成的对象保持待建索引状态，下次启动接续。 */ })
      .finally(()=>{running=false;if(!stopped)changed();});
  }

  async function search(arg) {
    active();
    const start=performance.now();
    let query;
    if(arg?.ref) {
      // 已留存的版本直接使用其摘要，原件离线、改名或已被覆盖也可以查询。
      query=reference(db,arg.ref);
      if(!query.md5) {
        const actual=await hashFile(db.objectPath(query.sha));
        active();
        if(actual.sha!==query.sha||actual.size!==query.size)throw Error('历史副本校验不一致，请检查本机历史库。');
        query.md5=actual.md5;
        db.run('UPDATE objects SET md5=? WHERE sha=? AND md5 IS NULL',actual.md5,actual.sha);
        changed();
      }
    } else if(typeof arg?.path==='string') {
      const p=arg.path;
      if(!path.isAbsolute(p)||db.protects(p))throw Error('请选择历史库以外的普通文件。');
      // 此入口不走收件和留版流程。新文件只用于本次计算。
      query={...await hashFile(p),name:path.basename(p),path:p};
    } else {
      query={md5:normalizeMD5(arg?.md5)};
    }
    active();
    const hits=lookup(db,{md5:query.md5,sha:query.sha,inputPath:query.path,exclude:arg?.ref});
    return {name:query.name,path:query.path,size:query.size,mtime:query.mtime,md5:query.md5,sha:query.sha,
      hits,pending:pending(),ms:Math.round((performance.now()-start)*100)/100};
  }

  async function locate(ref) {
    active();
    // 只接受库记录 ID，绝不把渲染页提交的任意路径交给资源管理器。
    const row=reference(db,ref);
    if(!row.path||!path.isAbsolute(row.path)||db.protects(row.path))
      throw Error('这条记录没有可定位的原路径。请查看历史或另存副本。');
    if(row.deletedAt!=null)throw Error('原件已删除或移动，可在历史中找回这版。');
    let current;
    try {current=await hashFile(row.path);}
    catch {throw Error('原文件暂不可用或正在变化。请检查网络和文件位置，或另存对应版本。');}
    active();
    if(current.sha!==row.sha || current.size!==row.size)
      throw Error('这个位置的文件内容已变。请查看命中的历史版本或另存副本。');
    return row.path;
  }
  return {status,search,locate,ready,close(){stopped=true;return ready;}};
}
module.exports={hashSearch};
