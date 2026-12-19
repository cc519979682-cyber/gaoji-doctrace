'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { DatabaseSync } = require('node:sqlite');
const { hashFile } = require('./trace-hash.cjs');

// 在独立进程中固定本次核对的清单。做摘要时不占用 SQLite 读事务，也不访问原文件。
async function auditVault(dir, update = () => {}) {
  const base = path.join(dir, 'objects');
  const db = new DatabaseSync(path.join(dir, 'index.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 3000');
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw Error('历史索引异常，请保留现有历史库并检查备份。');
    if ((await fs.lstat(base)).isSymbolicLink()) throw Error('副本目录为链接，未读取链接目标。');
    const items = db.prepare('SELECT sha,size,md5 FROM objects').all();
    const ref = db.prepare(
      'SELECT id, name, seq, doc FROM versions WHERE sha=? ORDER BY id DESC LIMIT 1');
    const mail = db.prepare('SELECT id, name FROM mail WHERE sha=? ORDER BY id DESC LIMIT 1');
    const result = { phase:'running', total:items.length, done:0, errors:0, bytes:0, issues:[] };
    let next = 0;
    update({ ...result, issues:[] });
    for (const row of items) {
      const { sha, size, md5 } = row;
      let problem = '';
      try {
        if (!/^[a-f0-9]{64}$/.test(sha)) throw Error();
        const folder = path.join(base, sha.slice(0,2));
        if ((await fs.lstat(folder)).isSymbolicLink()) throw Error();
        const file = path.join(folder, sha);
        let suffix = '.docx';
        try { await fs.lstat(file + suffix); }
        catch (e) { if (e.code !== 'ENOENT') throw e; suffix = '.bin'; }
        const actual = await hashFile(file + suffix);
        result.bytes += actual.size;
        if (actual.sha !== sha || actual.size !== size) problem = '文件内容与索引不一致';
        else if (md5 && actual.md5 !== md5) problem = 'MD5 索引不一致';
      } catch (e) {
        problem = e.code === 'ENOENT' ? '副本缺失' : '副本暂时无法核对';
      }
      if (problem) {
        result.errors++;
        if (result.issues.length < 20) {
          const v = ref.get(sha);
          const m = v ? null : mail.get(sha);
          result.issues.push({ ...(v || m), name:v?.name || m?.name || '未关联副本 ' + sha.slice(0,10), problem });
        }
      }
      result.done++;
      if (Date.now() >= next && result.done < result.total) {
        next = Date.now() + 250;
        update({ ...result, issues:result.issues.slice() });
      }
    }
    return { ...result, phase:'complete', finished:Date.now() };
  } finally { db.close(); }
}

if (process.parentPort) {
  process.parentPort.once('message', async ({ data }) => {
    const send = value => process.parentPort.postMessage(value);
    try { send(await auditVault(data.dir, send)); }
    catch (e) { send({phase:'failed', message:e.code ? '历史库暂时无法核对，请检查本机磁盘后重试。' : e.message}); }
  });
}

module.exports = { auditVault };
