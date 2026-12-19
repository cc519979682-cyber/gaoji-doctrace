'use strict';
const path = require('node:path').posix;
const { Readable } = require('node:stream');
const { DOMParser } = require('@xmldom/xmldom');
const JSZip = require('jszip');

const MiB = 1024 * 1024;
const workbookLimit = 16 * MiB;
const localWorkbookLimit = 48 * MiB;
const invalid = () => { throw Error('工作簿结构无法读取'); };
const limit = () => { throw Error('工作簿超过本地摘录上限'); };
const noop = () => {};

// 只展开选定的 XML 部件，同时约束声明大小、实际解压量和 XML 复杂度。
async function visitPart(zip, part, root, budget, visitor) {
  const file = zip.file(part);
  if (!file) invalid();
  const max = Math.min(budget.part, budget.bytes);
  if (file._data?.uncompressedSize > max) limit();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of Readable.wrap(file.nodeStream('nodebuffer'))) {
    bytes += chunk.length;
    if (bytes > max) limit();
    chunks.push(chunk);
  }
  budget.bytes -= bytes;
  const buffer = Buffer.concat(chunks, bytes);
  const encoding = buffer[0] === 255 && buffer[1] === 254 ? 'utf-16le'
    : buffer[0] === 254 && buffer[1] === 255 ? 'utf-16be' : 'utf-8';
  const xml = new TextDecoder(encoding, {fatal:true}).decode(buffer);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) invalid();
  const stack = [];
  let seenRoot = false;
  const events = {
    startDocument:noop, endDocument:noop, startPrefixMapping:noop, endPrefixMapping:noop,
    comment:noop, processingInstruction:noop, startCDATA:noop, endCDATA:noop,
    startElement(_uri, name, _qname, attributes) {
      if (!stack.length) {
        if (name !== root || seenRoot) invalid();
        seenRoot = true;
      }
      if (stack.length > 96 || --budget.nodes < 0) limit();
      const attrs = Object.create(null);
      for (let i=0;i<attributes.length;i++) attrs[attributes.getLocalName(i)] = attributes.getValue(i);
      stack.push(name);
      visitor.open?.(name, attrs, stack);
    },
    characters(text, start, length) { visitor.text?.(text.slice(start, start+length), stack); },
    endElement(_uri, name) { visitor.close?.(name, stack); stack.pop(); },
  };
  new DOMParser({domBuilder:events, errorHandler:message => {
    if (String(message).includes('超过本地摘录上限')) limit();
    invalid();
  }}).parseFromString(xml, 'application/xml');
  if (!seenRoot || stack.length) invalid();
}

