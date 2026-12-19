'use strict';

// 本机只读单版预览解析器：只接受已校验的快照字节，不接触原文件路径。
// 仅依赖生产依赖（jszip、@xmldom/xmldom 与 trace-ai-excel），打包进 app.asar 后可离线运行。
const { Readable } = require('node:stream');
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const { readWorkbook, columnNumber, localWorkbookLimit } = require('./trace-ai-excel.cjs');

const MiB = 1024 * 1024;
const invalid = () => { throw Error('invalid'); };
const tooBig = () => { throw Error('limit'); };
const note = (title, detail) => ({ title, detail, sections: [] });
const previewFamily = name => /\.doc[xm]$/i.test(name || '') ? 'Word' : /\.xls[xm]$/i.test(name || '') ? 'Excel' : '';
const versionTag = file => file?.seq == null ? '' : 'V' + file.seq;

function output(title) {
  const sections = [];
  let remaining = 240000;
  let rows = 800;
  let truncated = false;
  const cut = (value, cap) => {
    const text = String(value ?? '');
    if (text.length <= cap) return text;
    truncated = true;
    return text.slice(0, Math.ceil(cap * 0.65)) + '…（省略）…' + text.slice(-Math.floor(cap * 0.35));
  };
  return {
    section(label, columns, data) {
      if (!data.length) return;
      if (sections.length >= 64 || rows <= 0 || remaining <= 0) { truncated = true; return; }
      const section = { title: cut(label, 100), columns, rows: [] };
      for (const row of data) {
        if (remaining <= 0 || rows <= 0) { truncated = true; break; }
        const text = row.map(value => cut(value, columns.length <= 3 ? 1600 : 600));
        for (const v of text) remaining -= v.length;
        section.rows.push(text);
        rows--;
      }
      sections.push(section);
    },
    finish(detail) {
      if (truncated) detail += ' 内容较长，浮窗仅展示部分行或文字，需要完整内容请点右上角「另存副本」。';
      return { title, detail, sections };
    },
  };
}

async function paragraphs(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  if (Object.keys(zip.files).length > 8192) tooBig();
  const entry = zip.file('word/document.xml');
  if (!entry) invalid();
  const max = 12 * MiB;
  if (entry._data?.uncompressedSize > max) tooBig();
  const chunks = [];
  let n = 0;
  for await (const chunk of Readable.wrap(entry.nodeStream('nodebuffer'))) {
    n += chunk.length;
    if (n > max) tooBig();
    chunks.push(chunk);
  }
  const buf = Buffer.concat(chunks, n);
  const enc = buf[0] === 255 && buf[1] === 254 ? 'utf-16le'
    : buf[0] === 254 && buf[1] === 255 ? 'utf-16be' : 'utf-8';
  const xml = new TextDecoder(enc, { fatal: true }).decode(buf);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) invalid();

  const excluded = new Set(['del', 'moveFrom', 'object', 'drawing', 'pict', 'txbxContent', 'altChunk', 'AlternateContent']);
  const lines = [];
  const stack = [];
  const noop = () => {};
  let skip = 0;
  let seen = false;
  let nodes = 0;
  let para = null;
  let run = null;
  let hidden = false;

  const events = {
    startDocument: noop,
    endDocument: noop,
    startPrefixMapping: noop,
    endPrefixMapping: noop,
    comment: noop,
    processingInstruction: noop,
    startCDATA: noop,
    endCDATA: noop,
    startElement(_uri, tag, _q, attrs) {
      if (++nodes > 500000 || stack.length >= 96) tooBig();
      stack.push(tag);
      if (stack.length === 1 && tag !== 'document') invalid();
      if (stack.length === 2 && tag === 'body') seen = true;
      if (stack[1] !== 'body' || skip) return;
      if (excluded.has(tag)) { skip = stack.length; return; }
      if (tag === 'p') para = [];
      if (!para) return;
      if (tag === 'r') { run = []; hidden = false; }
      if (!run) return;
      if (tag === 'vanish' || tag === 'webHidden' || tag === 'specVanish') {
        let value = '';
        for (let i = 0; i < attrs.length; i++) if (attrs.getLocalName(i) === 'val') value = attrs.getValue(i);
        if (!/^(0|off|false)$/i.test(value)) hidden = true;
      }
      if (tag === 'tab') run.push('\t');
      if (tag === 'br' || tag === 'cr') run.push('\n');
      if (tag === 'noBreakHyphen') run.push('‑');
    },
    characters(text, start, length) {
      if (run && !skip && stack.at(-1) === 't') run.push(text.slice(start, start + length));
    },
    endElement(_uri, tag) {
      if (skip) {
        if (skip === stack.length) skip = 0;
      } else if (tag === 'r' && run) {
        if (!hidden && para) para.push(run.join(''));
        run = null;
      } else if (tag === 'p' && para) {
        const text = para.join('');
        if (text.trim()) lines.push(text);
        if (lines.length > 50000) tooBig();
        para = null;
      }
      stack.pop();
    },
  };

  new DOMParser({
    domBuilder: events,
    errorHandler: message => {
      if (String(message).includes('limit')) tooBig();
      invalid();
    },
  }).parseFromString(xml, 'application/xml');

  if (!seen || stack.length) invalid();
  return lines;
}

