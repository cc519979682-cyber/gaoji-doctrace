'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setImmediate:tick}=require('node:timers/promises');
const {TraceStore}=require('../electron/trace-store.cjs');
const {localWorkbookLimit}=require('../electron/trace-ai-excel.cjs');
const {scratch,loadIsolated}=require('./trace-test-support.cjs');
const {electronFixture}=require('./trace-test-electron.cjs');
const {createWorkers}=require('../electron/trace-workers.cjs');

async function fixture(t) {
  let store,peek;
  const root=await scratch(t,()=>{peek?.shutdown();store?.close();});
  const f=electronFixture(root);
  store=new TraceStore(path.join(root,'vault'));
  const sample=path.join(root,'模拟表格.xlsx');
  async function version(p,text){
    await fs.writeFile(p,text);
    return store.record(await store.read(p));
  }
  const a=await version(sample,'first'), b=await version(sample,'second');
  const other=await version(path.join(root,'模拟文件.pdf'),'pdf');
  const states=[],saves=[];
  const {createPeekController}=loadIsolated('trace-peek.cjs',{
    electron:f.electron,
    './trace-sheet-window.cjs':{},
    './trace-wps-open.cjs':{createWpsOpener:()=>({clean:async()=>{}})},
    './trace-wps.cjs':{
      ...require('../electron/trace-wps.cjs'),
      createWpsMonitor({onState,cadEnabled}){
        f.events.cadEnabled=cadEnabled;
        f.events.onState=onState;
        return {probe:async()=>({paths:[]}),close(){},setEnabled:value=>states.push(value),setCadEnabled:value=>{f.events.cadEnabled=value;}};
      },
    },
  },f.globals);
  peek=createPeekController({store,getSetting:key=>key==='peekAutoBadge',history:{possibleMoves:()=>[],canRollback:()=>false},
    workers:createWorkers(f.electron.utilityProcess),
    quickSave:{eligible:()=>true,async save(target){saves.push(target);return {seq:1};}},
    setSetting:(...args)=>f.events.persist?.(...args),
  });
  const preview=versionId=>f.call(f.windows[0],'peek:op','preview',{versionId});
  const viewers=()=>f.windows.filter(w=>w.url?.endsWith('peek-viewer.html')&&!w.isDestroyed());
  return {...f,sample,store,peek,a,b,other,states,saves,preview,viewers};
}

test('不支持的格式、无效记录和过大的索引先拦截，完全不调用 resolve',async t=>{
  const f=await fixture(t);
  await f.peek.open();
  const read=t.mock.method(f.store,'resolve',async()=>assert.fail('不应读取副本'));
  assert.match((await f.preview(f.other.id)).error,/DOCX/);
  assert.match((await f.preview(99999)).error,/找不到/);
  for(const size of [0,-1,localWorkbookLimit+1]){
    f.store.run('UPDATE objects SET size=? WHERE sha=(SELECT sha FROM versions WHERE id=?)',size,f.a.id);
    assert.match((await f.preview(f.a.id)).error,/上限/);
  }
  assert.equal(read.mock.callCount(),0);
  assert.equal(f.viewers().length,0);
  assert.equal(f.children.length,0);
});

test('第一次读盘晚于第二次结束，只显示最后选中的版本，旧请求被取消',async t=>{
  const f=await fixture(t);
  await f.peek.open();
  const delayed=Promise.withResolvers();
  let oldSignal;
  t.mock.method(f.store,'resolve',async ({id},bytes,options)=>{
    assert.equal(bytes,true);
    assert.equal(options.maxBytes,localWorkbookLimit);
    if(id===f.a.id){oldSignal=options.signal;return delayed.promise;}
    return {bytes:Buffer.from('latest')};
  });
  const old=f.preview(f.a.id);
  assert.equal((await f.preview(f.b.id)).ok,true);
  assert.equal(oldSignal.aborted,true);
  delayed.resolve({bytes:Buffer.from('old')});
  await old;
  assert.equal(f.viewers().length,1);
  assert.equal(f.children.length,1);
  assert.equal(f.children[0].data.bytes.toString(),'latest');
  f.children[0].emit('message',{detail:'ok'});
  assert.equal(f.children[0].killed,true);
  assert.equal(f.viewers()[0].messages.at(-1)[1].versionId,f.b.id);
});