function targetPart(target) {
  if (!target || /[\\:#?]/.test(target)) invalid();
  const part = target.startsWith('/') ? target.slice(1) : path.join('xl',target);
  if (!part.startsWith('xl/') || part.split('/').includes('..')) invalid();
  return part;
}

async function readStrings(zip, part, budget) {
  const strings = [];
  let pieces = [];
  if (!part) return strings;
  await visitPart(zip, part, 'sst', budget, {
    text(value, stack) {
      if (stack[1] === 'si' && stack.at(-1) === 't' && ['si','r'].includes(stack.at(-2))) pieces.push(value);
    },
    close(tag, stack) {
      if (tag === 'si' && stack.length === 2) {strings.push(pieces.join('')); pieces = [];}
    },
  });
  return strings;
}

function columnNumber(letters) {
  let column = 0;
  for (const letter of letters) column = 26 * column + letter.charCodeAt(0) - 64;
  return column;
}

function storedCell({type,value,formula,inline}, strings) {
  if (!formula && !value && !inline) return null;
  if (type === 's') {
    if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) invalid();
    value = strings[Number(value)];
  } else if (type === 'inlineStr') value = inline;
  const types = {s:'文本', str:'文本', inlineStr:'文本', n:'数值', b:'布尔', d:'日期', e:'错误'};
  return {value, type:types[type] || '其他', formula};
}

// Excel 共享公式只有组内起始格有表达式，其余格只保存组号和结果。
// 以起始格和表达式为依据，组号随另存而变化时不误报。仅在本机比对中
// 关联依赖，AI 摘录不能从隐藏行获取公式。
function linkSharedFormulas(cells, budget) {
  const sources = new Map();
  for (const [ref, {formula}] of cells) {
    if (formula?.type !== 'shared' || !formula.text || !formula.group) continue;
    const source = {ref, text:formula.text};
    sources.set(formula.group, sources.has(formula.group) ? null : source);
  }
  let unresolved = false;
  for (const {formula} of cells.values()) {
    if (formula?.type !== 'shared') continue;
    const source = sources.get(formula.group);
    if (!source) { unresolved = true; continue; }
    if (!formula.text) {
      budget.text -= source.text.length;
      if (budget.text < 0) limit();
      formula.anchor = source;
    }
    formula.group = '';
  }
  return unresolved;
}

async function readSheet(zip, part, strings, budget) {
  const cells = new Map();
  const hiddenRows = new Set();
  const hiddenColumns = new Uint8Array(16385);
  const hidden = value => value === '1' || value === 'true';
  let cell = null, skipRow = false, shared = false;
  await visitPart(zip, part, 'worksheet', budget, {
    open(tag, a, stack) {
      const parent = stack.at(-2);
      if (tag === 'col' && parent === 'cols' && hidden(a.hidden)) {
        hiddenColumns.fill(1,Number(a.min),Number(a.max)+1);
      } else if (tag === 'row' && parent === 'sheetData') {
        skipRow = !budget.local && hidden(a.hidden);
        if (budget.local && hidden(a.hidden)) hiddenRows.add(Number(a.r));
      } else if (tag === 'c' && parent === 'row' && !skipRow) {
        const ref = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(a.r || '');
        if (!ref || columnNumber(ref[1])>16384 || Number(ref[2])>1048576) invalid();
        if (budget.local || !hiddenColumns[columnNumber(ref[1])]) {
          cell = {ref:a.r,type:a.t || 'n',value:'',inline:'',formula:null};
        }
      } else if (cell && tag === 'f' && parent === 'c') {
        cell.formula = {text:'', type:a.t || 'normal', group:a.si || '', range:a.ref || ''};
        if (a.t === 'shared') shared = true;
      }
    },
    text(value, stack) {
      if (!cell) return;
      const tag = stack.at(-1), parent = stack.at(-2);
      if (tag === 'v' && parent === 'c') cell.value += value;
      if (tag === 'f' && parent === 'c') cell.formula.text += value;
      if (tag === 't' && ['is','r'].includes(parent) && stack.includes('is')) cell.inline += value;
    },
    close(tag) {
      if (tag === 'c' && cell) {
        const value = storedCell(cell,strings);
        if (value) {
          if (cells.has(cell.ref)) invalid();
          if (budget.local) {
            // 共享字符串可能在大量单元格中重用，额外约束展开后的文字长度。
            budget.text -= value.value.length + (value.formula?.text.length || 0);
            if (--budget.cells < 0 || budget.text < 0) limit();
          }
          cells.set(cell.ref,value);
        }
        cell = null;
      }
    },
  });
  if (!budget.local) return cells;
  const unresolved = shared && linkSharedFormulas(cells, budget);
  return {cells, hiddenRows, hiddenColumns, unresolved};
}

async function readWorkbook(bytes, {local = false} = {}) {
  if (bytes.length > (local ? localWorkbookLimit : workbookLimit)) limit();
  const zip = await JSZip.loadAsync(bytes);
  if (Object.keys(zip.files).length > (local ? 8192 : 2048)) limit();
  const budget = local
    ? {local, bytes:128*MiB, part:32*MiB, nodes:2000000, cells:300000, text:24*MiB}
    : {bytes:16*MiB, part:4*MiB, nodes:280000};
  const links = new Map();
  const states = new Map();
  let stringsPart;
  await visitPart(zip, 'xl/_rels/workbook.xml.rels', 'Relationships', budget, {
    open(tag, a) {
      if (tag !== 'Relationship' || a.TargetMode === 'External') return;
      if (a.Type?.endsWith('/worksheet')) links.set(a.Id,targetPart(a.Target));
      if (a.Type?.endsWith('/sharedStrings')) stringsPart = targetPart(a.Target);
    },
  });
  const parts = new Map();
  await visitPart(zip, 'xl/workbook.xml', 'workbook', budget, {
    open(tag, a, stack) {
      if (tag !== 'sheet' || stack.at(-2)!=='sheets' || (!local && a.state && a.state !== 'visible')) return;
      if (links.has(a.id)) {
        if (local && (!a.name || parts.has(a.name))) invalid();
        parts.set(a.name,links.get(a.id));
        states.set(a.name, a.state || 'visible');
      } else if (local) states.set(a.name, 'unsupported');
    },
  });
  if (local && !parts.size) invalid();
  if (parts.size > (local ? 256 : 48)) limit();
  const strings = await readStrings(zip,stringsPart,budget);
  const sheets = new Map();
  for (const [name,part] of parts) {
    const sheet = await readSheet(zip,part,strings,budget);
    if (local) sheet.state = states.get(name);
    sheets.set(name,sheet);
  }
  if (local) {
    for (const [name,state] of states) if (state === 'unsupported') sheets.set(name,{state});
  }
  return sheets;
}

const clip = value => value.length > 120 ? value.slice(0,119)+'…' : value;
// 将存储形式不同的同一十进制数对齐，保留高精度数字，不把两份值转成浮点再相减。
function numericKey(value) {
  const parsed = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!parsed || !(parsed[2] || parsed[3])) return value;
  const exp = Number(parsed[4] || 0), fraction = parsed[3] || '';
  if (!Number.isSafeInteger(exp)) return value;
  const digits = (parsed[2]+fraction).replace(/^0+/,'');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/,'');
  return (parsed[1]==='-'?'-':'')+significant+'e'+(exp-fraction.length+digits.length-significant.length);
}

