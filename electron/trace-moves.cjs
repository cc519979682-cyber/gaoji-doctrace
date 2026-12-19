'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {keyOf,stampOf,identityOf,digestFile,compareHits}=require('./trace-store.cjs');
const {absent}=require('./trace-watch.cjs');
const {ensureParent}=require('./trace-restore.cjs');
const ext=p=>path.extname(p).toLowerCase();
const stale='文件位置或版本已变化，请刷新后重新核对。';

async function confirmedAbsent(root,p) {
  if(!root || keyOf(root.path)===keyOf(p))return false;
  // Distinguish actual disappearance from a disconnected share, an old alias
  // that still resolves, and a temporarily inaccessible directory.
  if(!await absent(root.path,p,new Map(),new Set()))return false;
  try { await fs.lstat(p); return false; }
  catch(e){ return e.code==='ENOENT'; }
}

function relocate(db,doc,oldPath,file,manual) {
  db.run('INSERT INTO moves(doc,oldPath,newPath,movedAt,manual) VALUES (?,?,?,?,?)',
    doc,oldPath,file.p,Date.now(),manual?1:0);
  db.run('UPDATE docs SET key=?,path=?,name=? WHERE id=?',keyOf(file.p),file.p,file.name,doc);
  db.run('UPDATE deletions SET resolvedAt=? WHERE doc=? AND resolvedAt IS NULL',Date.now(),doc);
}

// Automatic continuation requires a unique, full-width file identity AND
// matching bytes AND verified loss of the old path. Never infer a move from
// equal contents alone. Identity may be unavailable or unstable over SMB.
async function trackMove(db,file,owner,active) {
  if(!file.fileId || db.get('SELECT id FROM docs WHERE key=?',keyOf(file.p)))return null;
  const found=db.all("SELECT * FROM docs WHERE fileId<>'' AND fileId=? AND path<>''",file.fileId);
  if(found.length!==1)return null;
  const old=found[0],source=owner(old.path),dest=owner(file.p);
  if(!source || !dest || ext(old.path)!==ext(file.p) || db.latest(old.id)?.sha!==file.sha ||
      path.parse(old.path).root.toLowerCase()!==path.parse(file.p).root.toLowerCase())return null;
  try {
    if(!await confirmedAbsent(source,old.path))return null;
    const now=await fs.lstat(file.p,{bigint:true});
    if(!now.isFile() || identityOf(now)!==file.fileId || stampOf(now)!==file.workStamp)throw Error(stale);
  } catch(e) {
    if(e.message===stale)throw e;
    return null;
  }
  if(!active() || source!==owner(old.path) || dest!==owner(file.p))throw Error(stale);
  return db.tx(()=>{
    if(!db.get('SELECT id FROM docs WHERE id=? AND path=? AND fileId=?',old.id,old.path,file.fileId) ||
       db.latest(old.id)?.sha!==file.sha || db.get('SELECT id FROM docs WHERE key=?',keyOf(file.p)))throw Error(stale);
    relocate(db,old.id,old.path,file,false);
    const saved=db.record(file);
    return {...saved,refreshed:true,movedFrom:old.path};
  });
}

// Require a twice-confirmed deletion and a newly arrived chain. On ambiguous
// evidence keep both chains available, including after a restart.
function moveCandidates(db) {
  return db.all(`
    SELECT m.id AS event,a.id AS oldDoc,a.path AS oldPath,b.id AS newDoc,b.path AS newPath,
      x.id AS oldHead,x.seq AS oldCount,y.id AS firstVersion,z.id AS newHead,z.seq AS newCount,
      x.sha=y.sha AS sameBytes
    FROM deletions m JOIN docs a ON a.id=m.doc AND a.path=m.path
    JOIN versions x ON x.id=(SELECT id FROM versions WHERE doc=a.id ORDER BY seq DESC LIMIT 1)
    JOIN versions y ON y.seq=1 AND y.id>x.id AND y.saved BETWEEN m.detectedAt-300000 AND m.detectedAt+86400000
    JOIN docs b ON b.id=y.doc AND b.path<>'' AND b.id<>a.id
    JOIN versions z ON z.id=(SELECT id FROM versions WHERE doc=b.id ORDER BY seq DESC LIMIT 1)
    WHERE m.resolvedAt IS NULL AND (x.sha=y.sha OR (b.fileId<>'' AND a.fileId=b.fileId))
      AND NOT EXISTS (SELECT 1 FROM deletions WHERE doc=b.id)
      AND NOT EXISTS (SELECT 1 FROM moves WHERE doc=b.id)
      AND NOT EXISTS (SELECT 1 FROM dismissed_moves WHERE event=m.id AND firstVersion=y.id)
    ORDER BY m.detectedAt DESC,y.saved DESC`)
    .filter(v=>ext(v.oldPath)===ext(v.newPath)).map(Object.freeze);
}

