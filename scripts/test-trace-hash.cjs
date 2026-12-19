'use strict';

// node --test scripts/test-trace-hash.cjs。只操作 work 下临时创建的样本和 SQLite 库。
const { test } = require('node:test');
const {fixtureLink}=require('./trace-test-support.cjs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const fsp = fs.promises;
const { TraceStore, keyOf } = require('../electron/trace-store.cjs');
const { hashFile, backfill, lookup, normalizeMD5 } = require('../electron/trace-hash.cjs');

const digest = (algorithm, data) => createHash(algorithm).update(data).digest('hex');
const md5Of = data => digest('md5', data);
const shaOf = data => digest('sha256', data);

async function fixture(t) {
  const work = require('node:os').tmpdir();
  const root = await fsp.mkdtemp(path.join(work, 'hash-case-'));
  const f = { root, db: new TraceStore(path.join(root, '临时库')) };
  t.after(async () => {
    f.db?.close();
    assert.equal(path.dirname(await fsp.realpath(root)), await fsp.realpath(work));
    assert.match(path.basename(root), /^hash-case-[a-z0-9]+$/i);
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  return f;
}

async function object(db, data, md5 = null, stored = data) {
  const sha = shaOf(data);
  db.run('INSERT INTO objects(sha,size,md5,feature) VALUES(?,?,?,?)',
    sha, Buffer.byteLength(data), md5, '{"binary":true}');
  if (stored !== null) {
    const p = db.objectPath(sha);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, stored);
  }
  return sha;
}

test('MD5 允许周围空白及大小写，不接受非十六进制或非 32 位输入', () => {
  const md5 = md5Of('abc');
  assert.equal(normalizeMD5(' \t' + md5.toUpperCase() + '\r\n'), md5);
  for (const value of [null, undefined, 123, [], '', md5.slice(1), md5 + '0', 'g'.repeat(32), 'a'.repeat(31) + ' ']) {
    assert.throws(() => normalizeMD5(value), /MD5/);
  }
});

test('空文件、非文档、多块流式读取，同时输出两个摘要与修改时间', async t => {
  const { root } = await fixture(t);
  const handles = t.mock.method(fsp, 'open');
  const file = path.join(root, '任意文件.unknown');
  for (const data of [Buffer.alloc(0), Buffer.alloc(3 * 1024 * 1024 + 17, 145)]) {
    await fsp.writeFile(file, data);
    const before = handles.mock.callCount();
    const result = await hashFile(file);
    assert.equal(handles.mock.callCount() - before, 1);
    assert.deepEqual(result, {
      sha: shaOf(data), md5: md5Of(data), size: data.length, mtime: Math.round((await fsp.stat(file)).mtimeMs),
    });
  }
});

test('拒绝目录、目录联接以及读取中发生改变的原文件', async t => {
  const { root } = await fixture(t);
  await assert.rejects(hashFile(root), /普通文件/);
  const link = path.join(root, '链接');
  await fixtureLink(path.join(root, '临时库'), link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(hashFile(link), /普通文件/);
  const file = path.join(root, '变动文件');
  await fsp.writeFile(file, '旧');
  const original = fsp.lstat;
  let calls = 0;
  t.mock.method(fsp, 'lstat', async (p, opts) => {
    if (p === file && ++calls === 2) await fsp.appendFile(file, '已发生变化');
    return original(p, opts);
  });
  await assert.rejects(hashFile(file), /变化/);
});

test('分批补算空值，单个损坏或丢失不阻断，不改动已经计算的对象', async t => {
  const { db } = await fixture(t);
  const progress = [];
  const valid = new Map();
  for (let i = 0; i < 35; i++) {
    const data = '版本-' + i;
    valid.set(await object(db, data, i === 0 ? '' : null), md5Of(data));
  }
  const present = await object(db, '已处理', md5Of('已处理'), null);
  const corrupt = await object(db, '原始', null, '异常');
  const lost = await object(db, '找不到', null, null);
  const summary = await backfill(db, { onProgress: p => progress.push(p) });
  assert.deepEqual(summary, { total: 37, done: 37, updated: 35, failed: 2 });
  assert.equal(progress[0].done, 0);
  assert.ok(progress.length >= 4);
  assert.deepEqual(progress.at(-1), summary);
  assert.equal((await fsp.readFile(db.objectPath(corrupt), 'utf8')), '异常');
  for (const [sha, md5] of valid) assert.equal(db.get('SELECT md5 FROM objects WHERE sha=?', sha).md5, md5);
  assert.equal(db.get('SELECT md5 FROM objects WHERE sha=?', present).md5, md5Of('已处理'));
  for (const sha of [corrupt, lost]) assert.equal(db.get('SELECT md5 FROM objects WHERE sha=?', sha).md5, null);
  assert.deepEqual(await backfill(db), { total: 2, done: 2, updated: 0, failed: 2 });
});

test('正在读取时退出，之后不碰已关闭的 SQLite 或再调用进度回调', async t => {
  const f = await fixture(t);
  const db = f.db;
  await object(db, Buffer.alloc(2 * 1024 * 1024));
  const original = fsp.open;
  let stopped = false;
  const calls = [];
  t.mock.method(fsp, 'open', async (...args) => {
    const handle = await original(...args);
    stopped = true;
    db.close();
    f.db = null;
    return handle;
  });
  const options = { stopped: () => stopped, onProgress: p => calls.push(p) };
  const result = await backfill(db, options);
  assert.ok(stopped);
  assert.equal(result.updated, 0);
  assert.equal(calls.length, 1);
  await backfill(db, options);
  assert.equal(calls.length, 1);
});

test('已停止时不读库，补算期间新收录的摘要优先保留', async t => {
  const abort = await backfill(null, { stopped: () => true });
  assert.equal(abort.done, 0);
  const { db } = await fixture(t);
  const sha = await object(db, '并发入库');
  const original = fsp.open;
  t.mock.method(fsp, 'open', async (...args) => {
    const file = await original(...args);
    db.run('UPDATE objects SET md5=? WHERE sha=?', md5Of('并发入库'), sha);
    return file;
  });
  const result = await backfill(db);
  assert.deepEqual(result, {total: 1, done: 1, updated: 0, failed: 0});
  assert.equal(db.get('SELECT md5 FROM objects WHERE sha=?', sha).md5, md5Of('并发入库'));
});

function addDocument(db, file, shas, first = 1) {
  const id = db.run('INSERT INTO docs(key,path,name,modifiedAt) VALUES(?,?,?,?)',
    file ? keyOf(file) : 'manual:test', file, file ? path.basename(file) : '历史归组', file ? 5000 : null).lastInsertRowid;
  const versions = shas.map((sha, i) =>
    db.run('INSERT INTO versions(doc,seq,sha,name,mtime,saved,summary) VALUES(?,?,?,?,?,?,?)',
      id, i + 1, sha, file ? path.basename(file) : '手工稿' + i + '.pdf', first + i, first + i + 50, '').lastInsertRowid);
  return { id, versions };
}

function mail(db, file, sha, at) {
  return db.run('INSERT INTO mail(path,name,sha,mtime,saved,hits) VALUES(?,?,?,?,?,?)',
    file, path.basename(file), sha, at, at + 1, '[]').lastInsertRowid;
}

test('按索引检索所有版本、手工组、当前删除和来稿，按类型及同路径排序，仅排除指定的那条记录', async t => {
  const { db, root } = await fixture(t);
  const md5 = md5Of('相同内容');
  const sha = await object(db, '相同内容', md5);
  const other = await object(db, '其他', md5Of('其他'));
  const sameFile = path.join(root, 'SAME.pdf');
  const same = addDocument(db, sameFile, [sha, other, sha]);
  const active = addDocument(db, path.join(root, '当前.pdf'), [sha], 20);
  db.run('INSERT INTO deletions(doc,path,root,detectedAt,resolvedAt) VALUES(?,?,?,?,?)', active.id, '当前.pdf', root, 2, 3);
  const old = addDocument(db, path.join(root, '旧稿.pdf'), [sha, other], 5);
  const manual = addDocument(db, '', [other, sha]);
  const deleted = addDocument(db, path.join(root, '移出.pdf'), [sha]);
  db.run('INSERT INTO deletions(doc,path,root,detectedAt) VALUES(?,?,?,?)', deleted.id, '移出.pdf', root, 789);
  const incoming = mail(db, path.join(root, '收到.pdf'), sha, 12);
  assert.equal(incoming, same.versions[0]);
  const capture = t.mock.method(db, 'all');
  const all = lookup(db, { md5: ' ' + md5.toUpperCase() + ' ', inputPath: sameFile.toLowerCase() });
  assert.deepEqual(all.map(r => r.doc), [active.id, old.id, manual.id, deleted.id, null, same.id, same.id]);
  assert.deepEqual(all.map(r => r.samePath), [false, false, false, false, false, true, true]);
  assert.equal(all[0].mtime, 5000);
  assert.equal(all[1].mtime, 5);
  assert.equal(all[1].latestSeq, 2);
  assert.equal(all[2].path, '');
  assert.equal(all[2].name, '手工稿1.pdf');
  assert.equal(all[3].deletedAt, 789);
  assert.ok(all.every(r => r.sha === sha && r.md5 === md5 && r.size === Buffer.byteLength('相同内容')));
  assert.deepEqual(all[4], {
    type: 'mail', id: incoming, doc: null, seq: null, latestSeq: null, name: '收到.pdf', path: path.join(root, '收到.pdf'),
    mtime: 12, saved: 13, size: Buffer.byteLength('相同内容'), deletedAt: null, sha, md5, samePath: false,
  });
  const [query, ...args] = capture.mock.calls[0].arguments;
  const plan = db.all('EXPLAIN QUERY PLAN ' + query, ...args).map(row => row.detail).join('\n');
  for (const index of ['object_md5', 'version_hash', 'mail_hash']) assert.ok(plan.includes(index), plan);
  const filtered = lookup(db, { md5, exclude: { type: 'version', id: same.versions[0] } });
  assert.equal(filtered.length, all.length - 1);
  assert.ok(filtered.some(r => r.type === 'mail' && r.id === incoming));
  assert.ok(filtered.some(r => r.doc === same.id && r.seq === 3));
  assert.equal(lookup(db, { md5, exclude: { type: 'mail', id: incoming } }).filter(r => r.doc === same.id).length, 2);
});

test('仅 MD5 返回所有碰撞项，文件 SHA 精确限定，补算前兼容空摘要，来稿数量不截断', async t => {
  const { db, root } = await fixture(t);
  const md5 = md5Of('目标');
  const sha = await object(db, '目标', md5);
  const collision = await object(db, '模拟碰撞', md5);
  const pending = await object(db, '尚未补算');
  db.tx(() => {
    for (let i = 0; i < 220; i++) mail(db, path.join(root, '样本' + i + '.docx'), sha, i);
    mail(db, path.join(root, '碰撞.docx'), collision, 60);
    mail(db, path.join(root, '待补算.docx'), pending, 80);
  });
  assert.equal(lookup(db, { md5 }).length, 221);
  const capture = t.mock.method(db, 'all');
  const hits = lookup(db, { md5, sha: sha.toUpperCase() });
  assert.equal(hits.length, 220);
  assert.ok(hits.every(hit => hit.sha === sha));
  const [query, ...args] = capture.mock.calls[0].arguments;
  const plan = db.all('EXPLAIN QUERY PLAN ' + query, ...args).map(row => row.detail).join('\n');
  for (const index of ['sqlite_autoindex_objects_1', 'version_hash', 'mail_hash']) assert.ok(plan.includes(index), plan);
  const partial = lookup(db, { md5: md5Of('尚未补算'), sha: pending });
  assert.equal(partial.length, 1);
  assert.equal(partial[0].md5, md5Of('尚未补算'));
  assert.equal(db.get('SELECT md5 FROM objects WHERE sha=?', pending).md5, null);
  assert.throws(() => lookup(db, { md5, sha: 'bad' }), /SHA-256/);
  assert.throws(() => lookup(db, { md5: 'bad' }), /MD5/);
});
