'use strict';
// node --test scripts/test-trace-multiformat.cjs
// 仅在 work 内生成临时稿件和独立 SQLite 库。测试二进制留版与恢复，不依赖 Office、CAD 或 NAS。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: delay } = require('node:timers/promises');
const JSZip = require('jszip');
const { TraceStore, keyOf } = require('../electron/trace-store.cjs');
const { startService } = require('../electron/trace-service.cjs');
const { validName } = require('../electron/trace-formats.cjs');

const all = ['word', 'excel', 'pdf', 'ppt', 'cad'];
const MiB = 1024 * 1024;
const common = '青山村排水工程实施方案，新增两座检查井，工程数量以最终签认资料为准。';
async function fixture(t) {
  const work = require('node:os').tmpdir();
  const root = await fsp.mkdtemp(path.join(work, 'trace-multi-'));
  const f = { root, history: path.join(root, '历史库'), live: path.join(root, '工作稿'), inbox: path.join(root, '来稿') };
  t.after(async () => {
    await f.handle?.close();
    assert.equal(path.dirname(await fsp.realpath(root)), await fsp.realpath(work));
    assert.match(path.basename(root), /^trace-multi-[a-z0-9]+$/i);
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  });
  for (const dir of [f.history, f.live, f.inbox]) await fsp.mkdir(dir);
  return f;
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const data of fs.createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

async function word(text) {
  const z = new JSZip();
  z.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
    text + '</w:t></w:r></w:p></w:body></w:document>');
  return z.generateAsync({ type: 'nodebuffer' });
}

// 不压缩的有效工作簿包，在工作表 XML 中流式添加空白，避免为构造样本分配多个超大 Buffer。
async function workbook(file, text, sizeMiB = 0) {
  const z = new JSZip();
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const link = (type, target) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + rel + '/' + type + '" Target="' + target + '"/></Relationships>';
  z.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="' + types + 'sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + types + 'worksheet+xml"/></Types>');
  z.file('_rels/.rels', link('officeDocument', 'xl/workbook.xml'));
  z.file('xl/workbook.xml', '<workbook xmlns="' + ns + '" xmlns:r="' + rel + '"><sheets><sheet name="工程量" sheetId="1" r:id="rId1"/></sheets></workbook>');
  z.file('xl/_rels/workbook.xml.rels', link('worksheet', 'worksheets/sheet1.xml'));
  async function* sheet() {
    yield Buffer.from('<worksheet xmlns="' + ns + '">');
    if (sizeMiB) {
      const chunk = Buffer.alloc(MiB, 32);
      for (let i = 0; i < sizeMiB; i++) yield chunk;
    }
    yield Buffer.from('<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>' + text + '</t></is></c></row></sheetData></worksheet>');
  }
  z.file('xl/worksheets/sheet1.xml', Readable.from(sheet()), { binary: true });
  await pipeline(z.generateNodeStream({ streamFiles: true, compression: 'STORE' }), fs.createWriteStream(file));
}

test('大于 64 MiB 的 Excel、同路径第二版、改名后精确找回第一版，重启仍可完整恢复', async t => {
  const f = await fixture(t);
  const a = path.join(f.live, '工程量台账.xlsx'), copy = path.join(f.inbox, '他人发回.xlsx');
  const db = f.handle = new TraceStore(f.history);
  await workbook(a, common, 65);
  const size = (await fsp.stat(a)).size;
  assert.ok(size > 64 * MiB);
  const expected = await digest(a);
  const file = await db.read(a);
  const first = db.record(file);
  assert.equal(first.seq, 1);
  assert.equal(db.record(file).changed, false);
  assert.equal(db.list().bytes, size);
  await fsp.copyFile(a, copy);
  await workbook(a, common + '第二版');
  const second = db.record(await db.read(a));
  assert.equal(second.doc, first.doc);
  assert.equal(second.seq, 2);
  const saved = db.list().bytes;
  const receipt = await db.receive(await db.read(copy));
  assert.equal(db.list().bytes, saved, '同内容来稿不增加对象占用');
  assert.equal(receipt.hits.length, 1);
  assert.equal(receipt.hits[0].kind, 'exact');
  assert.equal(receipt.hits[0].id, first.id);
  assert.equal(receipt.hits[0].atLatest, second.id);
  assert.equal(db.versions(first.doc).length, 2);
  db.close();
  f.handle = null;
  const reopened = f.handle = new TraceStore(f.history);
  const out = path.join(f.root, '第一版恢复.xlsx');
  await reopened.restore({ type: 'version', id: first.id }, out);
  assert.equal((await fsp.stat(out)).size, size);
  assert.equal(await digest(out), expected);
  assert.notEqual(await digest(a), expected);
});

