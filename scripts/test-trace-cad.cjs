'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {TraceStore}=require('../electron/trace-store.cjs');
const {scratch}=require('./trace-test-support.cjs');
const {createCadTracker,identify,message,fingerprint}=require('../electron/trace-cad.cjs');
const sample=(file,state='ready')=>({state,hwnd:123,path:file,name:path.basename(file),rect:{width:1010,height:650,x:100,y:0}});
async function fixture(t) {
  let db,tracker;
  const events=[];
  const root=await scratch(t,()=>{tracker?.close();db?.close();});
  db=new TraceStore(path.join(root,'vault'));
  const dir=path.join(root,'工作目录'),other=path.join(root,'另一个目录');
  await fs.mkdir(dir);await fs.mkdir(other);
  db.addRoot(dir,'work',['cad']);db.markReady(dir);
  const file=path.join(dir,'道路.dwg'),alt=path.join(dir,'总平.DXF');
  async function record(p,v){await fs.writeFile(p,v);return db.record(await db.read(p));}
  const first=await record(file,'111'),second=await record(file,'222');
  await record(alt,'222');await record(alt,'333');
  const start=(read)=>tracker=createCadTracker({db,read,show:v=>events.push(v),hide:()=>{}});
  return {db,dir,other,file,alt,first,second,record,start,events};
}
test('CAD 只认同路径和已保存字节，等长旧稿、最新、未留版与重复内容分开',async t=>{
  const f=await fixture(t),{db,file,record}=f;
  const m=sample(file);
  const inspect=async()=>message(db,m,await fingerprint(file,new AbortController().signal));
  assert.equal((await inspect()).text,'当前第2版，共2版');
  await fs.writeFile(file,'111');
  assert.equal((await inspect()).text,'当前第1版，共2版 · 旧版');
  await fs.writeFile(file,'333');
  assert.match((await inspect()).text,/尚未留版/);
  await record(file,'111');
  assert.match((await inspect()).text,/无法唯一确认/);
  assert.equal(db.versions(f.first.doc).length,3);
});
test('CAD 同名异路径不借用版号，未保存、暂停、删除、未知和路径冲突均不报当前版',async t=>{
  const {db,dir,other,file,first,record}=await fixture(t);
  const alias=path.join(other,path.basename(file));
  await fs.copyFile(file,alias);
  assert.match(message(db,sample(alias)).text,/未收录/);
  assert.match(message(db,sample(path.join(dir,'新图.dxf'))).text,/尚未留版/);
  assert.match(message(db,sample(file,'dirty')).text,/未保存/);
  assert.match(message(db,sample('新图1.dwg','untitled')).text,/尚未保存/);
  assert.match(message(db,sample('','unknown')).text,/无法确认/);
  assert.equal(identify(db,sample('道路.dwg')),null);
  await record(alias,'aaa');
  assert.equal(identify(db,{...sample(file),mapped:alias}),null);
  db.removeRoot(dir);
  assert.match(message(db,sample(file)).text,/停止监控/);
  db.markMissing(file,dir,Date.now());
  assert.match(message(db,sample(file)).text,/缺失/);
  assert.equal(db.versions(first.doc).length,2);
});
test('CAD 反复采样不刷屏、不写入，切换后超时旧任务不会误报，Ctrl+Alt+H 定位当前图纸',async t=>{
  const {db,file,alt,start,events,first}=await fixture(t);
  const snapshot=()=>JSON.stringify(['docs','versions','objects','roots','marks'].map(table=>db.all('SELECT * FROM '+table)));
  const prior=snapshot(),gate=Promise.withResolvers();
  let reads=0;
  const tracker=start(async(p,signal)=>{reads++;return reads===1?gate.promise:fingerprint(p,signal);});
  await tracker.sample(sample(file));
  await tracker.sample(sample(alt));
  await delay(290);
  await tracker.sample(sample(alt));
  gate.resolve({error:'ENOENT'});
  for(let n=0;n<30;n++)await tracker.sample(sample(alt));
  assert.deepEqual(events.map(v=>v.name),[path.basename(alt)]);
  assert.equal(reads,2);
  await tracker.sample(sample(file));
  await delay(290);
  await tracker.sample(sample(file));
  assert.equal(tracker.history().id,first.doc);
  assert.deepEqual(events.map(v=>v.name),[path.basename(alt),path.basename(file)]);
  await tracker.sample({state:'inactive'});
  assert.equal(tracker.history(),null);
  assert.equal(prior,snapshot());
});
test('CAD 活动图切换、同路径原子替换、缺失、读取失败不会沿用先前结果',async t=>{
  const {file,start,events}=await fixture(t);
  const tracker=start(),m=sample(file);
  await tracker.sample(m);
  await delay(280);
  await fs.rename(file,file+'.moved');
  await fs.writeFile(file,'111');
  await tracker.sample(m);
  assert.match(events[0].text,/不可核对/);
  await tracker.sample({state:'inactive'});
  await fs.unlink(file);await tracker.sample(m);await delay(120);await tracker.sample(m);
  assert.match(events[1].text,/原文件缺失/);
  await tracker.sample(sample(file,'dirty'));await tracker.sample(sample(file,'dirty'));
  assert.match(events[2].text,/未保存/);
});
test('CAD 无法确认时延时提示，临时失焦不重复，退出不再显示',async t=>{
  const {file,start,events}=await fixture(t);
  const tracker=start(),m=sample('','unknown');
  for(let i=0;i<3;i++)await tracker.sample(m);
  assert.equal(events.length,0);
  await tracker.sample(m);assert.equal(events.length,1);
  await tracker.sample({state:'inactive'});
  for(let i=0;i<9;i++)await tracker.sample(m);
  assert.equal(events.length,1);
  tracker.close();
  await tracker.sample(sample(file));assert.equal(events.length,1);
});

