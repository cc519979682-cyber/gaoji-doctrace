'use strict';
const path = require('node:path');
const {TraceStore, keyOf} = require('./trace-store.cjs');
const {normalizeFormats}=require('./trace-formats.cjs');
const {createWatcher} = require('./trace-watch.cjs');
const {covers,recover}=require('./trace-restore.cjs');
const {hashSearch}=require('./trace-search.cjs');
const {createQuickSave}=require('./trace-quick-save.cjs');
const {rollbackInfo,rollback}=require('./trace-rollback.cjs');
const {trackMove,suggestions,choice,joinMove}=require('./trace-moves.cjs');

// 只传有备注或单独命名的历史项。未删除工作稿按最新版本的 SHA-256 分组，
// 避免把“曾经相同”标为“当前相同”，也无需访问 NAS 或逐项请求版本列表。
function enrichDocs(db, docs) {
  const byId=new Map(), groups=new Map();
  for(const doc of docs) {
    byId.set(doc.id,doc);
    const sha=doc.latestSha;
    delete doc.latestSha;
    if(!sha || doc.deletedAt!=null || !doc.path)continue;
    const first=groups.get(sha);
    if(!first){groups.set(sha,doc);continue;}
    first.sameGroup=doc.sameGroup=first.id;
  }
  for(const item of db.all("SELECT v.id,v.doc,v.seq,v.note,v.name,v.labels FROM versions v JOIN docs d ON d.id=v.doc WHERE v.note<>'' OR v.labels<>'[]' OR d.path='' ORDER BY v.doc,v.seq DESC")) {
    item.labels=JSON.parse(item.labels);
    const doc=byId.get(item.doc);
    if(doc)(doc.historyHints??=[]).push(item);
  }
  for(const m of db.all('SELECT doc,oldPath FROM moves ORDER BY id DESC')){
    const d=byId.get(m.doc);
    if(d)(d.oldPaths??=[]).push(m.oldPath);
  }
  return byId;
}

