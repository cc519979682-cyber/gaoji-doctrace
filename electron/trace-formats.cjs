'use strict';

const { win32: path } = require('node:path');

// 旧版订阅只涵盖 .docx。新增类别必须显式选择，避免升级后自动扩大范围。
const ALL_FORMATS = Object.freeze(['word', 'excel', 'pdf', 'ppt', 'cad']);
const groups = new Map([
  ['docx', ['docx']],
  ['word', ['doc', 'docx', 'docm', 'dot', 'dotx', 'dotm']],
  ['excel', ['xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm']],
  ['pdf', ['pdf']],
  ['ppt', ['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'ppsm', 'pot', 'potx', 'potm']],
  ['cad', ['dwg', 'dxf', 'dwt', 'dwf', 'dwfx', 'dgn']],
]);

function normalizeFormats(formats = ['docx']) {
  if (!Array.isArray(formats) || !formats.length || formats.some(category => !groups.has(category))) {
    throw new TypeError('请至少选择一种支持的文档类型');
  }
  const selected = [...new Set(formats)];
  if (selected.length > 1 && selected.includes('docx')) throw new TypeError('旧版 DOCX 选项只能单独使用');
  return selected;
}

function extensions(formats) {
  return normalizeFormats(formats).flatMap(category => groups.get(category));
}

const skippedNames = new Set([
  '#recycle', '@recycle', '@eadir', '$recycle.bin', '回收站', 'system volume information',
  'node_modules', 'tmp', '@tmp', 'temp', '临时文件', '临时文件夹', '临时目录',
]);

function ignored(name) {
  return /^[.~]|\.tmp$/i.test(name) || skippedNames.has(name.toLowerCase());
}

function validName(name, formats = ALL_FORMATS) {
  if (typeof name !== 'string') return false;
  const base = path.basename(name);
  if (!base || ignored(base)) return false;
  const ext = path.extname(base).slice(1).toLowerCase();
  return extensions(formats).includes(ext);
}

module.exports = { ALL_FORMATS, normalizeFormats, extensions, validName, ignored };
