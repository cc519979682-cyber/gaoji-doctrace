'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {setImmediate:tick}=require('node:timers/promises');
const {scratch,loadIsolated}=require('./trace-test-support.cjs');
const {electronFixture}=require('./trace-test-electron.cjs');

async function desktop(t) {
  const root=await scratch(t);
  const f=electronFixture(root);
  const state={calls:0,closed:0,block:false};
  const item={name:'临时样本.xlsx',path:path.join(root,'临时样本.xlsx'),seq:2,event:123};
  const db={latest:()=>({seq:3}),get:()=>({name:item.name,path:item.path})};
  const service={
    db,quickSave:{busy:()=>state.block}, restoreInfo:()=>item,
    restoreOriginal(ref,event){state.calls++;state.received={ref,event};return state.restore?.promise;},
    close(pending){state.closed++;state.pending=pending;return state.close?.promise;},
  };
  const {createDesktop}=loadIsolated('trace-desktop.cjs',{
    electron:f.electron,
    './trace-sheet-window.cjs':{},
    './trace-service.cjs':{startService(dir,changed,notify){
      assert.equal(dir,path.join(root,'vault'));
      state.notify=notify;
      return service;
    }},
    './trace-peek.cjs':{createPeekController(options){
      state.peek=options;
      return {shutdown(){state.peekStopped=true;if(state.failPeek)throw Error('模拟浮窗关闭失败');},onVaultChanged(){}};
    }},
  },f.globals);
  const instance=createDesktop(()=>{});
  const win=f.windows[0];
  return {...f,root,item,db,service,state,instance,win,
    run:(cmd,arg)=>f.call(win,'trace:command',cmd,arg)};
}

async function main(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=await desktop(t);
  loadIsolated('main.cjs',{
    electron:f.electron,
    './trace-desktop.cjs':{createDesktop(showCompare,settings){
      f.showCompare=showCompare; f.settings=settings; return f.instance;
    }},
    './trace-compare.cjs':{},'./trace-export.cjs':{},
  },f.globals);
  await tick();
  return f;
}

test('退出先处理存版拦截、审阅窗口取消和确认，再等 svc.close，只收尾一次',async t=>{
  const f=await main(t);
  f.state.block=true;
  assert.equal(f.app.quit().prevented,true);
  assert.equal(f.state.closed,0);
  f.state.block=false;
  f.showCompare();
  const compare=f.windows[1];
  assert.equal(f.app.quit().prevented,true);
  assert.equal(compare.messages.at(-1)[0],'app-close-request');
  f.ipcMain.emit('app-close-reply',{},false);
  assert.equal(f.state.closed,0);
  f.state.close=Promise.withResolvers();
  f.app.quit();
  f.ipcMain.emit('app-close-reply',{},true);
  assert.equal(f.state.closed,1);
  assert.equal(f.state.peekStopped,true);
  f.app.emit('window-all-closed');
  assert.equal(f.app.quit().prevented,true);
  await tick();
  assert.equal(f.state.closed,1);
  assert.equal(f.win.isDestroyed(),false);
  assert.equal(f.events.quit,undefined);
  f.state.close.resolve();
  await tick();
  assert.equal(f.events.quit,1);
  assert.equal(f.state.closed,1);
  assert.ok(f.windows.every(w=>w.isDestroyed()));
  assert.deepEqual(f.errors,[]);
});

test('浮窗清理报错也必须等待历史库关闭，不提前销毁应用窗口',async t=>{
  const f=await main(t);
  f.state.close=Promise.withResolvers();
  f.state.failPeek=true;
  f.app.quit();
  await tick();
  assert.equal(f.win.isDestroyed(),false);
  assert.equal(f.state.closed,1);
  f.state.close.resolve();
  await tick();
  assert.equal(f.events.quit,1);
});

test('退出等待刚关闭窗口的比对进程和核验进程真正退出，只各发一次关闭请求',async t=>{
  const f=await main(t);
  const workers=f.state.peek.workers;
  const sheet=workers.fork('trace-sheet-process.cjs','模拟比对');
  const stopSheet=t.mock.method(sheet,'kill');
  workers.stop(sheet);
  assert.equal((await f.run('audit')).value.phase,'running');
  const audit=f.children[1],stopAudit=t.mock.method(audit,'kill');
  f.app.quit();
  await tick();
  assert.equal(f.state.closed,1);
  assert.equal(f.events.quit,undefined);
  assert.equal(stopSheet.mock.callCount(),1);
  assert.equal(stopAudit.mock.callCount(),1);
  assert.throws(()=>workers.fork('trace-audit.cjs','迟到的请求'),/退出/);
  audit.emit('exit',0);
  await tick();
  assert.equal(f.events.quit,undefined);
  sheet.emit('exit',0);
  assert.equal(f.events.quit,undefined);
  await tick();
  assert.equal(f.events.quit,1);
  assert.equal(stopSheet.mock.callCount(),1);
  assert.equal(stopAudit.mock.callCount(),1);
});

test('后台进程仍在启动时关闭，启动后补发停止请求并等待退出回调',async t=>{
  const f=await main(t);
  const workers=f.state.peek.workers;
  const child=workers.fork('trace-preview-worker.cjs','模拟预览');
  const stop=t.mock.method(child,'kill',()=>!!child.pid);
  f.app.quit();
  await tick();
  assert.equal(stop.mock.callCount(),1);
  assert.equal(f.events.quit,undefined);
  child.pid=123;
  child.emit('spawn');
  assert.equal(stop.mock.callCount(),2);
  child.emit('exit',0);
  await tick();
  assert.equal(f.events.quit,1);
});

