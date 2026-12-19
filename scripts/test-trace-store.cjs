'use strict';
// node scripts/test-trace-store.cjs — 仅使用系统临时目录和现场生成的文档。
const { test } = require('node:test');
const {fixtureLink}=require('./trace-test-support.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { TraceStore, validName } = require('../electron/trace-store.cjs');

const changes = [
  '启动踏勘，核查初步设计和道路红线，保留现状沟渠。',
  '第一轮复核后考虑更新沟底铺装，保留两侧护坡。',
  '根据居民意见调整走向，增设两座检查井和一处过路管。',
  '主管部门反馈后调整道路宽度，取消新增检查井。',
  '为避让地下管线，新建排水沟改在道路西侧实施。',
  '完成现场联合复测，附上路面结构图和最新位置图。',
];
function draft(index, value = 30 + index) {
  return [
    '青山村排水工程方案讨论稿',
    '施工区域位于支路北段，沟渠与原有水系相连，交叉口应保留通行条件。',
    changes[index],
    '暂估费用为 ' + value + ' 万元。最终以现场核定资料为准。',
  ];
}
async function makeDoc(lines, metadata = '') {
  const zip = new JSZip();
  const xml = lines.map(s => '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>').join('');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + xml + '</w:body></w:document>');
  zip.file('docProps/core.xml', '<meta>' + metadata + '</meta>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function fixture(t) {
  const parent = require('node:os').tmpdir();
  const dir = await fs.mkdtemp(path.join(parent, 'doctrace-store-'));
  const live = path.join(dir, '工作目录'), inbox = path.join(dir, '外部来稿'), history = path.join(dir, '历史库');
  const state = { live, inbox, history, db: null };
  t.after(async () => {
    state.db?.close();
    assert.equal(path.dirname(dir), parent);
    assert.ok(/^doctrace-store-[a-z0-9]+$/i.test(path.basename(dir)));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  await fs.mkdir(live);
  await fs.mkdir(inbox);
  state.db = new TraceStore(history);
  return state;
}

test('同一内容用不同扩展名并发入库，迟到的二进制记录不能抹掉已提取的 Word 正文',{timeout:6000},async t=>{
  const {db,live}=await fixture(t);
  const word=path.join(live,'示例.docx'),binary=path.join(live,'示例.docm');
  const bytes=await makeDoc(draft(0));
  await fs.writeFile(word,bytes);
  await fs.copyFile(word,binary);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const rename=fs.rename;
  let calls=0;
  t.mock.method(fs,'rename',async(tmp,dest)=>{
    if(++calls===1){
      started.resolve();
      await release.promise;
      throw Object.assign(Error('exists'),{code:'EEXIST'});
    }
    return rename(tmp,dest);
  });
  const delayed=db.read(binary);
  await started.promise;
  const parsed=await db.read(word);
  release.resolve();
  assert.equal((await delayed).sha,parsed.sha);
  assert.match(db.feature(parsed.sha).text,/青山村/);
});

test('迁移后显示联接目标，沿用原有版本并同时保护两个入口',async t=>{
  const state=await fixture(t);
  const {live,history,db}=state;
  const p=path.join(live,'图纸.dwg');
  await fs.writeFile(p,'original');
  const first=db.record(await db.read(p));
  db.close();
  state.db=null;
  const dest=path.join(path.dirname(history),'档案','vault');
  await fs.mkdir(path.dirname(dest));
  await fs.rename(history,dest);
  await fixtureLink(dest,history,process.platform==='win32'?'junction':'dir');
  const moved=state.db=new TraceStore(history);
  assert.equal(moved.list().dir,await fs.realpath(dest));
  assert.equal(moved.list().docs.length,1);
  for(const base of [history,dest]){
    assert.throws(()=>moved.addRoot(base,'work'),/数据目录/);
    assert.throws(()=>moved.addRoot(path.dirname(base),'work'),/数据目录/);
    await assert.rejects(moved.restore(first,path.join(base,'新.dwg')),/历史库/);
    await assert.rejects(moved.read(path.join(base,'测试.dwg')),/历史库/);
  }
  await fs.writeFile(p,'changed');
  assert.equal(moved.record(await moved.read(p)).seq,2);
  assert.equal((await moved.resolve(first)).bytes.toString(),'original');
  await fs.unlink(history);
  await assert.rejects(fs.lstat(history),{code:'ENOENT'});
  assert.equal((await moved.resolve(first)).bytes.toString(),'original');
});

test('六次改稿 → 识别改名、旧版小改与新材料 → 重启找回 → 恢复不覆盖', async t => {
  const state = await fixture(t);
  const { db, live, inbox } = state;
  const target = path.join(live, '排水工程.docx');
  const received = path.join(inbox, '转发附件（改名）.docx');
  db.addRoot(live, 'work');
  db.addRoot(inbox, 'inbox');
  db.markReady(live);
  const snapshots = [], ids = [];
  for (let i = 0; i < 6; i++) {
    snapshots.push(await makeDoc(draft(i)));
    await fs.writeFile(target, snapshots[i]);
    const loaded = await db.read(target);
    const r = db.tx(() => db.record(loaded));
    assert.equal(r.seq, i + 1);
    assert.equal(r.changed, true);
    ids.push(r.id);
    assert.equal(db.record(loaded).changed, false, '未改变的内容不重复留版');
  }
  const stateBefore = db.list();
  assert.equal(stateBefore.docs.length, 1);
  const doc = stateBefore.docs[0].id;
  assert.deepEqual(db.versions(doc).map(v => v.seq), [6, 5, 4, 3, 2, 1]);
  assert.equal(stateBefore.docs[0].latest, ids[5]);
  assert.equal(stateBefore.bytes, snapshots.reduce((n, buf) => n + buf.length, 0));
  db.note(ids[2], '  现场意见  ');

  await fs.writeFile(received, snapshots[1]);
  const copy = await db.read(received);
  const exact = await db.receive(copy);
  assert.equal(exact.hits.length, 1);
  assert.equal(exact.hits[0].kind, 'exact');
  assert.equal(exact.hits[0].id, ids[1]);
  assert.equal(exact.hits[0].atLatest, ids[5]);
  assert.equal(db.list().bytes, stateBefore.bytes, '相同文件按哈希共用一份');
  assert.equal(await db.receive(copy), null, '轮询到相同来稿不应重复通知');
  assert.equal((await db.receive(copy, true)).id, exact.id, '手动复查不重复入库');
  db.seen(exact.id);

  const revised = await makeDoc(draft(2, 32.8));
  await fs.writeFile(received, revised);
  const revision = await db.receive(await db.read(received));
  const [best] = revision.hits;
  assert.equal(best.id, ids[2], '应回溯第 3 版，不能只看第 6 版');
  assert.equal(best.kind, 'similar');
  assert.equal(best.atLatest, ids[5]);
  assert.match(best.summary, /32 → 32\.8/);
  assert.notEqual(best.vsLatest, best.summary);
  assert.notEqual(revision.id, exact.id);
  assert.equal(db.versions(doc).length, 6, '来稿独立存放');

  await fs.writeFile(received, await makeDoc(draft(3), '重新打包'));
  const repack = await db.receive(await db.read(received));
  assert.equal(repack.hits[0].id, ids[3]);
  assert.equal(repack.hits[0].kind, 'text');
  await fs.writeFile(received, await makeDoc(['儿童合唱团周末彩排通知', '请全体成员自备水杯和曲谱，演出服装由老师统一准备。']));
  const other = await db.receive(await db.read(received));
  assert.deepEqual(other.hits, []);

  db.close();
  state.db = null;
  const restored = state.db = new TraceStore(state.history);
  const list = restored.list();
  assert.equal(list.docs.length, 1);
  assert.equal(list.docs[0].count, 6);
  assert.equal(list.roots.find(r => r.role === 'work').primed, 1);
  assert.equal(list.mail.length, 4);
  assert.equal(list.mail.find(m => m.id === exact.id).seen, 1);
  assert.equal(list.mail.find(m => m.id === revision.id).hits[0].id, ids[2]);
  assert.equal(restored.versions(doc).find(v => v.id === ids[2]).note, '现场意见');
  assert.deepEqual((await restored.resolve({ type: 'mail', id: revision.id })).bytes, revised);
  const ref = { type: 'version', id: ids[1] };
  const dest = path.join(live, '找回的第2版.docx');
  await assert.rejects(restored.restore(ref, target), /存在|覆盖/);
  assert.deepEqual(await fs.readFile(target), snapshots[5]);
  await restored.restore(ref, dest);
  assert.deepEqual(await fs.readFile(dest), snapshots[1]);
  await assert.rejects(restored.restore({ type: 'version', id: ids[4] }, dest), /存在|覆盖/);
  assert.deepEqual(await fs.readFile(dest), snapshots[1]);
});

test('手动编组按修改时间排列、保留原件，补录后复查来稿', async t => {
  const { db, live, inbox } = await fixture(t);
  const files = [], originals = [];
  for (const [index, name] of ['初稿', '修订版', '汇报版'].entries()) {
    const file = path.join(live, name + '.docx');
    const bytes = await makeDoc(draft(index));
    await fs.writeFile(file, bytes);
    const when = new Date(Date.UTC(2025, 3, index + 1));
    await fs.utimes(file, when, when);
    files.push(file);
    originals.push(bytes);
  }
  const attachment = path.join(inbox, '来稿.docx');
  await fs.copyFile(files[0], attachment);
  const mail = await db.receive(await db.read(attachment));
  assert.deepEqual(mail.hits, []);
  const group = await db.group([files[2], files[0], files[1]], '  方案讨论  ');
  assert.equal(group.seq, 3);
  assert.equal(db.list().docs[0].name, '方案讨论');
  assert.equal(db.list().docs[0].path, '');
  assert.deepEqual(db.versions(group.doc).map(v => v.name), ['汇报版.docx', '修订版.docx', '初稿.docx']);
  await db.recheck(mail.id);
  const hit = db.list().mail[0].hits[0];
  assert.equal(hit.kind, 'exact');
  assert.equal(hit.seq, 1);
  for (let i = 0; i < files.length; i++) assert.deepEqual(await fs.readFile(files[i]), originals[i]);
  await assert.rejects(db.group([files[0]], '单份'));
  const broken = path.join(live, '损坏.docx');
  await fs.writeFile(broken, 'no ZIP');
  await assert.rejects(db.group([files[0], broken], '失败时不能残留部分分组'));
  assert.equal(db.list().docs.length, 1);
});

test('监控目录互斥、基线、损坏历史不可导出且可从同内容稿件重建', async t => {
  const { db, live, history } = await fixture(t);
  db.addRoot(live, 'work');
  assert.throws(() => db.addRoot(live, 'inbox'));
  assert.throws(() => db.addRoot(path.join(live, 'child'), 'inbox'));
  assert.throws(() => db.addRoot(path.dirname(history), 'work'));
  assert.throws(() => db.addRoot(history, 'inbox'));
  assert.equal(validName('~$临时.docx'), false);
  assert.equal(validName('工作表.xlsx'), true);
  assert.equal(validName('工作表.xlsx',['docx']), false);
  const source = path.join(live, '图文说明.DOCX');
  const original = await makeDoc(draft(0));
  await fs.writeFile(source, original);
  await db.baseline(source);
  assert.ok(await db.unchanged(source));
  const f = await db.read(source);
  const { id } = db.record(f);
  const ref = { type: 'version', id };
  const dest = path.join(live, '恢复.docx');
  await fs.writeFile(db.objectPath(f.sha), '模拟副本不完整');
  await assert.rejects(db.restore(ref, dest), /校验/);
  await assert.rejects(fs.stat(dest), { code: 'ENOENT' });
  await db.read(source);
  assert.deepEqual((await db.resolve(ref)).bytes, original);
  await assert.rejects(db.restore(ref, path.join(history, '库内.docx')));
});

test('旧收件基线就地升级，保留大小和修改时间的替换也能识别', async t => {
  const { db, inbox } = await fixture(t);
  const p = path.join(inbox,'报价.xlsx'), replacement = path.join(inbox,'新稿.xlsx');
  for (const [file, content] of [[p,'旧'],[replacement,'新']]) {
    await fs.writeFile(file, content);
    await fs.utimes(file,1600000000,1600000000);
  }
  await db.baseline(p);
  const st = await fs.stat(p);
  db.run('UPDATE marks SET stamp=?', st.mtimeMs+':'+st.size);
  assert.equal(await db.unchanged(p),true);
  await fs.rename(replacement,p);
  assert.equal(await db.unchanged(p),false);
  await db.receive(await db.read(p));
  assert.equal(await db.unchanged(p),true);
  assert.equal(db.list().mail.length,1);
});

test('同大小副本损坏须重读原件，修复后无重复版本，历史读取与校验使用同一份数据', async t => {
  const { db, live } = await fixture(t);
  const p = path.join(live,'图纸.dwg');
  await fs.writeFile(p,'good');
  const file = await db.read(p), ref = db.record(file);
  const object = db.objectPath(file.sha);
  assert.equal(db.list().docs[0].latestSha,file.sha);
  assert.equal(await db.unchangedWork(p),true);
  await fs.writeFile(object,'oops');
  const changed = new Date(Date.now()+1000);
  await fs.utimes(object,changed,changed);
  assert.equal(await db.unchangedWork(p),false);
  assert.equal(db.record(await db.read(p)).changed,false);
  assert.equal((await db.resolve(ref)).bytes.toString(),'good');
  const readFile = fs.readFile;
  t.mock.method(fs,'readFile',async name=>name===object?Buffer.from('oops'):readFile(name));
  await assert.rejects(db.resolve(ref),/校验/);
});

test('另存时拒绝历史库的第三方目录联接，写入中断无正式文件且无残留', async t => {
  const { db, live, history, inbox } = await fixture(t);
  const p = path.join(live,'清单.xlsx'), dest = path.join(inbox,'另存.xlsx');
  await fs.writeFile(p,'original');
  const ref = db.record(await db.read(p));
  const alias = path.join(live,'跳转');
  await fixtureLink(history,alias,process.platform==='win32'?'junction':'dir');
  try {await assert.rejects(db.restore(ref,path.join(alias,'错误.xlsx')),/历史库/);}
  finally {await fs.unlink(alias);}
  const open = fs.open;
  t.mock.method(fs,'open',async (...args)=>{
    const handle = await open(...args);
    if(args[1]==='wx')handle.sync=async()=>{throw Error('模拟磁盘已满');};
    return handle;
  });
  await assert.rejects(db.restore(ref,dest),/模拟磁盘已满/);
  assert.deepEqual(await fs.readdir(inbox),[]);
});

test('模拟 NAS 不支持硬链接，遇到并发同名文件拒绝覆盖，成功的副本独立可编辑', async t => {
  const { db, live, inbox } = await fixture(t);
  const p = path.join(live,'合同.pdf'), dest = path.join(inbox,'另存.pdf');
  await fs.writeFile(p,'original');
  const ref = db.record(await db.read(p));
  let collision = true;
  t.mock.method(fs,'link',async (temp,target)=>{
    assert.equal(await fs.readFile(temp,'utf8'),'original');
    if(collision)await fs.writeFile(target,'别人的稿件',{flag:'wx'});
    throw Object.assign(Error('不支持硬链接'),{code:'ENOTSUP'});
  });
  await assert.rejects(db.restore(ref,dest),/未覆盖/);
  assert.equal(await fs.readFile(dest,'utf8'),'别人的稿件');
  collision = false;
  const saved = path.join(inbox,'另存2.pdf');
  await db.restore(ref,saved);
  assert.equal(await fs.readFile(saved,'utf8'),'original');
  await fs.writeFile(saved,'改过');
  assert.equal((await db.resolve(ref)).bytes.toString(),'original');
  assert.equal((await fs.readdir(inbox)).length,2);
});
