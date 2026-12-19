'use strict';

// 只导出本机比对得到的静态值。来自工作簿的公式和外部文本都作为字符串保存。
const JSZip = require('jszip');
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const actions = { edit: '修改', move: '移动', add: '新增', remove: '删除' };
const types = { sheet: '工作表', column: '列', row: '行', formula: '公式', value: '内容' };

function escape(value) {
  return String(value ?? '').replace(/_x[0-9a-f]{4}_/gi, s => '_x005F_' + s.slice(1))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function styleSheet() {
  const fonts = [['223A36',10],['FFFFFF',10,true],['075E55',14,true],['00745E',10,true],['A34628',10,true]];
  const fontXml = fonts.map(([color, size, bold]) => '<font>' + (bold ? '<b/>' : '') + '<sz val="' + size +
    '"/><color rgb="FF' + color + '"/><name val="微软雅黑"/></font>').join('');
  const fills = ['0B665A','F0F7F5','FBF3EB','EBF7F2'];
  const fillXml = fills.map(color => '<fill><patternFill patternType="solid"><fgColor rgb="FF' + color +
    '"/><bgColor indexed="64"/></patternFill></fill>').join('');
  const cells = [[0,0],[1,2],[2,0],[0,3],[0,4],[0,5],[3,0],[4,0],[0,0,true],[3,0,true],[4,0,true]];
  const formats = cells.map(([font, fill, numeric]) => '<xf xfId="0" fontId="' + font + '" fillId="' + fill +
    '" borderId="0" numFmtId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="' +
    (numeric ? 'right' : 'left') + '" wrapText="1"/></xf>').join('');
  return xml + '<styleSheet xmlns="' + main + '"><fonts count="' + fonts.length + '">' + fontXml +
    '</fonts><fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    fillXml + '</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="' + cells.length + '">' + formats +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}

const letter = index => String.fromCharCode(65 + index);
function writeSheet(widths, frozen) {
  const rows = [], merges = [];
  let filter = '';
  function line(values, { styles = [], merged = false, height = 24, numbers = [] } = {}) {
    const index = rows.length + 1;
    if (merged) merges.push('A' + index + ':' + letter(widths.length - 1) + index);
    const cells = values.map((v, i) => {
      const text = String(v ?? '');
      // Excel 对单元格文本和精确数字都有长度限制。
      if (text.length > 32767) throw Error('明细中存在超过 Excel 单元格上限的文本，请在窗口中查看该项。');
      const numeric = numbers.includes(i) && /^[+-]?\d+(?:\.\d+)?$/.test(text) &&
        text.replace(/[+.\-]/g, '').length <= 15;
      const width = merged ? widths.reduce((a,b) => a+b) : widths[i];
      const lines = text.split('\n').reduce((n, s) => n + Math.max(1,
        Math.ceil(s.replace(/[^\x00-\x7F]/g, 'aa').length / (width - 3))), 0);
      height = Math.max(height, Math.min(400, lines * 17 + 7));
      const style = styles[i] ?? (numeric ? 8 : 0);
      const open = '<c r="' + letter(i) + index + '" s="' + style + '"';
      if (numeric) return open + '><v>' + text.replace(/^\+/, '') + '</v></c>';
      return open + ' t="inlineStr"><is><t xml:space="preserve">' + escape(text) + '</t></is></c>';
    });
    rows.push('<row r="' + index + '" ht="' + height + '" customHeight="1">' + cells.join('') + '</row>');
  }
  function heading(title, labels) {
    line([], { height: 8 });
    line([title], { styles:[2], merged:true, height:32 });
    line(labels, { styles:labels.map(() => 1), height:28 });
    filter = 'A3:' + letter(widths.length - 1);
  }
  function finish() {
    const cols = widths.map((width, i) => '<col min="' + (i+1) + '" max="' + (i+1) +
      '" width="' + width + '" customWidth="1"/>').join('');
    const span = merges.map(ref => '<mergeCell ref="' + ref + '"/>').join('');
    return xml + '<worksheet xmlns="' + main + '"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      '<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="' + frozen +
      '" topLeftCell="A' + (frozen+1) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols>' + cols + '</cols><sheetData>' + rows.join('') + '</sheetData>' +
      (filter ? '<autoFilter ref="' + filter + rows.length + '"/>' : '') +
      (span ? '<mergeCells count="' + merges.length + '">' + span + '</mergeCells>' : '') +
      '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
  }
  return { line, heading, finish };
}

function deltaStyle(delta) {
  if (delta?.startsWith('-')) return 10;
  if (delta?.startsWith('+')) return 9;
  return 8;
}

function overview(names, result) {
  const sheet = writeSheet([23, 90], 2);
  sheet.line([], {height:8});
  sheet.line(['稿迹    Excel 比对报告'], { merged:true, styles:[2], height:34 });
  const item = (name, text) => sheet.line([name, text], { styles:[3,0] });
  item('基准文件', names[0]);
  item('对照文件', names[1]);
  item('导出时间', new Date().toLocaleString('zh-CN', { hour12:false }));
  item('对齐方式', result.alignment);
  item('对照范围', result.sheets.length + ' 张工作表，' + result.changes.length + ' 条差异。增减按对照值减基准值计算。');
  item('明细说明', '公式以文本显示，结果取自保存的缓存。日期可能显示为 Excel 序号。差异明细包含全部筛选前的记录。');
  for (const [kind, title] of Object.entries(types)) {
    item(title + '变化', result.changes.filter(row => row.kind === kind).length + ' 条');
  }
  result.warnings.forEach(warning => item('核对提示', warning));
  return sheet.finish();
}

function differences(changes) {
  const sheet = writeSheet([22, 15, 19, 25, 15, 15, 40, 40, 18], 3);
  sheet.heading('差异明细', ['工作表','变化','编号或项目','字段或说明','基准位置','对照位置','基准内容','对照内容','增减']);
  for (const row of changes) {
    // 一整列增删可能包含上千个单元格。长内容分成连续多行，避免公式和明细被 Excel 截断。
    const columns = [row.key, row.label, row.before, row.after].map(value =>
      String(value ?? '').match(/[\s\S]{1,15000}/gu) || ['']);
    const parts = Math.max(...columns.map(values => values.length));
    for (let part = 0; part < parts; part++) {
      const [key, label, before, after] = columns.map(values => values[part] ?? '');
      const suffix = parts > 1 ? ' (' + (part + 1) + '/' + parts + ')' : '';
      sheet.line([row.sheet, actions[row.action]+types[row.kind]+suffix, key, label, row.beforeRef, row.afterRef,
        before, after, part === 0 ? row.delta : ''], {
        styles: [0,3,0,0,0,0,4,5,deltaStyle(row.delta)], numbers:[8],
      });
    }
  }
  return sheet.finish();
}

function amounts(rows) {
  const sheet = writeSheet([26, 43, 23, 23, 23], 3);
  sheet.heading('金额对照', ['工作表','金额项及取数位置','基准金额','对照金额','增减']);
  for (const row of rows) {
    sheet.line([row.sheet, row.label, row.before, row.after, row.delta],
      { styles:[0,3,8,8,deltaStyle(row.delta)], numbers:[2,3,4] });
  }
  return sheet.finish();
}

function relationships(entries) {
  return xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    entries.map(([type, target], i) => '<Relationship Id="rId' + (i+1) + '" Type="' + rel + '/' +
      type + '" Target="' + target + '"/>').join('') + '</Relationships>';
}

async function makeReport(names, result) {
  const zip = new JSZip();
  const sheets = [['比对概览', overview(names, result)], ['差异明细', differences(result.changes)]];
  if (result.amounts.length) sheets.push(['金额对照', amounts(result.amounts)]);
  const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const types = [['workbook.xml','sheet.main'], ['styles.xml','styles']];
  const links = [];
  const parts = [];
  sheets.forEach(([name, data], i) => {
    const target = 'worksheets/sheet' + (i+1) + '.xml';
    parts.push('<sheet name="' + name + '" sheetId="' + (i+1) + '" r:id="rId' + (i+1) + '"/>');
    // 先完整编码，避免压缩库按 16 KiB 切分字符串时拆开 UTF-16 代理对。
    zip.file('xl/' + target, Buffer.from(data, 'utf8'));
    links.push(['worksheet', target]);
    types.push([target, 'worksheet']);
  });
  links.push(['styles', 'styles.xml']);
  zip.file('_rels/.rels', relationships([['officeDocument','xl/workbook.xml']]));
  zip.file('xl/_rels/workbook.xml.rels', relationships(links));
  zip.file('xl/workbook.xml', xml + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
    parts.join('') + '</sheets></workbook>');
  zip.file('xl/styles.xml', styleSheet());
  zip.file('[Content_Types].xml', xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    types.map(([file, format]) => '<Override PartName="/xl/' + file + '" ContentType="' + content + format + '+xml"/>').join('') +
    '</Types>');
  return zip.generateAsync({ type:'nodebuffer', compression:'DEFLATE', compressionOptions:{level:3} });
}

module.exports = { makeReport };
