'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { DatabaseSync } = require('node:sqlite');
const { extract, describeChanges, WordIndex } = require('./trace-match.cjs');
const { validName, normalizeFormats } = require('./trace-formats.cjs');

const ext = p => path.extname(p).toLowerCase();
// 扫描端使用纳秒整数。按 Node 普通 Stats 的方式转换，兼容旧版索引的毫秒小数。
const msOf = ns => Number(ns / 1000000000n) * 1000 + Number(ns % 1000000000n) / 1000000;
const stampOf = s => (typeof s.ino === 'bigint'
  ? [Number(s.ino), Number(s.size), msOf(s.mtimeNs), msOf(s.ctimeNs), msOf(s.birthtimeNs)]
  : [s.ino,s.size,s.mtimeMs,s.ctimeMs,s.birthtimeMs]).join('/');
const inboxStamp = stamp => 'v2/' + stamp;
// Never round a 64-bit Windows file number to a JS Number. Some SMB servers
// return no stable identity. Those files only qualify for manual matching.
const identityOf = s => typeof s?.ino === 'bigint' && s.ino > 0n && s.birthtimeNs > 0n && s.nlink === 1n
  ? [s.dev, s.ino, s.birthtimeNs].join('/') : '';
async function digestFile(p) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(p,{highWaterMark:1024*1024})) h.update(chunk);
  return h.digest('hex');
}
async function matchesObject(dest, size, sha) {
  try {
    const local = await fsp.lstat(dest);
    return local.isFile() && local.size === size && await digestFile(dest) === sha;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}
const describe = (old,next) => old.binary || next.binary
  ? '文件内容有变化，已保留完整副本'
  : describeChanges(old,next);
const keyOf = p => path.resolve(p).normalize('NFC').toLowerCase();
const under = (p, root) => {
  const r = path.relative(keyOf(root), keyOf(p));
  return !r || (!r.startsWith('..'+path.sep) && r !== '..' && !path.isAbsolute(r));
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const matchRows = `SELECT v.sha,v.id,v.seq,v.doc,v.name,h.id AS atLatest,h.sha AS latestSha FROM versions v
  JOIN versions h ON h.id=(SELECT id FROM versions WHERE doc=v.doc ORDER BY seq DESC LIMIT 1) WHERE `;
const wordVersions = db => Map.groupBy(db.all(matchRows+"lower(v.name) LIKE '%.docx' ORDER BY v.id DESC"),v=>v.sha);
const identical = {score:1,sameText:true,sameMedia:true,summary:()=>'文件完全相同，文件名可以不同'};
const textLimit = 64 * 1024 * 1024;
const compareHits = (a,b) => Number(b.kind==='exact')-Number(a.kind==='exact') ||
  b.score-a.score || b.id-a.id;

class TraceStore {
  constructor(dir) {
    // A relocated Windows vault can keep its original entry point as a junction.
    // Resolve it before opening SQLite so snapshots, the UI and backups agree.
    this.entry = path.resolve(dir);
    if (!fs.lstatSync(this.entry,{throwIfNoEntry:false})) fs.mkdirSync(this.entry,{recursive:true});
    this.dir = fs.realpathSync.native(this.entry);
    if(!fs.statSync(this.dir).isDirectory())throw Error('历史库位置不可用');
    this.files = path.join(this.dir, 'objects');
    fs.mkdirSync(this.files, {recursive:true});
    this.db = new DatabaseSync(path.join(this.dir,'index.sqlite'));
    this.statements = new Map();
    this.views = new Map();
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;' +
      'CREATE TABLE IF NOT EXISTS roots(key TEXT PRIMARY KEY, path TEXT NOT NULL, role TEXT NOT NULL, primed INTEGER NOT NULL DEFAULT 0);'+
      'CREATE TABLE IF NOT EXISTS marks(key TEXT PRIMARY KEY, stamp TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS objects(sha TEXT PRIMARY KEY, size INTEGER NOT NULL, feature TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY,key TEXT UNIQUE NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL);'+
      "CREATE TABLE IF NOT EXISTS versions(id INTEGER PRIMARY KEY, doc INTEGER NOT NULL REFERENCES docs(id), seq INTEGER NOT NULL, sha TEXT NOT NULL REFERENCES objects(sha), name TEXT NOT NULL, mtime INTEGER NOT NULL, saved INTEGER NOT NULL, summary TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', UNIQUE(doc,seq));"+
      "CREATE TABLE IF NOT EXISTS mail(id INTEGER PRIMARY KEY,path TEXT NOT NULL,name TEXT NOT NULL,sha TEXT NOT NULL REFERENCES objects(sha), mtime INTEGER NOT NULL,saved INTEGER NOT NULL, seen INTEGER DEFAULT 0, hits TEXT NOT NULL);"+
      'CREATE TABLE IF NOT EXISTS deletions(id INTEGER PRIMARY KEY,doc INTEGER NOT NULL REFERENCES docs(id),path TEXT NOT NULL,root TEXT NOT NULL,detectedAt INTEGER NOT NULL,resolvedAt INTEGER,restoredVersion INTEGER REFERENCES versions(id));'+
      'CREATE UNIQUE INDEX IF NOT EXISTS missing_doc ON deletions(doc) WHERE resolvedAt IS NULL;'+
      'CREATE INDEX IF NOT EXISTS version_hash ON versions(sha); CREATE INDEX IF NOT EXISTS mail_path ON mail(path);'
    );
    // Previously subscribed folders must never silently expand on upgrade.
    if (!this.all('PRAGMA table_info(roots)').some(c=>c.name==='formats'))
      this.db.exec(`ALTER TABLE roots ADD COLUMN formats TEXT NOT NULL DEFAULT '["docx"]'`);
    const docs = new Set(this.all('PRAGMA table_info(docs)').map(c=>c.name));
    for(const [name,type] of [['stamp',"TEXT NOT NULL DEFAULT ''"],['modifiedAt','INTEGER'],['fileId',"TEXT NOT NULL DEFAULT ''"]])
      if(!docs.has(name))this.db.exec('ALTER TABLE docs ADD COLUMN '+name+' '+type);
    if (!this.all('PRAGMA table_info(versions)').some(c=>c.name==='labels'))
      this.db.exec("ALTER TABLE versions ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS file_identity ON docs(fileId) WHERE fileId<>'';
      CREATE TABLE IF NOT EXISTS moves(
        id INTEGER PRIMARY KEY,doc INTEGER NOT NULL REFERENCES docs(id),oldPath TEXT NOT NULL,
        newPath TEXT NOT NULL,movedAt INTEGER NOT NULL,manual INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS moves_doc ON moves(doc);
      CREATE TABLE IF NOT EXISTS dismissed_moves(event INTEGER NOT NULL REFERENCES deletions(id),
        firstVersion INTEGER NOT NULL REFERENCES versions(id),PRIMARY KEY(event,firstVersion));
    `);
    if (!this.all('PRAGMA table_info(objects)').some(c=>c.name==='md5'))
      this.db.exec('ALTER TABLE objects ADD COLUMN md5 TEXT');
    if (!this.all('PRAGMA table_info(mail)').some(c=>c.name==='lastReceived'))
      this.db.exec('ALTER TABLE mail ADD COLUMN lastReceived INTEGER');
    this.db.exec('CREATE INDEX IF NOT EXISTS object_md5 ON objects(md5); CREATE INDEX IF NOT EXISTS mail_hash ON mail(sha)');
  }
  // 工作稿巡检和来稿匹配会高频重复同一批查询。
  statement(sql) {
    let prepared=this.statements.get(sql);
    if(!prepared) {
      prepared=this.db.prepare(sql);
      if(this.statements.size>=96)this.statements.delete(this.statements.keys().next().value);
      this.statements.set(sql,prepared);
    }
    return prepared;
  }
  all(sql,...args) { return this.statement(sql).all(...args); }
  get(sql,...args) { return this.statement(sql).get(...args); }
  run(sql,...args) { return this.statement(sql).run(...args); }
  // Fixed, synchronous read models only. Observe both this connection's
  // writes and commits by other connections. Never publish an uncommitted view.
  view(build) {
    if (this.db.isTransaction !== false) return build(this);
    const {local,external} = this.get('SELECT total_changes() AS local,data_version AS external FROM pragma_data_version');
    if (local !== this.localChanges || external !== this.externalChanges) {
      if(external !== this.externalChanges) this.wordIndex=null;
      this.views.clear();
      this.localChanges=local;
      this.externalChanges=external;
    }
    if (!this.views.has(build)) this.views.set(build,build(this));
    return this.views.get(build);
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const ret = fn(); this.db.exec('COMMIT'); return ret; }
    catch(e){ this.db.exec('ROLLBACK'); throw e; }
  }
  roots() { return this.all('SELECT * FROM roots ORDER BY rowid').map(r=>({...r,formats:normalizeFormats(JSON.parse(r.formats))})); }
  protects(p,includeParents=false) {
    return under(p,this.dir) || under(p,this.entry) ||
      (includeParents && (under(this.dir,p) || under(this.entry,p)));
  }
  addRoot(p,role,formats) {
    if (!['work','inbox'].includes(role) || !path.isAbsolute(p)) throw Error('请选择有效的位置');
    if (this.protects(p,true)) throw Error('不能监控稿迹自己的数据目录或它的上级目录');
    if (this.roots().some(r=>under(p,r.path)||under(r.path,p))) throw Error('与已监控的位置重叠。请为工作稿和来稿选择不同位置。');
    this.run('INSERT INTO roots(key,path,role,formats) VALUES(?,?,?,?)',keyOf(p),p,role,JSON.stringify(normalizeFormats(formats)));
  }
  markReady(p) { this.run('UPDATE roots SET primed=1 WHERE key=?',keyOf(p)); }
  removeRoot(p) { this.run('DELETE FROM roots WHERE key=?',keyOf(p)); }
  async baseline(p) {
    const st = await fsp.lstat(p);
    this.run('INSERT OR REPLACE INTO marks VALUES(?,?)',keyOf(p),inboxStamp(stampOf(st)));
  }
  async unchanged(p) {
    const mark=this.get('SELECT stamp FROM marks WHERE key=?',keyOf(p));
    if(!mark) return false;
    const st=await fsp.lstat(p);
    if(!st.isFile())return false;
    const current=inboxStamp(stampOf(st));
    if(mark.stamp===current)return true;
    // 旧基线未保存文件身份。就地升级，不把旧收件箱重新导入一遍。
    if(mark.stamp!==st.mtimeMs+':'+st.size)return false;
    this.run('UPDATE marks SET stamp=? WHERE key=? AND stamp=?',current,keyOf(p),mark.stamp);
    return true;
  }
  objectPath(sha) {
    if(typeof sha!=='string'||!/^[0-9a-f]{64}$/.test(sha))throw Error('历史副本索引校验失败。');
    const base=path.join(this.files,sha.slice(0,2),sha);
    // 0.1 的快照保留原位。新对象不带 Office 或 CAD 文件关联。
    return fs.existsSync(base+'.docx') ? base+'.docx' : base+'.bin';
  }
  async unchangedWork(p,info) {
    const k=keyOf(p);
    const last=this.get('SELECT d.stamp,d.fileId,d.path,v.sha,v.saved,o.size FROM docs d JOIN versions v ON v.doc=d.id JOIN objects o ON v.sha=o.sha WHERE d.key=? AND NOT EXISTS (SELECT 1 FROM deletions WHERE doc=d.id AND resolvedAt IS NULL) ORDER BY v.seq DESC LIMIT 1',k);
    if(!last?.stamp || stampOf(info || await fsp.lstat(p))!==last.stamp)return false;
    const object=this.objectPath(last.sha);
    const local=await fsp.lstat(object).catch(()=>null);
    if(!local?.isFile() || local.size!==last.size)return false;
    // 仅复核入库后发生改动的副本，不在每次启动读取整库或重新下载 NAS 文件。
    if(Math.floor(Math.max(local.mtimeMs,local.ctimeMs))>last.saved && await digestFile(object)!==last.sha)return false;
    if(info && typeof info.ino==='bigint') {
      const identity=identityOf(info);
      if (last.fileId!==identity || last.path!==p)
        this.run('UPDATE docs SET fileId=?,path=?,name=? WHERE key=? AND stamp=?',
          identity,p,path.basename(p),k,last.stamp);
    }
    return true;
  }
  trackedPaths() {
    return this.all("SELECT path FROM docs d WHERE path<>'' AND NOT EXISTS (SELECT 1 FROM deletions WHERE doc=d.id AND resolvedAt IS NULL)").map(r=>r.path);
  }
  markMissing(p,root,detectedAt) {
    const doc=this.get("SELECT id,path,name FROM docs WHERE key=? AND path<>''",keyOf(p));
    if(!doc || !under(doc.path,root) || !this.latest(doc.id))return null;
    const row=this.run('INSERT OR IGNORE INTO deletions(doc,path,root,detectedAt) VALUES (?,?,?,?)',
      doc.id,doc.path,root,detectedAt);
    return row.changes ? {...doc,deletedAt:detectedAt} : null;
  }
  missingVersion({doc,id}) {
    const row=this.get(`SELECT m.id AS event,m.path,m.root,d.id AS doc,d.name,v.id,v.seq,v.sha,v.mtime
      FROM deletions m JOIN docs d ON m.doc=d.id JOIN versions v ON v.doc=d.id
      WHERE m.doc=? AND v.id=? AND m.resolvedAt IS NULL AND d.path=m.path`,doc,id);
    if(!row)throw Error('该文件已恢复或所选版本无效，请刷新后再试。');
    return row;
  }
  feature(sha) { return JSON.parse(this.get('SELECT feature FROM objects WHERE sha=?',sha).feature); }
  async read(p,{allowOpaque=false}={}) {
    if (!validName(p) || this.protects(p)) throw Error('请选择历史库以外的 Word、Excel、PDF、PPT 或 CAD 文件');
    const s = await fsp.lstat(p);
    if (!s.isFile() || s.isSymbolicLink() || !s.size) throw Error('文件尚未写完或不是普通文档');
    // 只读一次网络文件。边读边算摘要，完成并检查文件未变后才发布本机快照。
    const tmp=path.join(this.files,crypto.randomUUID()+'.part');
    const h=crypto.createHash('sha256'), fast=crypto.createHash('md5');
    const input=fs.createReadStream(p,{highWaterMark:1024*1024});
    try {
      await pipeline(input,new Transform({transform(chunk,_,done){h.update(chunk);fast.update(chunk);done(null,chunk);}}),
        fs.createWriteStream(tmp,{flags:'wx',flush:true}));
      const end=await fsp.lstat(p,{bigint:true});
      const workStamp=stampOf(s);
      if(!end.isFile() || input.bytesRead!==s.size || workStamp!==stampOf(end))
        throw Error('文件仍在写入，稍后重试');
      const sha=h.digest('hex'),md5=fast.digest('hex'),dest=this.objectPath(sha);
      const known=this.get('SELECT feature,md5,size FROM objects WHERE sha=?',sha);
      const word=ext(p)==='.docx';
      let sig=known && word ? JSON.parse(known.feature) : {binary:true};
      const needsText=word && sig.binary;
      if(needsText && s.size<=textLimit) {
        const data=await fsp.readFile(tmp);
        try { sig=await extract(data); }
        catch(e){ if(!allowOpaque)throw e; }
      }
      if(!await matchesObject(dest,s.size,sha)) {
        await fsp.mkdir(path.dirname(dest),{recursive:true});
        try { await fsp.rename(tmp,dest); }
        catch(err) {
          // 同一内容可能已由另一路监控发布。只认校验通过的普通文件。
          if(!['EPERM','EACCES','EEXIST'].includes(err.code) ||
             !await matchesObject(dest,s.size,sha).catch(()=>false))throw err;
        }
      }
      // 同一内容可能同时以多种扩展名被发现，迟到的二进制记录不能抹掉正文特征。
      if(!known || (needsText && !sig.binary))
        this.run('INSERT INTO objects(sha,size,feature,md5) VALUES (?,?,?,?) ON CONFLICT(sha) DO UPDATE SET '+
          'feature=CASE WHEN ? THEN objects.feature ELSE excluded.feature END,md5=excluded.md5,size=excluded.size',
          sha,s.size,JSON.stringify(sig),md5,sig.binary?1:0);
      else if(known.md5!==md5 || known.size!==s.size)this.run('UPDATE objects SET md5=?,size=? WHERE sha=?',md5,s.size,sha);
      return {p,name:path.basename(p),sha,md5,mtime:Math.round(s.mtimeMs),sig,stamp:inboxStamp(workStamp),workStamp,fileId:identityOf(end)};
    } finally { await fsp.unlink(tmp).catch(()=>{}); }
  }
  record(file, docKey=keyOf(file.p), source=file.p, title=file.name) {
    this.run('INSERT OR IGNORE INTO docs(key,path,name) VALUES(?,?,?)',docKey,source,title);
    const {id:doc,modifiedAt,path:priorPath} = this.get('SELECT id,modifiedAt,path FROM docs WHERE key=?',docKey);
    const prev = this.latest(doc);
    let refreshed=false;
    if(source) {
      const reappeared=this.run('UPDATE deletions SET resolvedAt=?,restoredVersion=? WHERE doc=? AND resolvedAt IS NULL',
        Date.now(),file.restoredVersion??null,doc).changes;
      refreshed=!!reappeared || priorPath!==source || (modifiedAt??prev?.mtime)!==file.mtime;
      this.run('UPDATE docs SET stamp=?,modifiedAt=?,fileId=?,path=?,name=? WHERE id=?',
        file.workStamp||'',file.mtime,file.fileId||'',source,title,doc);
    }
    if (prev?.sha === file.sha && !file.rollback) {
      return {doc,changed:false,refreshed,id:prev.id,seq:prev.seq};
    }
    const seq=(prev?.seq||0)+1;
    let summary=prev?describe(this.feature(prev.sha),file.sig).replaceAll('来稿','本版').replaceAll('旧稿','上版'):'首次收录';
    if(file.restoredVersion)summary='从 V'+file.restoredSeq+' 恢复到原位置 · '+summary;
    if(file.rollback)summary='从 V'+file.rollback+' 恢复 · 原 V'+prev.seq+' 已保留';
    if(file.sig.binary && ext(file.name)==='.docx')summary+=' · 仅存原文件，未提取正文';
    const id=this.run('INSERT INTO versions(doc,seq,sha,name,mtime,saved,summary) VALUES (?,?,?,?,?,?,?)',
      doc,seq,file.sha,file.name,file.mtime,Date.now(),summary).lastInsertRowid;
    return {doc,seq,id,changed:true};
  }
  latest(doc) {return this.get('SELECT * FROM versions WHERE doc=? ORDER BY seq DESC LIMIT 1',doc);}
  async group(paths, title) {
    if (!Array.isArray(paths)||paths.length<2||paths.length>50) throw Error('请选择 2 至 50 份同一文档的稿件');
    const entries=[];
    for (const p of paths) entries.push(await this.read(p));
    // The UI explicitly confirms chronological order. A collection is never a monitored source.
    entries.sort((a,b)=>a.mtime-b.mtime);
    const k='manual:'+crypto.randomUUID();
    return this.tx(()=>{
      let last;
      for(const e of entries) last=this.record(e,k,'',title.trim()||entries[0].name);
      return last;
    });
  }
  async findMatches(file,active=()=>true) {
    const hits = new Map();
    // 拖入或重新核对工作区内的文件时，排除它自己刚建立的版本链。
    const own=file.p?this.get('SELECT id FROM docs WHERE key=?',keyOf(file.p))?.id:null;
    if(!active())return [];
    // 确切命中直接走索引，改名的 DOCX 也无需逐份算文字相似度。
    const exact=file.sig.binary || this.get('SELECT 1 FROM versions WHERE sha=? AND doc<>? LIMIT 1',file.sha,own??-1);
    const scores=new Map();
    let versions;
    if (exact) {
      scores.set(file.sha,identical);
      versions=new Map([[file.sha,this.all(matchRows+'v.sha=? ORDER BY v.id DESC',file.sha)]]);
    } else {
      versions=this.view(wordVersions);
      const index=this.db.isTransaction ? new WordIndex(0) : (this.wordIndex??=new WordIndex());
      const compare=index.query(file.sig,sha=>this.feature(sha),0.5);
      let resume=performance.now(), yielded=false;
      for(const sha of versions.keys()) {
        if (performance.now()-resume>=4) {
          await tick();
          yielded=true;
          resume=performance.now();
        }
        if(!active())return [];
        const result=sha===file.sha ? identical : compare(sha);
        if (result) scores.set(sha,result);
      }
      // A rename or merge can change version membership while yielding to the UI.
      if (yielded) versions=this.view(wordVersions);
    }
    for (const [sha,m] of scores) {
      const same=sha===file.sha;
      const kind=same?'exact':m.sameText?'text':m.score>=0.72?'similar':'possible';
      for (const v of versions.get(sha) || []) {
        if(own===v.doc || (!same && ext(v.name)!=='.docx'))continue;
        const old=hits.get(v.doc);
        if (!old || (old.kind!=='exact' && (same || m.score>old.score || (m.score===old.score && v.seq>old.seq))))
          hits.set(v.doc,{id:v.id,seq:v.seq,doc:v.doc,name:v.name,...m,kind,atLatest:v.atLatest,latestSha:v.latestSha});
      }
    }
    return [...hits.values()].sort(compareHits).slice(0,5)
      .map(({latestSha,...v})=>{
        const summary=v.summary();
        const vsLatest=v.atLatest===v.id ? summary : scores.get(latestSha)?.summary() ?? describe(this.feature(latestSha),file.sig);
        return {...v,summary,vsLatest};
      });
  }
  async receive(file, manual=false, active=()=>true, projectCopy=false) {
    const previous=this.get('SELECT id,sha FROM mail WHERE path=? ORDER BY id DESC LIMIT 1',file.p);
    if(!manual && previous?.sha===file.sha) { this.run('INSERT OR REPLACE INTO marks VALUES(?,?)',keyOf(file.p),file.stamp); return null; }
    let hits=await this.findMatches(file,active);
    if (!active()) return null;
    const priorMail=this.get('SELECT id,name,saved FROM mail WHERE sha=? AND path<>? ORDER BY saved DESC,id DESC LIMIT 1',file.sha,file.p);
    if(projectCopy) {
      // 普通项目新增文件不进来稿箱。自动提醒比手动核对更保守。
      hits=hits.filter(h=>h.kind==='exact' || h.score>=0.90);
      if(!hits.length&&!priorMail)return null;
    }
    return this.tx(()=>{
      let id;
      if(previous?.sha===file.sha) {
        id=previous.id;
        this.run('UPDATE mail SET hits=?,lastReceived=saved,saved=?,seen=0 WHERE id=?',JSON.stringify(hits),Date.now(),id);
      } else id=this.run('INSERT INTO mail(path,name,sha,mtime,saved,hits) VALUES(?,?,?,?,?,?)',
        file.p,file.name,file.sha,file.mtime,Date.now(),JSON.stringify(hits)).lastInsertRowid;
      this.run('INSERT OR REPLACE INTO marks VALUES(?,?)',keyOf(file.p),file.stamp);
      return {id,hits,name:file.name,projectCopy,priorMail};
    });
  }
  async recheck(id) {
    const f=this.get('SELECT sha,name,path AS p FROM mail WHERE id=?',id);
    if(!f)throw Error('未找到这份来稿');
    const hits=await this.findMatches({...f,sig:ext(f.name)==='.docx'?this.feature(f.sha):{binary:true}});
    this.run('UPDATE mail SET hits=? WHERE id=?',JSON.stringify(hits),id);
  }
  note(id,label) { this.run('UPDATE versions SET note=? WHERE id=?',String(label).trim().slice(0,80),id); }
  tag({doc,id,label,add}) {
    if(!Number.isSafeInteger(doc)||!Number.isSafeInteger(id)||typeof add!=='boolean'||
       typeof label!=='string'||!label.trim()||label.trim().length>30||/[\x00-\x1f\x7f]/.test(label))
      throw Error('请输入 1 到 30 个字的标记。');
    const row=this.get('SELECT labels FROM versions WHERE id=? AND doc=?',id,doc);
    if(!row)throw Error('版本已切换，请刷新后再试。');
    const tags=new Set(JSON.parse(row.labels));
    if(add)tags.add(label.trim());else tags.delete(label.trim());
    if(tags.size>12)throw Error('每个版本最多保留 12 个标记，请先移除不需要的标记。');
    this.run('UPDATE versions SET labels=? WHERE id=? AND doc=?',JSON.stringify([...tags]),id,doc);
    return [...tags];
  }
  seen(id) { this.run('UPDATE mail SET seen=1 WHERE id=?',id); }
  list() {
    return {
      docs:this.all(`SELECT d.id,d.name,d.path,v.name AS fileName,v.seq AS count,v.saved,v.summary,v.note,v.id AS latest,v.sha AS latestSha,
          COALESCE(d.modifiedAt,v.mtime) AS mtime,m.detectedAt AS deletedAt
        FROM docs d JOIN versions v ON v.id=(SELECT id FROM versions WHERE doc=d.id ORDER BY seq DESC LIMIT 1)
        LEFT JOIN deletions m ON m.doc=d.id AND m.resolvedAt IS NULL
        ORDER BY mtime DESC,d.name COLLATE NOCASE,d.id`),
      mail:this.all(`SELECT m.id,m.path,m.name,m.mtime,m.saved,m.seen,m.hits,m.lastReceived,o.md5,
          COUNT(*) OVER (PARTITION BY m.sha)-1 AS exactMailCount
          FROM mail m JOIN objects o ON o.sha=m.sha ORDER BY m.saved DESC,m.id DESC`).map(m=>({...m,hits:JSON.parse(m.hits)})),
      roots:this.roots(), dir:this.dir, ...this.get('SELECT COALESCE(SUM(size),0) AS bytes FROM objects')
    };
  }
  versions(doc) {
    const rows=this.all('SELECT v.id,v.doc,v.seq,v.name,v.mtime,v.saved,v.summary,v.note,v.labels,o.size,o.md5 FROM versions v JOIN objects o ON o.sha=v.sha WHERE doc=? ORDER BY seq DESC',doc);
    for(const row of rows)row.labels=JSON.parse(row.labels);
    if(rows.length)rows[0].mtime=this.get('SELECT modifiedAt FROM docs WHERE id=?',doc)?.modifiedAt??rows[0].mtime;
    return rows;
  }
  snapshot({type,id}) {
    const f=type==='mail'?this.get('SELECT * FROM mail WHERE id=?',id):this.get('SELECT * FROM versions WHERE id=?',id);
    if(!f) throw Error('找不到这个版本');
    return {path:this.objectPath(f.sha),name:(type==='mail'?'来稿':'V'+f.seq)+' · '+f.name,mtime:f.mtime,sha:f.sha};
  }
  async resolve(ref,withBytes=true,{maxBytes=Infinity,signal}={}) {
    const f=this.snapshot(ref);
    const st=await fsp.lstat(f.path).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(!st?.isFile())throw Error('本地历史文件缺失或校验失败，请从独立备份恢复');
    if(withBytes && st.size>maxBytes)throw Error('文件超出快速预览上限，请另存副本查看。');
    // 校验交给调用者的同一份字节，避免二次读取期间副本被替换。
    const bytes=withBytes?await fsp.readFile(f.path,{signal}):null;
    const actual=withBytes?crypto.createHash('sha256').update(bytes).digest('hex'):await digestFile(f.path);
    if(actual!==f.sha)throw Error('本地历史文件校验失败，请从独立备份恢复');
    return withBytes?{...f,bytes}:f;
  }
  async restore(ref,dest) {
    const f=await this.resolve(ref,false);
    if(!validName(dest)||ext(dest)!==ext(f.name)||this.protects(dest))throw Error('请选择历史库以外的新文件名，保留原扩展名 '+ext(f.name));
    if(/\.(dwg|dxf)$/i.test(f.name)) {
      // Even if the working drawing has gone missing, "Save a copy" must not recreate it.
      const resolved=path.join(await fsp.realpath(path.dirname(dest)),path.basename(dest));
      if([dest,resolved].some(p=>this.get('SELECT 1 FROM docs WHERE key=?',keyOf(p))))
        throw Error('该位置是已收录图纸的原路径，未覆盖。请另取文件名。');
    }
    await this.publishCopy(f,dest);
  }
  async publishCopy(snapshot,dest,check=()=>{}) {
    const parent=path.dirname(dest);
    const real=await fsp.realpath(parent);
    if(this.protects(real))throw Error('请选择历史库以外的文件夹。');
    const conflict='同名文件已存在，未覆盖。请先核对原件或另存副本。';
    const current=await fsp.lstat(dest).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(current)throw Error(conflict);
    // 先完成独立副本。不能直接链接历史对象，否则用户编辑会一并改坏历史。
    const temp=path.join(parent,'.doctrace-'+crypto.randomUUID()+'.part');
    check();
    const out=await fsp.open(temp,'wx');
    try {
      try {
        await out.writeFile(fs.createReadStream(snapshot.path));
        await out.utimes(new Date(),new Date(snapshot.mtime));
        await out.sync();
      } finally {await out.close();}
      if(await digestFile(temp)!==snapshot.sha)throw Error('临时副本校验失败，未写入目标文件。');
      if(keyOf(await fsp.realpath(parent))!==keyOf(real))throw Error('目标文件夹已改变，请重新选择。');
      check();
      // link 仅在目标不存在时一次呈现完整内容。部分 NAS 不支持，仍须独占创建。
      try {await fsp.link(temp,dest);}
      catch(e) {
        if(!['EPERM','EACCES','ENOTSUP','EOPNOTSUPP','EXDEV','EINVAL','ENOSYS','UNKNOWN'].includes(e.code))throw e;
        check();
        await fsp.copyFile(temp,dest,fs.constants.COPYFILE_EXCL);
      }
    } catch(e) {
      if(e.code==='EEXIST')throw Error(conflict);
      throw e;
    } finally {await fsp.unlink(temp).catch(()=>{});}
    const before=await fsp.lstat(dest);
    if(!before.isFile())throw Error('目标文件发生变化，请检查原件。');
    const sha=await digestFile(dest);
    const end=await fsp.lstat(dest);
    if(!end.isFile() || stampOf(before)!==stampOf(end) || sha!==snapshot.sha)
      throw Error('文件写入后发生变化或校验未通过，请检查原件。');
    return end;
  }
  close() { this.wordIndex=null;this.views.clear();this.statements.clear();this.db.close(); }
}
module.exports={TraceStore,keyOf,under,validName,digestFile,stampOf,identityOf,compareHits};
