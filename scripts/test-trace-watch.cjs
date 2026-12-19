'use strict';

// node --test scripts/test-trace-watch.cjs
// 只在系统临时目录写入模拟样本。这里测文件事件和回调，内容解析由入库端测试。
const { test } = require('node:test');
const {fixtureLink}=require('./trace-test-support.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createWatcher } = require('../electron/trace-watch.cjs');
const { ALL_FORMATS, normalizeFormats, extensions, ignored, validName } = require('../electron/trace-formats.cjs');
const { mkdir, writeFile, appendFile, readFile, rename, readdir, mkdtemp, rm, realpath } = fs.promises;

async function until(predicate, message) {
  const limit = Date.now() + 4000;
  while (!predicate()) {
    assert.ok(Date.now() < limit, message);
    await delay(15);
  }
}

async function fixture(t, overrides = {}) {
  const work = require('node:os').tmpdir();
  const sandbox = await mkdtemp(path.join(work, 'watch-case-'));
  const root = path.join(sandbox, '稿件');
  await mkdir(root);
  const events = [];
  const statuses = [];
  const watcher = createWatcher({
    intervalMs: 120, settleMs: 40,
    onFile: async (file, source, initial) => {
      events.push({ file, source, initial, content: await readFile(file, 'utf8') });
    },
    onStatus: (source, status) => statuses.push({ source, ...status }),
    ...overrides,
  });
  t.after(async () => {
    await watcher.close();
    assert.equal(path.dirname(await realpath(sandbox)), await realpath(work));
    assert.match(path.basename(sandbox), /^watch-case-[a-z0-9]+$/i);
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { watcher, events, statuses, sandbox, root, file: path.join(root, '变更合集.docx') };
}

test('递归首次扫描等到回调完成，排除临时、隐藏、非 Word 及指向外部的链接', async t => {
  const { watcher, events, statuses, root, file, sandbox } = await fixture(t);
  const sub = path.join(root, '来稿');
  const other = path.join(sub, '补充材料.DOCX');
  await mkdir(sub);
  await writeFile(file, '首版');
  await writeFile(other, '补充');
  for (const name of ['~$首版.docx', '.隐藏.docx', '临时.docx.tmp', '备注.txt', '草稿.doc', '合同.pdf']) {
    await writeFile(path.join(root, name), '忽略');
  }
  for (const name of ['.缓存', '工作.tmp', '#recycle', '@eaDir']) {
    await mkdir(path.join(root, name));
    await writeFile(path.join(root, name, '忽略.docx'), '忽略');
  }
  const outside = path.join(sandbox, '无关目录');
  await mkdir(outside);
  await writeFile(path.join(outside, '忽略.docx'), '忽略');
  await fixtureLink(outside, path.join(root, '关联'), process.platform === 'win32' ? 'junction' : 'dir');
  const before = await readdir(root);
  await Promise.all([watcher.add(root), watcher.add(root)]);
  assert.deepEqual(events.map(e => e.file).sort(), [file, other].sort());
  assert.ok(events.every(e => e.source === root && e.initial === true));
  assert.deepEqual(statuses.map(s => s.state), ['scanning', 'ready']);
  await watcher.rescan(root);
  await delay(150);
  assert.equal(events.length, 2);
  assert.deepEqual(await readdir(root), before);
});

test('连续覆盖、分段写入、同名原子替换、移入新目录及暂停', async t => {
  const { watcher, events, root, file, sandbox } = await fixture(t, { settleMs: 70 });
  await writeFile(file, 'A');
  await watcher.add(root);
  await writeFile(file, '半成品');
  await delay(30);
  await appendFile(file, '已完成');
  await until(() => events.length >= 2, '分段写入遗漏');
  for (const content of ['版本二', '版本三', '版本四']) {
    const tmp = path.join(root, 'WPS临时.tmp');
    await writeFile(tmp, content);
    await rename(tmp, file);
    await until(() => events.some(e => e.content === content), '原子替换遗漏 ' + content);
  }
  const incoming = path.join(sandbox, '来稿');
  await mkdir(incoming);
  await writeFile(path.join(incoming, '审阅.docx'), '新来稿');
  await rename(incoming, path.join(root, '新来稿'));
  await until(() => events.some(e => e.content === '新来稿'), '新目录遗漏');
  await delay(180);
  assert.deepEqual(events.map(e => e.content), ['A', '半成品已完成', '版本二', '版本三', '版本四', '新来稿']);
  assert.ok(events.slice(1).every(e => e.initial === false));
  await watcher.remove(root);
  await writeFile(file, '暂停后');
  await watcher.rescan(root);
  await delay(250);
  assert.equal(events.length, 6);
});

test('单文件只跟随指定路径，手动刷新可等待，关闭可取消未完成的扫描', async t => {
  const { watcher, events, file, root } = await fixture(t, { intervalMs: 30000 });
  await writeFile(file, '原件');
  await watcher.add(file);
  await writeFile(path.join(root, '其他.docx'), '无关');
  await writeFile(file, '修改稿');
  await Promise.all([watcher.rescan(file), watcher.rescan(file)]);
  assert.equal(events.length, 2);
  assert.equal(events[1].initial, false);
  assert.equal(events[1].source, file);
  const tmp = path.join(root, '替换.tmp');
  await writeFile(tmp, '替换稿');
  await rename(tmp, file);
  await until(() => events.length === 3, '单文件父目录未捕获替换事件');
  await writeFile(file, '不应入库');
  const pending = watcher.rescan(file);
  await delay(10);
  await watcher.close();
  await pending;
  assert.deepEqual(events.map(e => e.content), ['原件', '修改稿', '替换稿']);
});

test('模拟 SMB 通知不可用，纯轮询捕获修改，离线后重连且不重复导入', async t => {
  t.mock.method(fs, 'watch', () => { throw new Error('模拟网络盘没有目录通知'); });
  const { watcher, events, statuses, root, file, sandbox } = await fixture(t);
  await writeFile(file, '旧稿');
  await watcher.add(root);
  assert.match(statuses.at(-1).message, /定时/);
  assert.equal(statuses.at(-1).degraded, true);
  await writeFile(file, '全新版本');
  await until(() => events.length >= 2, '轮询未读到修改');
  const moved = path.join(sandbox, '临时离线');
  await rename(root, moved);
  await until(() => statuses.at(-1).state === 'offline', '未报告离线');
  await writeFile(path.join(moved, '来稿.docx'), '离线期间新增');
  await rename(moved, root);
  await until(() => statuses.at(-1).state === 'ready', '未恢复监视');
  await delay(170);
  assert.deepEqual(events.map(e => e.content), ['旧稿', '全新版本', '离线期间新增']);
  assert.equal(events.at(-1).initial, false);
});

test('上游回调遇锁或主动拒收时保留重试机会，成功后不再重复', async t => {
  const attempts = [];
  const { watcher, root, file } = await fixture(t, {
    onFile: async (_, __, initial) => {
      attempts.push(initial);
      if (attempts.length === 1) throw new Error('busy');
      if (attempts.length === 2) return false;
    },
  });
  await writeFile(file, '正在写入');
  await watcher.add(root);
  await until(() => attempts.length === 3, '失败后未重试');
  await watcher.rescan(root);
  assert.deepEqual(attempts, [true, false, false]);
});

test('启动时收件箱尚未挂载，首次连通按原有文件处理，之后再添加才算新来稿', async t => {
  const { watcher, events, statuses, root, sandbox } = await fixture(t);
  const inbox = path.join(sandbox, '尚未挂载');
  await writeFile(path.join(root, '原有.docx'), '旧');
  await watcher.add(inbox);
  assert.equal(statuses.at(-1).state, 'offline');
  await rename(root, inbox);
  await until(() => statuses.at(-1).state === 'ready', '收件箱连接失败');
  await writeFile(path.join(inbox, '新增.docx'), '新');
  await watcher.rescan(inbox);
  assert.deepEqual(events.map(e => [e.content, e.initial]), [['旧', true], ['新', false]]);
});

test('五类扩展名、旧版默认值以及未授权的类型', () => {
  assert.deepEqual(ALL_FORMATS, ['word', 'excel', 'pdf', 'ppt', 'cad']);
  assert.deepEqual(normalizeFormats(), ['docx']);
  assert.deepEqual(extensions(), ['docx']);
  assert.deepEqual(normalizeFormats(['excel', 'cad', 'excel']), ['excel', 'cad']);
  const expected = 'doc docx docm dot dotx dotm xls xlsx xlsm xlsb xlt xltx xltm pdf ppt pptx pptm pps ppsx ppsm pot potx potm dwg dxf dwt dwf dwfx dgn'.split(' ');
  assert.deepEqual(extensions(ALL_FORMATS).sort(), expected.sort());
  for (const ext of expected) assert.ok(validName('Z:\\example\\demo.' + ext.toUpperCase()));
  for (const name of ['~$工作稿.xlsx', '临时.dwg.tmp', '草图.bak', '图纸.dwl', '备注.rtf', '.草稿.pptx', '图片.jpg']) {
    assert.equal(validName(name), false);
  }
  assert.equal(validName('旧稿.doc', ['docx']), false);
  assert.equal(validName('修订.PDF', ['word', 'excel']), false);
  for (const name of ['回收站', '@eaDir', '.codex_scratch', 'node_modules', '#recycle', 'temp', 'TMP', '$RECYCLE.BIN', '临时文件夹', '临时目录']) {
    assert.ok(ignored(name));
  }
  for (const bad of [[], ['word', 'unknown'], 'cad', ['docx', 'pdf'], null]) assert.throws(() => normalizeFormats(bad));
});

test('旧订阅只接收 DOCX，新订阅按类别处理大写后缀并排除回收站', async t => {
  const { watcher, root, events } = await fixture(t);
  const files = ['图.DWG', '简报.PPTM', '文稿.docx', '合同.PDF', '周报.xls', '底稿.doc', '确认单.png'];
  for (const name of files) await writeFile(path.join(root, name), name);
  for (const name of ['回收站', 'node_modules', '.codex_scratch']) {
    await mkdir(path.join(root, name));
    await writeFile(path.join(root, name, '无关.xlsx'), '忽略');
  }
  await watcher.add(root);
  assert.deepEqual(events.map(e => e.content), ['文稿.docx']);
  await watcher.remove(root);
  events.length = 0;
  await watcher.add(root, ALL_FORMATS);
  assert.deepEqual(events.map(e => e.content).sort(), files.slice(0, 6).sort());
  await watcher.remove(root);
  events.length = 0;
  await watcher.add(root, ['excel', 'cad']);
  await writeFile(path.join(root, '新审图.dxf'), '新审图');
  await watcher.rescan(root);
  assert.deepEqual(events.map(e => e.content).sort(), ['周报.xls', '图.DWG', '新审图'].sort());
});

test('单个工作簿修改及移入 CAD 文件夹只扫描目标，不遍历其余项目目录', async t => {
  const { watcher, root, sandbox, events } = await fixture(t, { intervalMs: 60000 });
  const folder = path.join(root, '工程款');
  const book = path.join(folder, '台账.xlsx');
  await mkdir(folder);
  await writeFile(book, '旧表');
  await watcher.add(root, ['excel', 'cad']);
  const listing = t.mock.method(fs.promises, 'readdir');
  await writeFile(book, '新表数据');
  await until(() => events.length === 2, '监听未及时捕获保存');
  assert.equal(listing.mock.callCount(), 0);
  const incoming = path.join(sandbox, '图纸');
  await mkdir(incoming);
  await writeFile(path.join(incoming, '全景.DWF'), '新图纸');
  const target = path.join(root, '新图纸');
  await rename(incoming, target);
  await until(() => events.length === 3, '移入目录未被识别');
  assert.ok(listing.mock.calls.every(call => call.arguments[0] === target));
  assert.deepEqual(events.map(e => e.content), ['旧表', '新表数据', '新图纸']);
});

test('单文件监控支持 PDF，替换时不收取同目录其他文件', async t => {
  const { watcher, root, events } = await fixture(t, { intervalMs: 60000 });
  const file = path.join(root, '报价.PDF');
  await writeFile(file, '报价原稿');
  await watcher.add(file, ['pdf']);
  await writeFile(path.join(root, '报价副本.pdf'), '忽略');
  const tmp = path.join(root, '新文件.tmp');
  await writeFile(tmp, '报价更新');
  await rename(tmp, file);
  await until(() => events.length === 2, '同名替换未触发');
  assert.deepEqual(events.map(e => e.content), ['报价原稿', '报价更新']);
});

async function trackedFixture(t, options = {}) {
  const paths = [];
  const missing = [];
  const f = await fixture(t, {
    intervalMs: 60000, settleMs: 15, missingDelayMs: 110,
    tracked: () => paths,
    onMissing: (file, root, at) => missing.push({ file, root, at, confirmed: Date.now() }),
    ...options,
  });
  return { ...f, paths, missing };
}

test('实时移出整棵子目录，延时二次确认且只报一次，同一原件放回后重新入库', async t => {
  const { watcher, root, sandbox, paths, missing, events } = await trackedFixture(t);
  const dir = path.join(root, '变更资料');
  const moved = path.join(sandbox, '暂存');
  await mkdir(dir);
  paths.push(path.join(dir, '工程量.xlsx'), path.join(dir, '审定稿.pdf'));
  for (const file of paths) await writeFile(file, path.basename(file));
  await watcher.add(root, ALL_FORMATS);
  const before = Date.now();
  await rename(dir, moved);
  await until(() => missing.length === 2, '子目录移出后未确认缺失');
  assert.deepEqual(missing.map(m => m.file).sort(), [...paths].sort());
  assert.ok(missing.every(m => m.root === root && m.at >= before && m.confirmed - m.at >= 110));
  await watcher.rescan(root);
  await delay(150);
  assert.equal(missing.length, 2);
  await rename(moved, dir);
  await until(() => events.length === 4, '放回后同一版本未再次送入 onFile');
  assert.ok(events.slice(2).every(e => !e.initial));
  await rename(dir, moved);
  await until(() => missing.length === 4, '放回后再次移出未识别');
});

test('WPS 短暂移走原件再替换，或尚在等待确认时暂停监控，均不报删除', async t => {
  const { watcher, root, file, sandbox, paths, events, missing } = await trackedFixture(t, { missingDelayMs: 250 });
  paths.push(file);
  await writeFile(file, '原稿');
  await watcher.add(root);
  const old = path.join(sandbox, '旧稿.tmp');
  await rename(file, old);
  await watcher.rescan(root);
  await delay(45);
  const tmp = path.join(root, 'WPS.tmp');
  await writeFile(tmp, '新稿');
  await rename(tmp, file);
  await until(() => events.length === 2, '替换后未送入新版本');
  await delay(260);
  assert.deepEqual(events.map(e => e.content), ['原稿', '新稿']);
  assert.equal(missing.length, 0);
  await rename(file, tmp);
  await watcher.rescan(root);
  await watcher.remove(root);
  await delay(280);
  assert.equal(missing.length, 0);
});

test('启动补查只确认有效的已跟踪文件，遗漏事件时由轮询找回', async t => {
  t.mock.method(fs, 'watch', () => { throw new Error('无网络通知'); });
  const { watcher, root, file, sandbox, paths, missing } = await trackedFixture(t, { intervalMs: 75 });
  const current = path.join(root, '在用.docx');
  paths.push(file, current, path.join(sandbox, '库外.docx'), path.join(root, '回收站', '旧.docx'),
    path.join(root, '未订阅.pdf'), path.join(root, '~$编辑中.docx'));
  await writeFile(current, '有效稿');
  await watcher.add(root);
  await until(() => missing.length === 1, '重启时未识别先前已缺失的原稿');
  assert.equal(missing[0].file, file);
  await rename(current, path.join(sandbox, '临时'));
  await until(() => missing.length === 2, '轮询漏报');
  assert.equal(missing[1].file, current);
});

test('首轮缺失后根目录掉线，或子目录不可读时不确认删除', async t => {
  t.mock.method(fs, 'watch', () => { throw new Error('无网络通知'); });
  const { watcher, root, sandbox, paths, missing, statuses } = await trackedFixture(t);
  const dir = path.join(root, '受限');
  const file = path.join(dir, '旧稿.docx');
  const away = path.join(sandbox, '离线');
  await mkdir(dir);
  paths.push(file);
  await watcher.add(root);
  await rename(root, away);
  await watcher.rescan(root);
  await delay(180);
  assert.equal(statuses.at(-1).state, 'offline');
  assert.equal(missing.length, 0);
  await rename(away, root);
  const blocked = t.mock.method(fs.promises, 'readdir', async (p, opts) => {
    if (p === dir) throw Object.assign(new Error('拒绝访问'), { code: 'EACCES' });
    return readdir(p, opts);
  });
  await watcher.rescan(root);
  await delay(180);
  assert.equal(missing.length, 0);
  blocked.mock.restore();
  const before = Date.now();
  await watcher.rescan(root);
  await until(() => missing.length === 1, '权限恢复后仍然未发现确实缺失的文件');
  assert.ok(missing[0].at >= before);
});

test('单文件从启动即缺失，父目录在线可确认并等待放回，父目录掉线不再报', async t => {
  t.mock.method(fs, 'watch', () => { throw new Error('无网络通知'); });
  const { watcher, file, root, sandbox, events, missing, paths, statuses } = await trackedFixture(t, { intervalMs: 80 });
  paths.push(file);
  await watcher.add(file);
  await until(() => missing.length === 1, '缺失的单文件没有确认');
  assert.equal(missing[0].root, file);
  await writeFile(file, '原件恢复');
  await until(() => events.length === 1, '单文件放回后未重新收录');
  assert.equal(events[0].initial, false);
  await rename(root, path.join(sandbox, '断开'));
  await watcher.rescan(file);
  await delay(270);
  assert.equal(statuses.at(-1).state, 'offline');
  assert.equal(missing.length, 1);
});

test('无缺失时每个已跟踪文件只检查一次元数据，不重复列目录', async t => {
  const { watcher, root, paths, missing } = await trackedFixture(t);
  for (let i = 0; i < 40; i++) {
    paths.push(path.join(root, i + '.docx'));
    await writeFile(paths.at(-1), '样本');
  }
  await watcher.add(root);
  const metadata = t.mock.method(fs.promises, 'lstat');
  const listing = t.mock.method(fs.promises, 'readdir');
  await watcher.rescan(root);
  assert.equal(metadata.mock.callCount(), paths.length + 1);
  assert.equal(listing.mock.callCount(), 1);
  assert.equal(missing.length, 0);
});

test('已持久化删除后原件短暂恢复又消失，即使无文件事件仍可再报', async t => {
  t.mock.method(fs, 'watch', () => { throw new Error('无网络通知'); });
  let active = true;
  let count = 0;
  const { watcher, root, file, sandbox } = await trackedFixture(t, {
    tracked: () => active ? [file] : [],
    onMissing: () => { count++; active = false; },
  });
  await watcher.add(root);
  await until(() => count === 1, '首次删除未发现');
  await writeFile(file, '短暂恢复');
  active = true;
  await rename(file, path.join(sandbox, '再次移走'));
  await watcher.rescan(root);
  await until(() => count === 2, '短暂恢复后再次删除未发现');
});

function mockNotifications(t) {
  const listeners = [];
  t.mock.method(fs, 'watch', (_, __, notify) => {
    const handle = new EventEmitter();
    handle.notify = notify;
    handle.close = () => handle.emit('close');
    listeners.push(handle);
    return handle;
  });
  return listeners;
}

test('SMB 同长度覆盖保留全部元数据时，明确的文件通知仍触发内容核对，重复通知合并', async t => {
  const handles = mockNotifications(t);
  const { watcher, root, file, events } = await fixture(t, { intervalMs: 60000, settleMs: 15 });
  await writeFile(file, 'A1');
  const original = fs.promises.lstat;
  const same = await original(file, { bigint: true });
  t.mock.method(fs.promises, 'lstat', (p, opts) => p === file ? Promise.resolve(same) : original(p, opts));
  await watcher.add(root);
  for (const text of ['B2', 'C3', 'D4']) {
    await writeFile(file, text);
    for (let i=0; i<6; i++) handles[0].notify('change', path.basename(file));
    await until(() => events.at(-1).content === text, '元数据未变时漏掉同长度写入');
  }
  await watcher.rescan(root);
  assert.deepEqual(events.map(e => e.content), ['A1', 'B2', 'C3', 'D4']);
});

test('目录通知意外中断时尽快补查中断期间的文件，重新监听且暂停后不再重连', async t => {
  const handles = mockNotifications(t);
  const { watcher, root, file, events, statuses } = await fixture(t, { intervalMs: 60000, settleMs: 15 });
  await watcher.add(root);
  handles[0].emit('error', new Error('模拟网络通知失效'));
  assert.match(statuses.at(-1).message, /通知已中断/);
  assert.equal(statuses.at(-1).degraded, true);
  await writeFile(file, '离线写入');
  await until(() => events.length === 1, '没有在中断之后尽快补查');
  assert.equal(handles.length, 2);
  assert.match(statuses.at(-1).message, /监控中/);
  assert.equal(statuses.at(-1).degraded, false);
  await writeFile(file, '再次写入');
  handles[1].notify('change', path.basename(file));
  await until(() => events.length === 2, '重新监听失败');
  handles[1].close();
  await watcher.remove(root);
  await delay(1050);
  assert.equal(handles.length, 2);
});

test('同时通知父目录、子目录和文件时，每个目录只遍历一次', async t => {
  const handles = mockNotifications(t);
  const { watcher, root, events } = await fixture(t, { intervalMs: 60000, settleMs: 20 });
  await watcher.add(root);
  const folder = path.join('图纸', '新增');
  const file = path.join(folder, '说明.docx');
  await mkdir(path.join(root, folder), { recursive: true });
  await writeFile(path.join(root, file), '说明');
  const lists = t.mock.method(fs.promises, 'readdir');
  for (const name of [file, folder, '图纸']) handles[0].notify('rename', name);
  await until(() => events.length === 1, '漏处理移入目录');
  assert.deepEqual(lists.mock.calls.map(c => c.arguments[0]), [path.join(root, '图纸'), path.join(root, folder)]);
});

test('仅轮询时连续两次检查都观察到写入，最终稳定稿不必等一分钟', async t => {
  t.mock.method(fs, 'watch', () => { throw new Error('仅轮询'); });
  const { watcher, root, file, events } = await fixture(t, { intervalMs: 60000, settleMs: 15 });
  await writeFile(file, '开始');
  const original = fs.promises.lstat;
  let n = 0;
  t.mock.method(fs.promises, 'lstat', async (p, opts) => {
    if (p === file) {
      n++;
      if (n === 2 || n === 4) await appendFile(file, n === 2 ? '写入' : '完成');
    }
    return original(p, opts);
  });
  await watcher.add(root);
  await until(() => events.length >= 1, '连续写入后补查过早停止');
  assert.deepEqual(events.map(e => e.content), ['开始写入完成']);
});

test('整个子目录缺失时，第二次核实复用父级检查并保留独立缺失验证', async t => {
  mockNotifications(t);
  const { watcher, root, paths, missing } = await trackedFixture(t, { missingDelayMs: 180 });
  const parent = path.join(root, '暂缺的子目录');
  for (let i = 0; i < 40; i++) paths.push(path.join(parent, i + '.docx'));
  // 让候选在同一时刻到期，专门验证单批次的网络调用数。
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  await watcher.add(root);
  clock.mock.restore();
  assert.equal(missing.length, 0);
  const meta = t.mock.method(fs.promises, 'lstat');
  await until(() => missing.length === paths.length, '批量确认缺失未完成');
  assert.deepEqual(missing.map(v => v.file).sort(), [...paths].sort());
  const lookups = meta.mock.calls.filter(c => c.arguments[0] === parent);
  assert.equal(lookups.length, 2);
});
