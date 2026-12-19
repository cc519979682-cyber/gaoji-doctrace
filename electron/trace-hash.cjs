'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { setImmediate: yieldTurn } = require('node:timers/promises');
const { keyOf } = require('./trace-store.cjs');

function normalizeMD5(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/i.test(value.trim())) {
    throw new TypeError('请输入 32 位十六进制 MD5 值');
  }
  return value.trim().toLowerCase();
}

const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.birthtimeNs].join('/');

// 一次读取同时计算两种摘要。检查路径和打开的文件句柄，拒绝中途被替换的原件。
async function digest(p, stopped) {
  const before = await fs.promises.lstat(p, { bigint: true });
  if (!before.isFile()) throw new Error('请选择普通文件，不能选择目录或链接');
  const md5 = createHash('md5');
  const sha = createHash('sha256');
  const expected = stamp(before);
  const file = await fs.promises.open(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const check = info => {
    if (!info.isFile() || stamp(info) !== expected) throw new Error('计算期间文件发生变化，请稍后重试');
  };
  try {
    check(await file.stat({ bigint: true }));
    let size = 0;
    const stream = file.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 });
    for await (const chunk of stream) {
      if (stopped()) return null;
      md5.update(chunk);
      sha.update(chunk);
      size += chunk.length;
    }
    check(await file.stat({ bigint: true }));
    check(await fs.promises.lstat(p, { bigint: true }));
    if (BigInt(size) !== before.size) throw new Error('文件未完整读取，请稍后重试');
    return { md5: md5.digest('hex'), sha: sha.digest('hex'), size, mtime: Math.round(Number(before.mtimeNs) / 1e6) };
  } finally {
    await file.close();
  }
}

function hashFile(p) {
  return digest(p, () => false);
}

// 按索引中的 rowid 前进，失败行留空待下次启动重试。等待磁盘时不持有写事务。
async function backfill(db, { stopped = () => false, onProgress = () => {} } = {}) {
  const progress = { total: 0, done: 0, updated: 0, failed: 0 };
  if (stopped()) return progress;
  progress.total = db.get("SELECT COUNT(*) AS n FROM objects WHERE md5 IS NULL OR md5=''").n;
  if (!stopped()) onProgress({ ...progress });
  for (const empty of [null, '']) {
    let cursor = 0;
    while (!stopped()) {
      const rows = db.all('SELECT rowid AS rid,sha,size FROM objects WHERE md5 IS ? AND rowid>? ORDER BY rowid LIMIT 16', empty, cursor);
      if (!rows.length) break;
      const verified = [];
      for (const row of rows) {
        if (stopped()) return progress;
        cursor = row.rid;
        try {
          if (!/^[0-9a-f]{64}$/.test(row.sha)) throw new Error('无效的对象摘要');
          const result = await digest(db.objectPath(row.sha), stopped);
          if (stopped() || !result) return progress;
          if (result.sha !== row.sha || result.size !== row.size) throw new Error('历史副本校验不一致');
          verified.push(result);
        } catch {
          if (stopped()) return progress;
          progress.failed++;
        }
      }
      if (stopped()) return progress;
      if (verified.length) db.tx(() => {
        for (const { sha, md5 } of verified) {
          progress.updated += db.run('UPDATE objects SET md5=? WHERE sha=? AND md5 IS ?', md5, sha, empty).changes;
        }
      });
      progress.done += rows.length;
      if (!stopped()) onProgress({ ...progress });
      await yieldTurn();
    }
  }
  return progress;
}

function rank(row) {
  if (row.type === 'mail') return 3;
  if (row.deletedAt !== null) return 2;
  return row.path && row.seq === row.latestSeq ? 0 : 1;
}

function lookup(db, { md5, sha, inputPath, exclude } = {}) {
  md5 = normalizeMD5(md5);
  if (sha != null) {
    if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/i.test(sha.trim())) {
      throw new TypeError('SHA-256 摘要无效');
    }
    sha = sha.trim().toLowerCase();
  }
  const input = inputPath ? keyOf(inputPath) : null;
  // 先以对象摘要定位，随后分别沿 version_hash、mail_hash 取回每一条记录。
  // 选择文件时使用更强的 SHA-256，即使旧对象尚未补算 MD5 也能定位。
  const filter = sha ? 'o.sha=?' : 'o.md5=?';
  const value = sha || md5;
  const rows = db.all(
    'SELECT \'version\' AS type,v.id,v.doc,v.seq,' +
    ' (SELECT MAX(seq) FROM versions WHERE doc=v.doc) AS latestSeq,' +
    ' v.name,d.path,v.mtime,d.modifiedAt,v.saved,o.size,m.detectedAt AS deletedAt,o.sha,o.md5' +
    ' FROM objects o JOIN versions v ON v.sha=o.sha JOIN docs d ON d.id=v.doc' +
    ' LEFT JOIN deletions m ON m.doc=v.doc AND m.resolvedAt IS NULL WHERE ' + filter +
    ' UNION ALL SELECT \'mail\',a.id,NULL,NULL,NULL,a.name,a.path,a.mtime,NULL,a.saved,o.size,NULL,o.sha,o.md5' +
    ' FROM objects o JOIN mail a ON a.sha=o.sha WHERE ' + filter, value, value);
  return rows.filter(r => !(r.type === exclude?.type && r.id === exclude.id))
    .map(({ modifiedAt, ...r }) => ({
      ...r,
      md5: r.md5 || md5,
      mtime: r.seq === r.latestSeq ? modifiedAt ?? r.mtime : r.mtime,
      samePath: Boolean(input && r.path && keyOf(r.path) === input),
    }))
    .sort((a, b) => Number(a.samePath) - Number(b.samePath) || rank(a) - rank(b)
      || b.mtime - a.mtime || b.saved - a.saved || b.id - a.id);
}

module.exports = { hashFile, backfill, lookup, normalizeMD5 };