test('关闭超过 2500ms 时退出，迟到的完成信号不会二次退出',async t=>{
  const f=await main(t);
  f.state.close=Promise.withResolvers();
  f.app.quit();
  t.mock.timers.tick(2499);
  await tick();
  assert.equal(f.win.isDestroyed(),false);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(f.events.quit,1);
  assert.match(f.errors[0][0],/超时/);
  f.state.close.resolve();
  await tick();
  assert.equal(f.events.quit,1);
  assert.equal(f.events.forced,undefined);
  t.mock.timers.tick(3000);
  assert.equal(f.events.forced,true);
});

test('历史库关闭报错仍会收尾，拒绝原因已捕获',async t=>{
  const f=await main(t);
  f.state.close=Promise.withResolvers();
  f.app.quit();
  f.state.close.reject(Error('模拟断开'));
  await tick();
  assert.equal(f.events.quit,1);
  assert.match(f.errors[0][0],/失败/);
  assert.equal(f.win.isDestroyed(),true);
});

test('恢复原位置从确认框到写入结束互斥，托盘退出、浮窗回退和接续历史均无法插入',async t=>{
  const f=await desktop(t);
  const answer=Promise.withResolvers();
  f.events.ask=()=>answer.promise;
  f.state.restore=Promise.withResolvers();
  const ref={doc:1,id:2};
  const work=f.run('restoreOriginal',ref);
  assert.equal(f.instance.blockQuit(),true);
  assert.match((await f.run('restoreOriginal',ref)).error,/正在恢复/);
  await assert.rejects(f.state.peek.confirmRollback(f.win,ref),/正在处理/);
  await assert.rejects(f.state.peek.confirmMove(f.win,ref),/正在处理/);
  assert.equal(f.state.calls,0);
  answer.resolve({response:0});
  await tick();
  assert.equal(f.instance.blockQuit(),true);
  assert.equal(f.state.calls,1);
  assert.deepEqual(f.state.received,{ref,event:f.item.event});
  f.state.restore.resolve('done');
  assert.deepEqual(await work,{value:'done'});
  assert.equal(f.instance.blockQuit(),false);
});

for(const mode of ['取消','关闭窗口','程序退出','弹窗异常','恢复异常']) {
  test('恢复原位置遇到'+mode+'不会越过确认，互斥锁最终释放',async t=>{
    const f=await desktop(t);
    const answer=Promise.withResolvers();
    f.events.ask=()=>answer.promise;
    const work=f.run('restoreOriginal',{doc:1,id:2});
    if(mode==='关闭窗口')f.win.destroy();
    if(mode==='程序退出')await f.instance.shutdown();
    if(mode==='恢复异常')f.service.restoreOriginal=()=>{throw Error('恢复异常');};
    if(mode==='弹窗异常')answer.reject(Error(mode));
    else answer.resolve({response:mode==='取消'?1:0});
    const result=await work;
    if(mode.endsWith('异常'))assert.equal(result.error,mode);
    assert.equal(f.state.calls,0);
    assert.equal(f.instance.blockQuit(),false);
  });
}

test('来稿关联丢失、最新版本丢失或命中为空时通知可降级，原件不存在时给出中文提示',async t=>{
  const f=await desktop(t);
  const mail={id:1,name:'来稿.xlsx',projectCopy:true,hits:[{doc:4,kind:'exact',seq:1,summary:'相同'}]};
  const notice=()=>f.win.messages.at(-1)[1];
  f.state.notify(mail);
  assert.match(notice().body,/当前 V3/);
  const get=f.db.get;
  f.db.get=()=>undefined;
  f.state.notify(mail);
  assert.match(notice().body,/重新核对/);
  f.db.get=get;
  f.db.latest=()=>null;
  f.state.notify(mail);
  assert.match(notice().title,/记录已变化/);
  f.state.notify({...mail,hits:[]});
  assert.match(notice().body,/未找到/);
  f.state.notify({...mail,hits:null,priorMail:{name:'来稿甲.xlsx'}});
  assert.match(notice().body,/来稿甲/);
  const result=await f.run('open',1);
  assert.match(result.error,/原件当前不可用/);
  assert.doesNotMatch(result.error,/ENOENT|lstat/);
});

test('设置写盘失败不污染内存，后续其他设置成功也不会带上失败的值',async t=>{
  const f=await main(t);
  const config=path.join(f.root,'settings.json');
  f.settings.setSetting('peekAutoBadge',true);
  const original=process.env.DOCDIFF_TEST_FAIL_WRITES;
  process.env.DOCDIFF_TEST_FAIL_WRITES='1';
  try {
    const r=await f.call(f.win,'settings-set','peekAutoBadge',false);
    assert.equal(r.ok,false);
    assert.equal(f.settings.getSetting('peekAutoBadge'),true);
  } finally {
    if(original===undefined)delete process.env.DOCDIFF_TEST_FAIL_WRITES;
    else process.env.DOCDIFF_TEST_FAIL_WRITES=original;
  }
  f.settings.setSetting('language','zh');
  assert.deepEqual(JSON.parse(await fs.readFile(config,'utf8')),{peekAutoBadge:true,language:'zh'});
});

test('桌面渲染会话拒绝外部网络与权限请求',async t=>{
  const {events}=await main(t);
  assert.equal(events.switch,'disable-background-networking');
  assert.deepEqual(events.urls,['http://*/*','https://*/*','ws://*/*','wss://*/*']);
  assert.deepEqual(await new Promise(resolve=>events.request({},resolve)),{cancel:true});
  assert.equal(await new Promise(resolve=>events.permission(null,'geolocation',resolve)),false);
});