function startService(dir, changed, notify, options={}) {
  const db=new TraceStore(dir), statuses=new Map(), sources=new Map(), problems=new Map();
  const hashes=hashSearch(db,changed);
  let closed=false, closing, pendingChecks=Promise.resolve();
  const restoring=new Map();
  const publishing=new Set();
  const owner=p=>[...sources.values()].find(source=>covers(source,p));
  const unlockedOwner=p=>!restoring.has(keyOf(p)) && owner(p);
  const available=p=>!closed && unlockedOwner(p);
  const quickSave=createQuickSave({
    db, owner:available,
    changed(p){problems.delete(p);changed();},
  });
  function restoreInfo(ref) {
    const item=db.missingVersion(ref);
    if(closed || !owner(item.path))throw Error('原位置已停止监控，仍可选择另存副本。');
    return item;
  }
  const watcher=createWatcher({
    ...options,
    async knownAtStartup(p,root,info) {
      const r=sources.get(root);
      return !closed && r?.role==='work' && r.primed && db.unchangedWork(p,info);
    },
    tracked(root) {
      const source=sources.get(root);
      return closed || source?.role!=='work'?[]:db.trackedPaths().filter(p=>covers(source,p));
    },
    onMissing(p,root,detectedAt) {
      if(closed || !covers(sources.get(root),p) || restoring.has(keyOf(p)))return;
      const item=db.markMissing(p,root,detectedAt);
      if(item) {
        problems.delete(p);
        changed();
        options.onDeleted?.(item);
      }
    },
    onStatus(root,status) {
      if(closed || !sources.has(root)) return;
      const info=sources.get(root);
      if(status.state==='ready' && !info.primed) {
        db.markReady(root);
        info.primed=1;
      }
      const previous=statuses.get(root);
      statuses.set(root,status);
      if(previous?.state!==status.state || previous?.message!==status.message || previous?.degraded!==status.degraded)changed();
    },
    onFile(p, root, initial) {
      if(closed)return;
      return quickSave.serialized(p,()=>recordChange(p,root,initial));
    }
  });
  async function recordChange(p, root, initial) {
      const source=sources.get(root);
      // 关闭监控只停止接新任务。已进入队列的文件仍须完成留版。
      const active=()=>source && source===sources.get(root);
      if(!active())return;
      if(restoring.has(keyOf(p)))return false;
      try {
        if(source.role==='inbox') {
          // 只处理订阅后的来稿。旧文件可以手动选取，不擅自保留已有收件箱内容。
          if(!source.primed && initial) return await db.baseline(p);
          if(initial && await db.unchanged(p))return;
        }
        const file=await db.read(p,{allowOpaque:true});
        if(!active())return;
        if(problems.delete(p))changed();
        if(source.role==='work') {
          const moved=await trackMove(db,file,unlockedOwner,active);
          if(!active())return;
          if(moved)problems.delete(moved.movedFrom);
          const saved=moved||db.tx(()=>db.record(file));
          if(saved.changed||saved.refreshed)changed();
          if(source.primed && saved.changed && saved.seq===1) {
            // 初次建库保持安静。新增文件的核对在后台排队，避免阻塞下一次保存。
            pendingChecks=pendingChecks.then(async()=>{
              if(!active())return;
              const result=await db.receive(file,false,active,true);
              if(result && active()){changed();notify(result);}
            }).catch(e=>{
              if(active()){problems.set(p,{root,name:path.basename(p),error:'副本已保存，自动核对未完成。'+e.message});changed();}
            });
          }
        } else {
          const result=await db.receive(file,false,active);
          if(result && active()) {changed(); notify(result);}
        }
      } catch(e) {
        if(active()) {problems.set(p,{root,name:path.basename(p),error:e.message});changed();}
        return false;
      }
  }
  function start(r) {sources.set(r.path,r);return watcher.add(r.path,r.formats);}
  const roots=db.roots().filter(r=>{
    if(!db.protects(r.path,true))return true;
    sources.set(r.path,r);
    statuses.set(r.path,{state:'offline',message:'该位置与本机历史库重叠，已暂停监控'});
    return false;
  });
  // 重新启动时先补查工作稿，避免拿尚未更新的历史判断离线期间的来稿。
  const loading=Promise.all(roots.filter(r=>r.role==='work').map(start));
  for (const r of roots.filter(r=>r.role==='inbox')) {
    sources.set(r.path,r);
    loading.then(()=>{if(!closed && sources.get(r.path)===r)watcher.add(r.path,r.formats);});
  }
  return {
    db,hashes,quickSave,
    list(){
      const s=db.list();
      const byId=enrichDocs(db,s.docs);
      for(const doc of s.docs) {
        if(doc.deletedAt!=null)doc.canRestore=!!owner(doc.path);
        else doc.canRollback=!!doc.path && !!owner(doc.path);
      }
      for(const row of suggestions(db,owner)) {
        for(const id of [row.oldDoc,row.newDoc]) {
          const d=byId.get(id);
          if(d)(d.possibleMoves??=[]).push(row);
        }
      }
      return {...s,hashIndex:hashes.status(),roots:s.roots.map(r=>({...r,...(statuses.get(r.path)||{state:'scanning',message:'正在连接'})})),problems:Array.from(problems.values()).slice(0,20)};
    },
    tag(ref){const labels=db.tag(ref);changed();return labels;},
    canRollback(p){return !!p && !!owner(p);},
    rollbackInfo(ref){return rollbackInfo(db,ref,available);},
    rollback(item) {
      const k=keyOf(item.path),source=available(item.path);
      if(!source)throw Error('文件正在处理或已停止监控。');
      const check=()=>{
        if(closed||owner(item.path)!==source)throw Error('监控位置已改变，请重新确认。');
        const current=rollbackInfo(db,item,owner);
        if(current.path!==item.path || current.before!==item.before || current.after!==item.after ||
           current.stamp!==item.stamp||current.identity!==item.identity)
          throw Error('原件已改变，请刷新后重试。');
      };
      const job=quickSave.serialized(item.path,async()=>{
        check();
        const saved=await rollback(db,item,source,check,()=>publishing.add(item.path));
        problems.delete(item.path);
        changed();
        return saved;
      });
      restoring.set(k,job);
      return job.finally(()=>{publishing.delete(item.path);restoring.delete(k);});
    },
    possibleMoves(doc) {
      return suggestions(db,owner,doc);
    },
    moveInfo(ref){return choice(db,available,ref);},
    dismissMove(ref) {
      const item=choice(db,available,ref);
      db.run('INSERT OR IGNORE INTO dismissed_moves(event,firstVersion) VALUES(?,?)',item.event,item.firstVersion);
      changed();
    },
    joinMove(ref) {
      const item=choice(db,available,ref);
      const keys=[item.oldPath,item.newPath].map(keyOf);
      const check=()=>{if(closed)throw Error('请重新打开稿迹。');};
      const job=quickSave.serialized(item.oldPath,()=>quickSave.serialized(item.newPath,async()=>{
        check();
        const saved=await joinMove(db,owner,item,check);
        problems.delete(item.oldPath);
        changed();
        return saved;
      }));
      for(const k of keys)restoring.set(k,job);
      return job.finally(()=>{for(const k of keys)restoring.delete(k);});
    },
    restoreInfo,
    async restoreOriginal(ref,expectedEvent) {
      const item=restoreInfo(ref),source=owner(item.path),k=keyOf(item.path);
      if(restoring.has(k))throw Error('正在恢复这份文件，请稍候。');
      const check=()=>{
        if(closed || sources.get(source.path)!==source || (expectedEvent!=null && item.event!==expectedEvent) ||
            db.missingVersion(ref).event!==item.event)throw Error('文件状态已经改变，请刷新后再试。');
      };
      check();
      const job=recover(db,item,source,check);
      restoring.set(k,job);
      try {
        const dest=await job;
        problems.delete(dest);
        changed();
        return dest;
      } finally {restoring.delete(k);}
    },
    add(p,role,formats) {
      p=path.resolve(p);
      db.addRoot(p,role,formats);
      const r={path:p,key:keyOf(p),role,primed:0,formats:normalizeFormats(formats)};
      start(r);changed();
    },
    remove(root) {
      if(!sources.has(root))return;
      if([...publishing].some(p=>owner(p)===sources.get(root)))throw Error('正在替换文件，请稍后再停止监控。');
      db.removeRoot(root);
      sources.delete(root);
      statuses.delete(root);
      for(const [p,v] of problems)if(v.root===root)problems.delete(p);
      watcher.remove(root);changed();
    },
    async rescan() {
      for(const role of ['work','inbox']) await Promise.all([...sources.values()].filter(r=>r.role===role).map(r=>watcher.rescan(r.path)));
      await pendingChecks;
    },
    close(pendingWrites=[]) {
      if(closing)return closing;
      closed=true;
      closing=(async()=>{
        const jobs=await Promise.allSettled([watcher.close(),hashes.close(),quickSave.drain()]);
        // 已入队的留版可能在结束前追加最后一次来稿核对。
        await Promise.allSettled([pendingChecks,...restoring.values(),...pendingWrites]);
        db.close();
        const failed=jobs.find(job=>job.status==='rejected');
        if(failed)throw failed.reason;
      })();
      return closing;
    }
  };
}
module.exports={startService};