test('PDF、CAD、幻灯片、老式 Office 按原扩展名恢复，拒绝覆盖及格式伪装', async t => {
  const f = await fixture(t);
  const db = f.handle = new TraceStore(f.history);
  const ppt = new JSZip();
  ppt.file('ppt/slides/slide1.xml', '<slide>' + common + '</slide>');
  // 文件只作不透明字节样本，不验证各厂商编辑器的渲染。
  const samples = [
    ['图件.PDF', Buffer.from('%PDF-1.4\n% ' + common + '\n%%EOF')],
    ['测量.dwg', Buffer.from('AC1032\0\0\x01' + common)],
    ['放样.dxf', Buffer.from('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n')],
    ['汇报.pptx', await ppt.generateAsync({ type: 'nodebuffer' })],
    ['旧汇报.ppt', Buffer.from('旧稿幻灯片\0\x01')],
    ['旧合同.doc', Buffer.from('旧稿正文\0\x02')],
    ['旧台账.xls', Buffer.from('旧稿台账\0\x03')],
    ['计量.xlsm', Buffer.from('启用宏的台账\0\x04')],
  ];
  for (const [name, bytes] of samples) {
    const source = path.join(f.live, name);
    const ext = path.extname(name);
    await fsp.writeFile(source, bytes);
    const file = await db.read(source);
    const r = db.record(file);
    const ref = { type: 'version', id: r.id };
    assert.equal(path.extname((await db.resolve(ref)).name).toLowerCase(), ext.toLowerCase());
    const replay = path.join(f.root, '恢复-' + name);
    await db.restore(ref, replay);
    assert.deepEqual(await fsp.readFile(replay), bytes, name);
    await fsp.writeFile(replay, '已存在');
    await assert.rejects(db.restore(ref, replay));
    assert.equal(await fsp.readFile(replay, 'utf8'), '已存在');
    for (const bad of [name + '.invalid', name + '.docx']) {
      const target = path.join(f.root, bad);
      await assert.rejects(db.restore(ref, target), '错误的目标格式 ' + bad);
      await assert.rejects(fsp.stat(target), { code: 'ENOENT' });
    }
    assert.deepEqual(await fsp.readFile(source), bytes);
  }
  for (const name of ['图纸.dwg.bak', '书面说明.txt', '~$台账.xlsx', '.隐藏.pdf']) {
    const file = path.join(f.live, name);
    await fsp.writeFile(file, '临时');
    await assert.rejects(db.read(file), name);
  }
});

test('同样文字出现在 Word、PDF 和 Excel 中不触发跨格式相似。Word 的文字匹配仍然有效', async t => {
  const f = await fixture(t);
  const db = f.handle = new TraceStore(f.history);
  const document = path.join(f.live, '方案.docx');
  await fsp.writeFile(document, await word(common));
  const version = db.record(await db.read(document));
  const book = path.join(f.live, '方案.xlsx');
  await workbook(book, common);
  const sheet = await db.read(book);
  assert.deepEqual(await db.findMatches(sheet), []);
  db.record(sheet);
  const pdf = path.join(f.inbox, '方案.pdf');
  await fsp.writeFile(pdf, '%PDF-1.4\n' + common + '\n%%EOF');
  const receipt = await db.receive(await db.read(pdf));
  assert.deepEqual(receipt.hits, []);
  await db.recheck(receipt.id);
  assert.deepEqual(db.list().mail[0].hits, []);
  const incoming = path.join(f.inbox, '修改稿.docx');
  await fsp.writeFile(incoming, await word(common.replace('两座', '三座')));
  const hits = await db.findMatches(await db.read(incoming));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, version.id);
  assert.equal(hits[0].kind, 'similar');

  // 相同字节可能被冠以不同后缀。复查不能因底层对象已缓存 DOCX 文字而扩大匹配范围。
  db.record(await db.read(incoming));
  const alias = path.join(f.inbox, '修改稿误改后缀.pdf');
  await fsp.copyFile(incoming, alias);
  const aliasReceipt = await db.receive(await db.read(alias));
  assert.deepEqual(aliasReceipt.hits.map(h => h.kind), ['exact']);
  await db.recheck(aliasReceipt.id);
  const after = db.list().mail.find(m => m.id === aliasReceipt.id);
  assert.deepEqual(after.hits.map(h => h.kind), ['exact']);
});

