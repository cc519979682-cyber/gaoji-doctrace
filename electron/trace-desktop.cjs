'use strict';
const {app,BrowserWindow,ipcMain,Menu,Tray,Notification,dialog,shell,nativeImage,clipboard,safeStorage,utilityProcess}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {startService}=require('./trace-service.cjs');
const {under,validName}=require('./trace-store.cjs');
const {extensions,ALL_FORMATS,normalizeFormats}=require('./trace-formats.cjs');
const {normalizeMD5}=require('./trace-hash.cjs');
const {compareExtensions, family, localPair}=require('./trace-local.cjs');
const {openSheetWindow}=require('./trace-sheet-window.cjs');
const {createWorkers}=require('./trace-workers.cjs');
const {createPeekController}=require('./trace-peek.cjs');
const icon=path.join(__dirname,'..','build','trace.png');
let activeVault;

function createDesktop(openCompare, options={}) {
  const workers=createWorkers(utilityProcess);
  let quit=false, tray=null, timer, alert, lastNotice, missingTimer, recovering=false, peek=null;
  const missing=new Map();
  const win=new BrowserWindow({
    width:1260,height:830,minWidth:985,minHeight:660,backgroundColor:'#f7f8f8',title:'稿迹',show:false,
    icon,autoHideMenuBar:true,
    titleBarStyle:'hidden',titleBarOverlay:{color:'#ffffff',symbolColor:'#405653',height:42},
    webPreferences:{preload:path.join(__dirname,'trace-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  function show() {if(quit||win.isDestroyed())return;if(win.isMinimized())win.restore();win.show();win.focus();}
  function send(msg){if(!quit&&!win.isDestroyed())win.webContents.send('trace:event',msg);}
  function notifyMainReload(){if(!quit&&!timer)timer=setTimeout(()=>{timer=null;if(!win.isDestroyed()&&win.isVisible())send({type:'reload'});},250);}
  function changed(){peek?.onVaultChanged();notifyMainReload();}
  win.on('show',()=>send({type:'reload'}));
  function notify({id,hits,name,projectCopy,priorMail}) {
    if(quit || win.isDestroyed())return;
    const h=hits?.[0], doc=h&&svc.db.latest(h.doc);
    if(priorMail && h?.kind!=='exact'){
      pushNotice('open',id,'以前收过相同文件',name+' · 与已收来稿《'+priorMail.name+'》内容一致',name);
      return;
    }
    const related=h&&svc.db.get('SELECT name FROM docs WHERE id=?',h.doc);
    if(h && (!related || !doc)) {
      pushNotice('open',id,'匹配记录已变化',name+' · 请重新核对来稿',name);
      return;
    }
    const title=projectCopy && h
      ? (h.kind==='exact'?'项目新增文件与已存版本完全一致':'项目新增文件与已有文档高度相似')
      : !h?'有新来稿':h.kind==='exact'?'来稿与已存版本完全一致':'发现相似来稿，请核对';
    const body=h?name+' · '+(h.kind==='exact'?'对应':'接近')+'《'+related.name+'》V'+h.seq+'，当前 V'+doc.seq+'\n'+(h.summary||''):name+(/\.docx$/i.test(name)?' · 未找到相似工作稿':' · 未找到完全一致的版本');
    pushNotice('open',id,title,body,name);
  }
  function onDeleted(item) {
    if(quit)return;
    missing.set(item.id,item);
    if(missingTimer)return;
    missingTimer=setTimeout(()=>{
      missingTimer=null;
      const items=[...missing.values()].filter(d=>store.get('SELECT id FROM deletions WHERE doc=? AND resolvedAt IS NULL',d.id));
      missing.clear();
      if(quit||!items.length)return;
      const first=items[0],title=items.length===1?'原位置找不到文件':items.length+' 份文件在原位置消失';
      const body=first.name+(items.length>1?' 等':'')+' · 可能被删除、移动或改名。历史版本已保留。';
      pushNotice('deleted',first.id,title,body,first.name);
    },650);
  }
  function pushNotice(type,id,title,body,name) {
    const target={type,id};
    lastNotice=target;
    send({type:type==='deleted'?'missingNotice':'notice',id,title,body});
    tray?.setToolTip(('稿迹 · '+title+' · '+name).slice(0,110));
    if(!win.isFocused())win.flashFrame(true);
    const fallback=()=>{
      if(lastNotice!==target || !tray || process.platform!=='win32')return;
      try{tray.displayBalloon({title,content:body.slice(0,215),noSound:true});}catch{}
    };
    if(Notification.isSupported()){
      try{
        alert=new Notification({title:'稿迹  ·  '+title,body,icon,silent:true});
        alert.on('click',()=>{show();send(target);});
        alert.on('failed',fallback);
        alert.show();
      }catch{fallback();}
    } else fallback();
  }
  const svc=startService(path.join(app.getPath('userData'),'vault'),changed,notify,{onDeleted});
  const store=svc.db;
  activeVault=store;
  // Both windows use this one confirmation route. The dialog is bound to
  // the exact head from the clicked row, not a later foreground document.
  async function confirmRollback(parent,ref,stillHere=()=>true) {
    if(recovering||quit)throw Error('正在处理文件，请稍后重试。');
    const item=svc.rollbackInfo(ref);
    recovering=true;
    try {
      const result=await dialog.showMessageBox(parent,{
        type:'warning',title:'恢复到这一版',
        message:'用 V'+item.seq+' 的内容恢复《'+item.name+'》？',
        detail:'请先保存并关闭这份文件，再确认恢复。\n\n原文件将变成 V'+(item.current+1)+'，文件名不变。V'+item.current+' 和此前各版都会保留。\n\n'+item.path,
        buttons:['确认恢复','取消'],defaultId:1,cancelId:1,noLink:true,
      });
      if(result.response!==0)return;
      if(quit||parent.isDestroyed()||!stillHere())throw Error('文件已切换，请重新选择版本。');
      return await svc.rollback(item);
    } finally {recovering=false;}
  }
  async function confirmMove(parent,ref,stillHere=()=>true) {
    if(recovering||quit)throw Error('正在处理文件，请稍后重试。');
    const row=svc.moveInfo(ref);
    const small=parent!==win;
    recovering=true;
    try {
      const answer=await dialog.showMessageBox(parent,{
        type:'question',title:'核对改名或移动',message:'这两份记录属于同一份文件吗？',
        detail:'原来（'+row.oldCount+' 版）\n'+row.oldPath+'\n\n现在（'+row.newCount+' 版）\n'+row.newPath+
          '\n\n接上历史会保留两边的版本，原件不变。核对后再接续，接上后不能一键拆分。',
        buttons:small?['是，接上历史','分开保留','稍后再说']:['是，接上历史','取消'],
        defaultId:small?2:1,cancelId:small?2:1,noLink:true,
      });
      if(quit || parent.isDestroyed() || !stillHere())return;
      if(answer.response===0)return await svc.joinMove(row);
      if(small && answer.response===1) {
        svc.dismissMove(row);
        return {doc:row.newDoc,separate:true};
      }
    } finally {recovering=false;}
  }
  peek=createPeekController({
    store,
    workers,
    quickSave:svc.quickSave,
    history:svc,
    confirmRollback,
    confirmMove,
    icon,
    openCompare,
    openMainDoc(docId){
      show();
      if(docId)send({type:'doc',id:docId});
    },
    onMutated:notifyMainReload,
    getSetting:options.getSetting,
    setSetting:options.setSetting,
    writeJob,
  });
  let auditChild, auditState={phase:'idle'};
  function finishAudit(state) {
    const child=auditChild;
    auditChild=null;
    auditState=state;
    if(!quit)send({type:'audit',state});
    workers.stop(child);
    return state;
  }
  function audit() {
    if(auditChild)return auditState;
    const child=workers.fork('trace-audit.cjs','稿迹 历史库校验');
    auditChild=child;
    auditState={phase:'running',done:0,total:0,errors:0,issues:[]};
    const failed=()=>{
      if(auditChild===child)finishAudit({phase:'failed',message:'校验进程已退出，请重试。'});
    };
    child.on('error',failed);
    child.on('exit',failed);
    child.on('message',state=>{
      if(auditChild!==child)return;
      if(state.phase!=='running'){finishAudit(state);return;}
      auditState=state;
      if(win.isVisible())send({type:'audit',state});
    });
    try {child.postMessage({dir:store.dir});} catch {failed();}
    return auditState;
  }
  let ai;
  function optionalAI() {
    if(!ai) ai=require('./trace-ai.cjs').createAI(store,app.getPath('userData'),safeStorage);
    return ai;
  }
  const splitChoice=async (label,folder=false,multiple=false,formats=ALL_FORMATS)=>{
    const r=await dialog.showOpenDialog(win,{title:label,properties:[folder?'openDirectory':'openFile',...(multiple?['multiSelections']:[])],
      ...(!folder?{filters:[{name:'项目文档和图纸',extensions:extensions(formats)}]}:{})});
    return r.canceled?[]:r.filePaths;
  };
  // 手动收件、分组和另存不经过监控队列。退出时也要等已开始的写操作。
  const pendingWrites=new Set();
  async function writeJob(start) {
    if(quit)throw Error('稿迹正在退出。');
    const job=start();
    pendingWrites.add(job);
    try {return await job;} finally {pendingWrites.delete(job);}
  }
  async function incoming(paths) {
    const out=[];
    for(const p of paths){
      if(quit)break;
      try {
        const result=await writeJob(async()=>store.receive(await store.read(p,{allowOpaque:true}),true));
        out.push({id:result.id});changed();
      } catch(e){out.push({error:path.basename(p)+' · '+e.message});}
    }
    return out;
  }
  async function run(cmd,arg) {
    if(quit)throw Error('稿迹正在退出。');
    switch(cmd) {
      case 'aiState':return optionalAI().state();
      case 'aiSave':return optionalAI().save(arg);
      case 'aiClear':return optionalAI().clear();
      case 'aiPreview':return optionalAI().preview(arg);
      case 'aiGenerate':return optionalAI().generate(arg);
      case 'aiCancel':return ai?.cancel(arg);
      case 'state': return {...svc.list(),audit:auditState};
      case 'audit': return audit();
      case 'cancelAudit': return auditChild?finishAudit({phase:'cancelled'}):auditState;
      case 'versions': return store.versions(arg);
      case 'drawingStat': {
        // Only read the selected, still-monitored file's metadata. No path from the renderer.
        if(!Number.isSafeInteger(arg))return null;
        const d=store.get('SELECT path FROM docs WHERE id=?',arg);
        if(!d?.path||!/\.(dwg|dxf)$/i.test(d.path)||!svc.canRollback(d.path))return null;
        const info=await fs.promises.lstat(d.path).catch(()=>null);
        return info?.isFile()?{mtime:info.mtimeMs,size:info.size}:null;
      }
      case 'hashLookup':{
        if(!arg || !Object.keys(arg).length) {
          const selection=await dialog.showOpenDialog(win,{title:'选择文件进行 MD5 快查，不会收录文件',properties:['openFile']});
          if(selection.canceled||!selection.filePaths[0])return;
          arg={path:selection.filePaths[0]};
        }
        return svc.hashes.search(arg);
      }
      case 'locate':{
        const p=await svc.hashes.locate(arg);
        shell.showItemInFolder(p);
        return p;
      }
      case 'copyMD5':clipboard.writeText(normalizeMD5(arg));return true;
      case 'add': {
        const kind=typeof arg==='string'?arg:arg.kind;
        const formats=normalizeFormats(arg?.formats);
        const [p]=await splitChoice(kind==='inbox'?'选择专用来稿文件夹':kind==='file'?'选择要持续留版的工作稿':'选择工作稿文件夹',kind!=='file',false,formats);
        if(!p)return;
        if(kind==='file' && !validName(p,formats))throw Error('请选择支持的文件格式');
        svc.add(p,kind==='inbox'?'inbox':'work',formats);return p;
      }
      case 'remove':svc.remove(arg);return;
      case 'rescan':await svc.rescan();return;
      case 'selectGroup':return splitChoice('选择同一份文档的多份历史稿',false,true);
      case 'group':{
        const result=await writeJob(()=>store.group(arg.paths,arg.title));changed();return result;
      }
      case 'incoming':return incoming(arg?.length?arg:await splitChoice('选择同事发来的文件',false,true));
      case 'seen':store.seen(arg);changed();return;
      case 'recheck':await writeJob(()=>store.recheck(arg));changed();return;
      case 'note':store.note(arg.id,arg.label);changed();return;
      case 'tag':return svc.tag(arg);
      case 'rollback':return confirmRollback(win,arg);
      case 'dismissMove':return svc.dismissMove(arg);
      case 'joinMove':return confirmMove(win,arg);
      case 'open': {
        const d=store.get('SELECT path FROM docs WHERE id=?',arg);
        if(!d?.path||!validName(d.path)||!family(d.path)||!(await fs.promises.lstat(d.path).catch(()=>null))?.isFile())throw Error('原件当前不可用。仍可将历史版本另存为副本。');
        const err=await shell.openPath(d.path);if(err)throw Error(err);return;
      }
      case 'comparePick':{
        const choice=await dialog.showOpenDialog(win,{title:'选择本机比对文件',properties:['openFile'],
          filters:[{name:'Excel、Word、PDF',extensions:compareExtensions},
            ...['excel','word','pdf'].map(kind=>({name:kind.toUpperCase(),extensions:extensions([kind])}))]});
        const file=choice.filePaths[0];
        if(choice.canceled||!file)return;
        return {type:'file',path:file,name:path.basename(file)};
      }
      case 'compare':{
        if(!arg){openCompare();return;}
        const {kind,files}=await localPair(store,arg);
        if(quit)return;
          if(kind==='excel') openSheetWindow(files,store,icon,workers);
        else openCompare(files);
        return;
      }
      case 'restore':{
        const f=store.snapshot(arg),ext=path.extname(f.name).slice(1).toLowerCase();
        const s=await dialog.showSaveDialog(win,{title:'另存历史副本，不会覆盖同名文件',defaultPath:f.name.replace(/ · /,'_副本_'),filters:[{name:ext.toUpperCase()+' 文件',extensions:[ext]}]});
        if(s.canceled||!s.filePath)return;
        await writeJob(()=>store.restore(arg,s.filePath));if(!quit)shell.showItemInFolder(s.filePath);return s.filePath;
      }
      case 'restoreOriginal':{
        if(recovering||quit)throw Error('正在恢复文件，请稍候。');
        const item=svc.restoreInfo(arg);
        recovering=true;
        try {
          const result=await dialog.showMessageBox(win,{
            type:'question',title:'恢复到原位置',message:'将《'+item.name+'》的 V'+item.seq+' 恢复到原位置？',
            detail:item.path+'\n\n将在原路径新建文件，必要时补建项目内的子目录。已有同名文件时不会覆盖。',
            buttons:['恢复到原位置','取消'],defaultId:1,cancelId:1,noLink:true
          });
          if(result.response!==0||quit||win.isDestroyed())return;
          return await svc.restoreOriginal(arg,item.event);
        } finally {recovering=false;}
      }
      case 'folder':await shell.openPath(store.dir);return;
      case 'pin': return app.getLoginItemSettings({args:['--tray']}).openAtLogin;
      case 'togglePin': {
        if(!app.isPackaged)throw Error('请使用打包版设置登录启动');
        app.setLoginItemSettings({openAtLogin:!!arg,args:['--tray']});return app.getLoginItemSettings({args:['--tray']}).openAtLogin;
      }
      case 'peekState': return peek.status();
      case 'peekToggleAuto': return peek.setAutoBadge(!!arg);
      case 'cadToggle': return peek.setCadHints(arg === true);
      case 'peekOpen': await peek.open({preferRecent:true}); return true;
      case 'quit': app.quit();return;
      default:throw Error('不支持此操作');
    }
  }
  ipcMain.handle('trace:command',async(e,cmd,arg)=>{
    if(e.sender!==win.webContents)throw Error('请从稿迹窗口操作');
    try{return {value:await run(cmd,arg)};}catch(err){return {error:String(err.message||err)};}
  });
  const trayHint='稿迹 · 单击看历史，右键打开主窗口或设置';
  const quick=()=>{if(!quit)void peek.open({preferRecent:true});};
  win.on('focus',()=>{win.flashFrame(false);tray?.setToolTip(trayHint);});
  win.on('close',e=>{
    if(!quit && tray){ e.preventDefault();win.hide(); }
  });
  const img=nativeImage.createFromPath(icon);
  if(!img.isEmpty()) {
    tray=new Tray(img.resize({width:20,height:20}));
    tray.setToolTip(trayHint);
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'查看历史 (Ctrl+Alt+H)',click:quick},
      {label:'打开主窗口',click:show},
      {label:'监控设置',click:()=>{show();send({type:'settings'});}},
      {label:'检查来稿…',click:()=>{show();send({type:'pick'});}},
      {label:'立即检查',click:()=>svc.rescan()},
      {type:'separator'},{label:'退出稿迹',click:()=>app.quit()}
    ]));
    tray.on('click',quick);
    tray.on('balloon-click',()=>{show();if(lastNotice)send(lastNotice);});
  }
  win.once('ready-to-show',()=>{
    if(tray && process.argv.includes('--tray'))return;
    if(tray && process.argv.includes('--quick') && store.get('SELECT 1 FROM docs LIMIT 1'))quick();
    else show();
  });
  win.loadURL('app://local/trace.html');
  return {show,quick, async ingest(paths){show();const files=paths.filter(p=>validName(p));if(files.length){const m=await incoming(files);if(m[0]?.id)send({type:'open',id:m[0].id});}},
    blockQuit(){
      if(svc.quickSave.busy()){
        dialog.showMessageBox(win,{type:'info',message:'正在存一版，请在完成后再退出稿迹。'});
        return true;
      }
      if(!recovering)return false;
      show();
      dialog.showMessageBox(win,{type:'info',message:'正在恢复文件，请在完成后再退出稿迹。'});
      return true;
    },
    async shutdown(){
      quit=true;
      clearTimeout(timer);clearTimeout(missingTimer);
      // 任一界面资源清理失败都不能跳过其余清理或提前结束对数据库的等待。
      for(const stop of [
        ()=>peek?.shutdown(),
        ()=>{if(auditChild)finishAudit({phase:'cancelled'});},
        ()=>ai?.close(),
        ()=>tray?.destroy(),
      ]){
        try {stop();} catch(err) {console.warn('退出时清理资源失败',err);}
      }
      peek=null;tray=null;
      const stopped=workers.close();
      try {await svc.close(pendingWrites);} finally {await stopped;}
    }};
}

function assertOutsideVault(p) {
  if(p&&(activeVault ? activeVault.protects(p) : under(p,path.join(app.getPath('userData'),'vault'))))throw Error('不能改写稿迹的历史版本。请选择其他位置。');
}
module.exports={createDesktop,assertOutsideVault};