function sameCell(a,b) {
  if (!a || !b || a.type!==b.type || JSON.stringify(a.formula)!==JSON.stringify(b.formula)) return false;
  return a.value===b.value || a.type==='数值' && numericKey(a.value)===numericKey(b.value);
}

function cellText(cell) {
  if (!cell) return '空白';
  const value = clip(cell.value).replace(/\s+/g,' ');
  if (!cell.formula) return cell.type+'「'+value+'」';
  const f = cell.formula;
  const text = f.text ? '='+clip(f.text) : f.type+' 公式';
  const group = f.type === 'normal' ? '' : ' ('+[f.type,f.group,f.range].filter(Boolean).join(' ')+')';
  return text+group+(value?'，缓存值 '+value:'');
}

function describeSheets(previous, current) {
  const lines = ['范围为可见工作表和可见行列的已存单元格。日期可能显示为序号，公式使用已保存的表达式及缓存值。'];
  if (!previous) {
    let samples = 0;
    for (const [sheet, cells] of current) {
      for (const [address, value] of cells) {
        lines.push(sheet+'!'+address+'　'+cellText(value));
        if (++samples === 6) return lines;
      }
    }
    return lines;
  }
  let edits = 0, sheetsChanged = 0;
  for (const sheet of new Set([...previous.keys(), ...current.keys()])) {
    const old = previous.get(sheet), next = current.get(sheet);
    if (!old || !next) {
      sheetsChanged++;
      if (lines.length<16) lines.push('工作表「'+sheet+'」仅出现在'+(old?'基准版本':'所选版本')+'的可见工作表中。');
      continue;
    }
    for (const address of new Set([...old.keys(), ...next.keys()])) {
      const a=old.get(address), b=next.get(address);
      if (sameCell(a,b)) continue;
      edits++;
      if (lines.length<16) lines.push(sheet+'!'+address+'　'+cellText(a)+' → '+cellText(b));
    }
  }
  lines.splice(1,0,'同名工作表按单元格地址对齐，发现 '+edits+' 处不同；可见工作表名新增或减少 '+sheetsChanged+' 个。以下为部分明细。');
  return lines;
}

module.exports = {workbookLimit, localWorkbookLimit, readWorkbook, describeSheets, columnNumber, numericKey, sameCell};