test('CAD 原探针的独立线程实际收发模拟 COM 事件，WPS 自动开关保持关闭', {skip:process.platform!=='win32'}, async t=>{
  const root=await scratch(t,()=>{});
  const {execFileSync}=require('node:child_process');
  const {createWpsMonitor}=require('../electron/trace-wps.cjs');
  const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const src=path.join(root,'fake.cs'),out=path.join(root,'fake.exe');
  let code=await fs.readFile(path.join(__dirname,'../electron/wps-probe.cs'),'utf8');
  const at=code.indexOf('[DllImport("oleaut32.dll")]'),end=code.indexOf('class Candidate');
  assert.ok(at>0 && end>at);
  // Keep the real observation and pipe logic. Replace only OS inputs in this temporary build.
  code=code.slice(0,at)+[
    'static int n=0;',
    'class TestDoc { public string Name {get;set;} public string FullName {get;set;} public bool Saved {get;set;} }',
    'class TestApp { public int Hwnd {get;set;} public TestDoc ActiveDocument {get;set;} }',
    'static int GetActiveObject(ref Guid id, IntPtr r, out object app){',
    ' n++; string file=n<3?"测试.dwg":"另一张.dxf";',
    ' app=new TestApp{Hwnd=n==4?43:42,ActiveDocument=new TestDoc{Name=file,FullName=n==5?"":@"C:\\QA\\"+file,Saved=n!=2}};return 0; }',
    'static int WNetGetConnection(string a,StringBuilder b,ref int c){return 2250;}',
    'static IntPtr GetForegroundWindow(){return new IntPtr(42);}',
    'static uint GetWindowThreadProcessId(IntPtr h,out uint p){p=42;return 1;}',
    'static int GetWindowText(IntPtr h,StringBuilder b,int c){return 0;}',
    'static IntPtr GetAncestor(IntPtr h,uint p){return IntPtr.Zero;}',
    'static bool GetWindowRect(IntPtr h,out RECT r){r=new RECT();return false;}',
    'static bool IsWindowVisible(IntPtr h){return true;}',
    'static bool IsIconic(IntPtr h){return false;}',
    'static bool SetProcessDPIAware(){return true;}',
    'static bool SetProcessDpiAwarenessContext(IntPtr p){return true;}',
    'static int DwmGetWindowAttribute(IntPtr h,int a,out RECT r,int s){r=new RECT{Right=1100,Bottom=800};return 0;}',
  ].join('\n')+'\n'+code.slice(end);
  code=code.replace('Type.GetTypeFromProgID("AutoCAD.Application", false)','typeof(TestApp)')
    .replace('lock(PidCache) return LookupProcess(pid);','return "acad";');
  assert.doesNotMatch(code,/extern .*(GetActiveObject|WNetGetConnection|GetForegroundWindow)\(/);
  await fs.writeFile(src,code,{flag:'wx'});
  execFileSync(csc,['/nologo','/target:exe','/codepage:65001','/r:System.Web.Extensions.dll','/out:'+out,src],{windowsHide:true});
  const states=[];
  const monitor=createWpsMonitor({probePath:out,enabled:false,cadEnabled:true,onState:()=>assert.fail('Office disabled'),onCad:m=>states.push(m)});
  try{
    for(let i=0;i<90 && states.length<5;i++)await delay(100);
    assert.deepEqual(states.slice(0,5).map(m=>m.state),['ready','dirty','ready','unknown','untitled']);
    assert.equal(states[0].path,'C:\\QA\\测试.dwg');
    assert.equal(states[2].path,'C:\\QA\\另一张.dxf');
    assert.equal(states[3].path,undefined);
    assert.equal(monitor.isEnabled(),false);
  }finally{monitor.close();await delay(250);}
});