test('只升级旧 roots 数据结构，原订阅范围仍为 docx，用户新选的格式可跨重启保存', async t => {
  const f = await fixture(t);
  const legacy = new DatabaseSync(path.join(f.history, 'index.sqlite'));
  try {
    legacy.exec('CREATE TABLE roots(key TEXT PRIMARY KEY, path TEXT NOT NULL, role TEXT NOT NULL, primed INTEGER NOT NULL DEFAULT 0)');
    legacy.prepare("INSERT INTO roots VALUES(?,?,'work',1)").run(keyOf(f.live), f.live);
  } finally { legacy.close(); }
  const db = f.handle = new TraceStore(f.history);
  const old = db.roots()[0];
  assert.deepEqual(old.formats, ['docx']);
  assert.equal(old.primed, 1);
  assert.ok(validName('主稿.DOCX', old.formats));
  assert.ok(!validName('合同.doc', old.formats));
  assert.ok(!validName('台账.xls', old.formats));
  assert.throws(() => db.addRoot(f.inbox, 'inbox', []));
  assert.throws(() => db.addRoot(f.inbox, 'inbox', ['unknown']));
  db.addRoot(f.inbox, 'inbox', all);
  db.close();
  f.handle = null;
  const reopened = f.handle = new TraceStore(f.history);
  assert.deepEqual(reopened.roots().find(r => r.role === 'work').formats, ['docx']);
  const incoming = reopened.roots().find(r => r.role === 'inbox').formats;
  assert.deepEqual([...incoming].sort(), [...all].sort());
  for (const name of ['文书.doc', '投标.docm', '明细.xlsb', '表格.xlsx', '资料.pdf', '标注.dwg', '地图.dgn', '成果.pptx']) {
    assert.ok(validName(name, incoming), name);
  }
});

async function ready(service,expected=2) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { roots, problems } = service.list();
    assert.deepEqual(problems, []);
    if (roots.length === expected && roots.every(r => r.state === 'ready')) return;
    await delay(20);
  }
  assert.fail('多格式订阅尚未就绪 ' + JSON.stringify(service.list().roots));
}
test('监控按位置独立过滤，收件箱跳过已有文件，重启后仍只收所选格式', async t => {
  const f = await fixture(t);
  const start = () => startService(f.history, () => {}, () => {}, { intervalMs: 120, settleMs: 30 });
  const write = (dir, name) => fsp.writeFile(path.join(dir, name), Buffer.from('临时测试稿件 ' + name));
  await workbook(path.join(f.live, '台账.xlsx'), common);
  for (const n of ['归档.pdf', '旧文.doc', '说明.pptx', '图纸.dwg', '~$临时.xlsx', '备份.pdf.tmp']) await write(f.live, n);
  await write(f.inbox, '已存在.dwg');
  const service = f.handle = start();
  service.add(f.live, 'work', ['excel', 'pdf']);
  service.add(f.inbox, 'inbox', ['cad']);
  await ready(service);
  assert.deepEqual(service.list().docs.map(d => d.name).sort(), ['台账.xlsx', '归档.pdf'].sort());
  assert.equal(service.list().mail.length, 0);
  await write(f.inbox, '来件.pdf');
  await write(f.inbox, '来件.dwg');
  await service.rescan();
  assert.deepEqual(service.list().mail.map(m => m.name), ['来件.dwg']);
  await service.close();
  f.handle = null;
  await write(f.live, '离线新增.PDF');
  await write(f.live, '排除.ppt');
  const restart = f.handle = start();
  await ready(restart);
  assert.deepEqual(restart.list().docs.map(d => d.name).sort(), ['台账.xlsx', '归档.pdf', '离线新增.PDF'].sort());
  assert.deepEqual(restart.list().mail.map(m => m.name), ['来件.dwg']);
});

