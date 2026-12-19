'use strict';

const test = require('node:test');
const {fixtureLink}=require('./trace-test-support.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { TraceStore } = require('../electron/trace-store.cjs');
const { createWpsOpener, wpsMode } = require('../electron/trace-wps-open.cjs');

// Exercise the real vault and copy logic. All versions are synthetic and the
// injected launcher records requests without looking for or starting Office.
async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'dt-wps-'));
  const profile = path.join(dir, 'profile');
  const live = path.join(dir, 'project');
  const store = new TraceStore(path.join(profile, 'vault'));
  t.after(async () => {
    store.close();
    assert.equal(path.dirname(dir), parent);
    assert.match(path.basename(dir), /^dt-wps-[a-z0-9]+$/i);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  await fs.mkdir(live);
  store.addRoot(live, 'work', ['word', 'excel', 'ppt', 'pdf']);
  async function save(name, bytes) {
    const file = path.join(live, name);
    await fs.writeFile(file, bytes);
    const row = store.record(await store.read(file, { allowOpaque: true }));
    return { docId: row.doc, versionId: row.id };
  }
  const calls = [];
  const opener = (overrides = {}) => createWpsOpener({
    store, profile,
    locate: async () => 'test-wps.exe',
    launch: async (exe, mode, file) => { calls.push({ exe, mode, file }); },
    ...overrides,
  });
  return { store, profile, live, save, calls, opener };
}

test('WPS 只接受文档、表格和演示文稿对应的扩展名', () => {
  for (const ext of ['doc', 'DOCX', 'docm']) assert.equal(wpsMode('周报.' + ext), '/wps');
  for (const ext of ['xls', 'xlsx', 'XLSM', 'xlsb']) assert.equal(wpsMode('报价.' + ext), '/et');
  for (const ext of ['ppt', 'PPTX', 'pptm']) assert.equal(wpsMode('汇报.' + ext), '/wpp');
  for (const name of ['.docx', '周报.docx.exe', '图纸.dwg', '清单.pdf', '无后缀']) {
    assert.equal(wpsMode(name), null);
  }
});

test('双击指定版本打开独立只读文件，保留原件、历史对象和版本数量', async t => {
  const { store, live, profile, save, calls, opener } = await fixture(t);
  const name = '示例周报 (项目甲).docx';
  const v1 = await save(name, 'old data');
  const v2 = await save(name, 'new data');
  const sheet = await save('对账.XLSM', 'sheet data');
  const slides = await save('汇报.pptx', 'slide data');
  const before = store.list();
  const original = path.join(live, name);
  const object = store.snapshot({ type: 'version', id: v1.versionId }).path;
  const wps = opener();
  for (const ref of [v1, v2, sheet, slides]) await wps.open(ref);
  assert.deepEqual(calls.map(c => c.mode), ['/wps', '/wps', '/et', '/wpp']);
  for (const { exe, file } of calls) {
    assert.equal(exe, 'test-wps.exe');
    assert.equal(path.dirname(path.dirname(file)), path.join(profile, '.wps-preview'));
    const st = await fs.lstat(file);
    assert.ok(st.isFile());
    assert.equal(st.mode & 0o222, 0);
    assert.equal(st.nlink, 1);
  }
  const [first, second] = calls;
  assert.match(path.basename(first.file), /^V1.*只读.*\.docx$/);
  assert.match(path.basename(second.file), /^V2.*只读.*\.docx$/);
  assert.equal(path.extname(calls[2].file), '.XLSM');
  assert.equal(await fs.readFile(first.file, 'utf8'), 'old data');
  assert.equal(await fs.readFile(second.file, 'utf8'), 'new data');
  assert.notEqual(first.file, original);
  assert.notEqual(first.file, object);
  await fs.chmod(first.file, 0o600);
  await fs.writeFile(first.file, 'modified');
  assert.equal(await fs.readFile(original, 'utf8'), 'new data');
  assert.equal(await fs.readFile(object, 'utf8'), 'old data');
  await wps.open(v1);
  assert.notEqual(calls[4].file, first.file);
  assert.equal(await fs.readFile(calls[4].file, 'utf8'), 'old data');
  assert.equal(await fs.readFile(first.file, 'utf8'), 'modified');
  assert.deepEqual(store.list(), before);
});

test('无效编号、文档版本错配和非支持格式在查找 WPS 之前被拒绝', async t => {
  const { save, opener, calls } = await fixture(t);
  const word = await save('周报.doc', 'word');
  const pdf = await save('图纸.pdf', 'pdf');
  const wps = opener({ locate: async () => assert.fail('不应查找 WPS') });
  for (const invalid of [0, -1, 1.5, '1', undefined]) {
    await assert.rejects(wps.open({ ...word, versionId: invalid }), /无效/);
    await assert.rejects(wps.open({ ...word, docId: invalid }), /无效/);
  }
  await assert.rejects(wps.open({ ...word, docId: pdf.docId }), /不匹配/);
  await assert.rejects(wps.open(pdf), /不支持/);
  assert.equal(calls.length, 0);
});

test('历史对象损坏时绝不启动 WPS，也不回退到原件', async t => {
  const { store, live, save, opener, calls } = await fixture(t);
  const ref = await save('清单.xlsx', '012345');
  const object = store.snapshot({ type: 'version', id: ref.versionId }).path;
  await fs.writeFile(object, '112345');
  await assert.rejects(opener().open(ref), /校验失败/);
  assert.equal(calls.length, 0);
  assert.equal(await fs.readFile(path.join(live, '清单.xlsx'), 'utf8'), '012345');
});

test('重复请求合并为一次启动，启动失败后允许重试并复用完好副本', async t => {
  const { save, opener } = await fixture(t);
  const ref = await save('对账.xlsb', 'worksheet');
  const files = [];
  const wps = opener({ launch: async (_exe, _mode, file) => {
    files.push(file);
    if (files.length === 1) throw Error('启动器异常');
  } });
  const attempts = await Promise.allSettled([wps.open(ref), wps.open(ref)]);
  for (const result of attempts) {
    assert.equal(result.status, 'rejected');
    assert.match(result.reason.message, /启动失败/);
  }
  assert.equal(files.length, 1);
  await Promise.all([wps.open(ref), wps.open(ref)]);
  assert.deepEqual(files, [files[0], files[0]]);
});

test('只读副本目录拒绝监控位置和指向历史库的联接', async t => {
  const { store, profile, save, opener, calls } = await fixture(t);
  const ref = await save('资金表.xlsx', 'sheet');
  const base = path.join(profile, '.wps-preview');
  store.addRoot(base, 'inbox', ['excel']);
  await assert.rejects(opener().open(ref), /重叠/);
  store.removeRoot(base);
  await fixtureLink(store.dir, base, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(opener().open(ref), /目录/);
  assert.equal(calls.length, 0);
  await fs.unlink(base);
});

test('跨会话清理只移除过期且未改变的副本，保留未知文件和同名改写件', async t => {
  const { save, opener, calls, profile } = await fixture(t);
  const wps = opener();
  for (const name of ['过期.doc', '保留.xlsx', '改写.pptx']) await wps.open(await save(name, 'initial'));
  const [expired, extra, changed] = calls.map(c => c.file);
  const unknown = path.join(path.dirname(extra), '另存的正式表.xlsx');
  const unrelated = path.join(profile, '.wps-preview', '工作说明.txt');
  await fs.writeFile(unknown, 'notes');
  await fs.writeFile(unrelated, 'instructions');
  await fs.chmod(changed, 0o600);
  await fs.writeFile(changed, 'changed');
  await fs.chmod(changed, 0o444);
  const later = Date.now() + 48 * 60 * 60 * 1000;
  await wps.clean(later);
  assert.equal(await fs.readFile(expired, 'utf8'), 'initial');
  const next = opener();
  await next.clean();
  assert.equal(await fs.readFile(expired, 'utf8'), 'initial');
  await next.clean(later);
  await assert.rejects(fs.stat(path.dirname(expired)), { code: 'ENOENT' });
  assert.equal(await fs.readFile(extra, 'utf8'), 'initial');
  assert.equal(await fs.readFile(unknown, 'utf8'), 'notes');
  assert.equal(await fs.readFile(unrelated, 'utf8'), 'instructions');
  assert.equal(await fs.readFile(changed, 'utf8'), 'changed');
  assert.equal((await fs.stat(changed)).mode & 0o222, 0);
});