function suggestions(db,owner,doc) {
  // Root membership and the restore lock can change without a database write.
  // Filter by the selected document before checking either live path.
  return db.view(moveCandidates).filter(v=>(doc===undefined || v.newDoc===doc) && owner(v.oldPath) && owner(v.newPath));
}

function choice(db,owner,ref) {
  const row=suggestions(db,owner,ref?.newDoc).find(v=>v.event===ref?.event && v.firstVersion===ref?.firstVersion &&
     v.oldHead===ref.oldHead && v.newHead===ref.newHead && v.newDoc===ref.newDoc && v.oldDoc===ref.oldDoc);
  if(!row)throw Error(stale);
  return row;
}

async function joinMove(db,owner,ref,check) {
  const row=choice(db,owner,ref);
  const {oldDoc,newDoc,oldPath,newPath,oldCount}=row;
  const source=owner(oldPath),dest=owner(newPath);
  const newer=db.get('SELECT * FROM docs WHERE id=?',newDoc);
  if(!source || !dest || db.protects(newPath))throw Error(stale);
  await ensureParent(newPath,dest,check,false);
  if(!await confirmedAbsent(source,oldPath))throw Error('旧位置还有文件，或暂时无法核对。已保留两份独立历史。');
  const st=await fs.lstat(newPath,{bigint:true});
  if(!st.isFile() || stampOf(st)!==newer.stamp || await digestFile(newPath)!==db.latest(newDoc).sha ||
     stampOf(await fs.lstat(newPath,{bigint:true}))!==newer.stamp)throw Error(stale);
  check();
  if(source!==owner(oldPath) || dest!==owner(newPath))throw Error(stale);
  return db.tx(()=>{
    const current=choice(db,owner,ref);
    if(current.oldPath!==oldPath || current.newPath!==newPath)throw Error(stale);
    // Preserve all version IDs, tags, notes and mail references. The first
    // capture at the new location is retained even when its bytes are equal.
    db.run('UPDATE versions SET doc=?,seq=seq+? WHERE doc=?',oldDoc,oldCount,newDoc);
    const latest=db.latest(oldDoc);
    for(const item of db.all('SELECT id,hits FROM mail')) {
      const hits=JSON.parse(item.hits);
      let touched=false;
      for(const h of hits) {
        if(h.doc!==newDoc && h.doc!==oldDoc)continue;
        if(h.doc===newDoc){h.doc=oldDoc;h.seq+=oldCount;}
        h.atLatest=latest.id;
        h.vsLatest=h.id===latest.id?h.summary:'工作稿已接续历史，请重新核对';
        touched=true;
      }
      if(touched) {
        const best=new Map();
        for(const h of hits.sort(compareHits))if(!best.has(h.doc))best.set(h.doc,h);
        db.run('UPDATE mail SET hits=? WHERE id=?',JSON.stringify([...best.values()]),item.id);
      }
    }
    // Only the now empty row for the newly created chain is retired.
    db.run('DELETE FROM docs WHERE id=? AND NOT EXISTS (SELECT 1 FROM versions WHERE doc=?)',newDoc,newDoc);
    relocate(db,oldDoc,oldPath,{p:newPath,name:newer.name},true);
    db.run('UPDATE docs SET stamp=?,modifiedAt=?,fileId=? WHERE id=?',newer.stamp,newer.modifiedAt,newer.fileId,oldDoc);
    return {doc:oldDoc,seq:latest.seq};
  });
}

module.exports={trackMove,suggestions,choice,joinMove};
