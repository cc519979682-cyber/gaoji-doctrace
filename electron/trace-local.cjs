'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { extensions } = require('./trace-formats.cjs');
const { stampOf } = require('./trace-store.cjs');
const { convertLegacy } = require('./trace-legacy.cjs');

const groups = ['excel', 'word', 'pdf'];
const compareExtensions = extensions(groups);
const legacy = new Set(['.xls', '.xlsb', '.xlt', '.doc', '.dot']);

function family(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return groups.find(kind => extensions([kind]).includes(ext));
}

function describeSource(db, ref) {
  if (ref?.type === 'file') {
    const p = ref.path;
    if (typeof p !== 'string' || !path.isAbsolute(p) || db.protects(p)) {
      throw Error('请选择历史库以外的文件。');
    }
    return { path: p, name: path.basename(p) };
  }
  if (!['version','mail'].includes(ref?.type) || !Number.isSafeInteger(ref.id) || ref.id < 1) {
    throw Error('请选择工作稿版本、来稿或外部文件。');
  }
  return db.snapshot(ref);
}

// 一次读入后固定两侧内容。调换方向、切换对齐方式或导出均使用这一对副本。
async function loadSource(file, kind) {
  const before = await fs.lstat(file.path);
  if (!before.isFile()) throw Error('请选普通文件。');
  if (kind === 'excel' && before.size > 48 * 1024 * 1024) throw Error('单份 Excel 比对上限为 48 MiB。');
  if (before.size > 512 * 1024 * 1024) throw Error('文件过大，请选择 512 MiB 以内的文档。');
  const bytes = await fs.readFile(file.path);
  const after = await fs.lstat(file.path);
  if (bytes.length !== before.size || stampOf(before) !== stampOf(after)) {
    throw Error('文件在读取时发生变化，请待保存完成后再试。');
  }
  if (file.sha && createHash('sha256').update(bytes).digest('hex') !== file.sha) {
    throw Error('历史副本校验失败，请检查本机历史库。');
  }
  const ext = path.extname(file.name).toLowerCase();
  const target = kind === 'word' ? 'docx' : kind === 'excel' ? 'xlsx' : 'pdf';
  const converted = legacy.has(ext);
  const data = converted ? await convertLegacy(bytes, ext, target) : bytes;
  return {
    path: file.path, name: file.name + (converted ? '（本机转换）' : ''),
    ext: target, mtime: file.mtime ?? before.mtimeMs, birthtime: before.birthtimeMs, data, converted,
  };
}

async function localPair(db, refs) {
  if (!Array.isArray(refs) || refs.length !== 2) throw Error('请指定基准文件和对照文件。');
  const sources = refs.map(ref => describeSource(db, ref));
  const kind = family(sources[0].name);
  if (!kind || kind !== family(sources[1].name)) {
    throw Error('请选择两份 Excel、两份 Word 或两份 PDF。');
  }
  const files = [];
  for (const source of sources) {
    try {
      files.push(await loadSource(source, kind));
    } catch (error) {
      const reason = error.code ? '文件暂不可读，请检查位置、网络和文件权限。' : error.message;
      throw Error('《' + source.name + '》' + reason);
    }
  }
  return { kind, files };
}

module.exports = { compareExtensions, family, localPair };