test('窗口页面加载期间再点预览，旧页面无法创建后台任务或覆盖新版',async t=>{
  const f=await fixture(t);
  await f.peek.open();
  const started=Promise.withResolvers(), delayed=Promise.withResolvers();
  f.events.load=win=>{started.resolve(win);return delayed.promise;};
  const first=f.preview(f.a.id);
  const old=await started.promise;
  f.events.load=null;
  assert.equal((await f.preview(f.b.id)).ok,true);
  assert.ok(old.isDestroyed());
  delayed.reject(Error('aborted'));
  assert.equal((await first).ok,true);
  assert.equal(f.viewers().length,1);
  assert.equal(f.children.length,1);
  assert.equal(f.children[0].data.seq,2);
  const active=f.viewers()[0];
  await f.preview(f.a.id);
  assert.ok(active.isDestroyed());
  assert.ok(f.children[0].killed);
  f.children[0].emit('message',{error:'stale'});
  assert.equal(f.viewers()[0].messages.length,0);
  f.children[1].emit('error',Error('offline'));
  assert.match(f.viewers()[0].messages.at(-1)[1].error,/预览进程/);
  assert.ok(f.children[1].killed);
});

test('读盘过程中退出，迟到的文件内容不会创建窗口或预览进程',async t=>{
  const f=await fixture(t);
  await f.peek.open();
  const read=Promise.withResolvers();
  t.mock.method(f.store,'resolve',()=>read.promise);
  const pending=f.preview(f.a.id);
  f.peek.shutdown();
  read.resolve({bytes:Buffer.from('stale')});
  await pending;
  assert.equal(f.viewers().length,0);
  assert.equal(f.children.length,0);
});

test('页面载入失败时清理隐藏窗口，原浮窗可重试',async t=>{
  const f=await fixture(t);
  await f.peek.open();
  f.events.load=()=>{throw Error('本地页面不可用');};
  assert.match((await f.preview(f.a.id)).error,/不可用/);
  assert.equal(f.viewers().length,0);
  f.events.load=null;
  assert.equal((await f.preview(f.a.id)).ok,true);
  assert.equal(f.viewers().length,1);
});

test('关闭自动浮标写盘失败时不改变已生效的开关和探针',async t=>{
  const f=await fixture(t);
  f.events.persist=()=>{throw Error('模拟写盘失败');};
  assert.throws(()=>f.peek.setAutoBadge(false),/写盘/);
  assert.equal(f.peek.status().autoBadge,true);
  assert.deepEqual(f.states,[]);
  f.events.persist=(key,value)=>{
    assert.equal(key,'peekAutoBadge');
    assert.equal(value,false);
    assert.equal(f.peek.status().autoBadge,true);
  };
  assert.equal(f.peek.setAutoBadge(false).autoBadge,false);
  assert.deepEqual(f.states,[false]);
});

test('快捷保存传递完整 64 位窗口句柄与有符号 32 位句柄，拒绝失真值', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);
  f.events.onState({foregroundWps:true,foregroundOffice:true,hwnd:10,foregroundApp:'wps',
    rect:{x:0,y:0,width:1280,height:750},paths:[{path:f.sample,app:'ket',active:true,hwndMatch:true,readOnly:false}]});
  await tick();
  const pill=f.windows[0],state=pill.messages.at(-1)[1];
  assert.equal(state.canSave,true);
  for(const handle of [0x10000000an,-17n,9007199254740993n]){
    const buf=Buffer.alloc(handle<0n?4:8);
    if(buf.length===4)buf.writeInt32LE(Number(handle));else buf.writeBigInt64LE(handle);
    pill.getNativeWindowHandle=()=>buf;
    const result=await f.call(pill,'peek:op','saveFromPill',state);
    if(handle>9007199254740991n)assert.match(result.error,/浮窗/);
    else assert.equal(result.ok,true);
  }
  assert.deepEqual(f.saves.map(s=>s.pill),[4294967306,-17]);
});

test('CAD 提示单独授权，默认关闭，写盘失败不启动探针，不改 Office 浮窗',async t=>{
  const f=await fixture(t);
  assert.equal(f.peek.status().cadHints,false);
  assert.equal(f.events.cadEnabled,false);
  f.events.persist=()=>{throw Error('写盘失败');};
  assert.throws(()=>f.peek.setCadHints(true),/写盘/);
  assert.equal(f.events.cadEnabled,false);
  const saved=[];
  f.events.persist=(...v)=>saved.push(v);
  assert.equal(f.peek.setCadHints(true).cadHints,true);
  assert.equal(f.events.cadEnabled,true);
  assert.equal(f.peek.status().autoBadge,true);
  assert.equal(f.peek.setCadHints(false).cadHints,false);
  assert.equal(f.events.cadEnabled,false);
  assert.deepEqual(saved,[['cadHints',true],['cadHints',false]]);
});