function displayCell(cell) {
  if (!cell) return '';
  const f = cell.formula;
  const value = cell.type === '布尔' ? (cell.value === '1' ? 'TRUE' : 'FALSE') : cell.value;
  if (!f) return value;
  const expr = f.text ? '=' + f.text : f.anchor ? '共享公式（源 ' + f.anchor.ref + '）' : f.type + ' 公式';
  return expr + (value === '' ? '（无缓存）' : '（缓存 ' + value + '）');
}

function coords(ref) {
  const [, letters, num] = /^([A-Z]+)(\d+)$/.exec(ref);
  return { letters, col: columnNumber(letters), row: Number(num) };
}

function visible(sheet, pos) {
  return !sheet || (sheet.state === 'visible' && !sheet.hiddenRows.has(pos.row) && !sheet.hiddenColumns[pos.col]);
}

function grid(view, name, sheet) {
  const cells = new Map();
  const columns = new Map();
  for (const [ref, cell] of sheet.cells) {
    const pos = coords(ref);
    if (!visible(sheet, pos)) continue;
    columns.set(pos.col, pos.letters);
    if (!cells.has(pos.row)) cells.set(pos.row, new Map());
    cells.get(pos.row).set(pos.col, cell);
  }
  const numbers = [...cells.keys()].sort((a, b) => a - b);
  const cols = [...columns.keys()].sort((a, b) => a - b);
  if (!cols.length) { view.section(name, ['可见区域'], [['无已存内容']]); return; }
  const shown = cols.slice(0, 48);
  for (let k = 0; k < shown.length; k += 12) {
    const group = shown.slice(k, k + 12);
    const label = name + ' · ' + numbers.length + ' 行 × ' + cols.length + ' 列' +
      (cols.length > shown.length ? '（仅前 48 个有内容的列）' : '') +
      (numbers.length > 200 ? '（仅前 200 行）' : '');
    const rows = numbers.slice(0, 200).map(n => [n, ...group.map(col => displayCell(cells.get(n).get(col)))]);
    view.section(label, ['行号', ...group.map(c => columns.get(c))], rows);
  }
}

async function renderPreview(file) {
  const type = previewFamily(file?.name);
  const title = [file?.name || '历史版本', versionTag(file), '只读预览'].filter(Boolean).join('  ');
  if (!type) {
    return note(title, '快速预览支持 DOCX、DOCM、XLSX、XLSM。其他格式可使用「对比差异」或「另存副本」查看。');
  }
  try {
    if (!Buffer.isBuffer(file.bytes) || !file.bytes.length) invalid();
    if (file.bytes.length > localWorkbookLimit) tooBig();
    const view = output(title);
    if (type === 'Word') {
      const a = await paragraphs(file.bytes);
      view.section('正文', ['段号', '文字'], a.map((line, i) => [i + 1, line]));
      return view.finish('提取到 ' + a.length + ' 段。按非空正文段落编号，表格按阅读顺序展开，未核对格式、批注和图片。');
    }
    const book = await readWorkbook(file.bytes, { local: true });
    let count = 0;
    for (const [name, sheet] of book) {
      if (sheet.state !== 'visible') continue;
      count++;
      grid(view, name, sheet);
    }
    return view.finish('共 ' + count + ' 张可见工作表，省略空行空列。仅展示可见行列，日期可能显示为序号，公式未重算。');
  } catch (error) {
    const limit = /limit|超过|超出/.test(String(error?.message || ''));
    return note(
      title,
      limit
        ? '文档大小或内容超出快速预览上限，请点「另存副本」用办公软件查看。'
        : '未能解析这份快照，可能格式不匹配、已加密或包含损坏结构，请尝试「另存副本」。'
    );
  }
}

module.exports = { renderPreview, previewFamily };