test('项目新增旧稿自动提醒，排除自身，不打扰首次收录、同路径更新和无关文件',async t=>{
  const f=await fixture(t),notices=[];
  const original=path.join(f.live,'批准单.xlsx'),renamed=path.join(f.live,'新名字.xlsx');
  await fsp.writeFile(original,'旧版');
  await fsp.writeFile(path.join(f.live,'说明.docx'),await word(common+'暂估费用为 45 万元。'));
  await fsp.writeFile(path.join(f.live,'已归档.pdf'),'相同PDF');
  await fsp.writeFile(path.join(f.live,'已登记.pdf'),'相同PDF');
  const start=()=>startService(f.history,()=>{},n=>notices.push(n),{intervalMs:10000,settleMs:25});
  const service=f.handle=start();
  service.add(f.live,'work',all);
  await ready(service,1);
  assert.equal(notices.length,0);
  await fsp.writeFile(original,'是新版');
  await fsp.writeFile(path.join(f.live,'无关.dwg'),'新增图');
  await service.rescan();
  assert.equal(notices.length,0);
  await fsp.writeFile(renamed,'旧版');
  await service.rescan();
  assert.equal(notices.length,1);
  const [notice]=notices;
  assert.equal(notice.projectCopy,true);
  assert.equal(notice.hits[0].seq,1);
  assert.equal(service.db.latest(notice.hits[0].doc).seq,2);
  assert.equal(notice.hits[0].kind,'exact');
  await service.db.recheck(notice.id);
  assert.deepEqual(service.list().mail[0].hits.map(hit=>hit.doc),[notice.hits[0].doc]);
  await fsp.writeFile(path.join(f.live,'同事意见.docx'),await word(common+'暂估费用为 49 万元。'));
  await service.rescan();
  assert.equal(notices.length,2);
  assert.equal(notices[1].hits[0].kind,'similar');
  await service.close();
  const restart=f.handle=start();
  await ready(restart,1);
  await restart.rescan();
  assert.equal(notices.length,2);
  assert.equal(restart.list().mail.length,2);
});

test('重启时未变的 100 份工作稿各查询一次元数据并跳过内容，离线修改的文件仍留版',async t=>{
  const f=await fixture(t);
  const db=f.handle=new TraceStore(f.history);
  db.addRoot(f.live,'work',['excel']);
  const files=new Set();
  for(let i=0;i<=100;i++){
    const file=path.join(f.live,'核对单'+i+'.xlsx');
    await fsp.writeFile(file,'单价'+i);
    db.record(await db.read(file));
    files.add(file);
  }
  db.markReady(f.live);
  db.close();
  f.handle=null;
  const changed=path.join(f.live,'核对单100.xlsx');
  files.delete(changed);
  await fsp.writeFile(changed,'离线修改单价');
  const stats=t.mock.method(fsp,'lstat');
  const reads=t.mock.method(fs,'createReadStream');
  const service=f.handle=startService(f.history,()=>{},()=>{},{intervalMs:60000,settleMs:20});
  await ready(service,1);
  const n=mock=>mock.mock.calls.filter(c=>files.has(c.arguments[0])).length;
  assert.equal(n(stats),100);
  assert.equal(n(reads),0);
  assert.equal(service.list().docs.find(d=>d.path===changed).count,2);
});

test('人工同格式编组按文件修改时间排列，保留源扩展名和原件', async t => {
  const f = await fixture(t);
  const db = f.handle = new TraceStore(f.history);
  const drafts = [];
  for (const [i, name] of ['图纸一.dwg', '图纸二.dwg', '图纸三.dwg'].entries()) {
    const p = path.join(f.live, name);
    await fsp.writeFile(p, 'AC1032\0' + name);
    const stamp = new Date(Date.UTC(2026, 3, 1 + i));
    await fsp.utimes(p, stamp, stamp);
    drafts.push(p);
  }
  const group = await db.group([drafts[1], drafts[2], drafts[0]], '图纸');
  assert.equal(group.seq, 3);
  const versions = db.versions(group.doc);
  assert.deepEqual(versions.map(v => v.name), ['图纸三.dwg', '图纸二.dwg', '图纸一.dwg']);
  for (const v of versions) assert.equal(await fsp.readFile(path.join(f.live, v.name), 'utf8'), 'AC1032\0' + v.name);
});
