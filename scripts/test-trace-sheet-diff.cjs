'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { compareWorkbooks } = require('../electron/trace-sheet-diff.cjs');

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function xmlCell(value, ref) {
  if (value == null) return '';
  if (typeof value === 'string') return '<c t="inlineStr" r="' + ref + '"><is><t>' + escape(value) + '</t></is></c>';
  const formula = value.shared != null
    ? '<f t="shared" si="' + value.shared + '"' + (value.range ? ' ref="' + value.range + '"' : '') +
      '>' + escape(value.formula || '') + '</f>'
    : value.formula ? '<f>' + escape(value.formula) + '</f>' : '';
  const cache = typeof value === 'number' ? value : value.value;
  return '<c r="' + ref + '">' + formula + (cache == null ? '' : '<v>' + cache + '</v>') + '</c>';
}

async function book(rows, extras = [], config = {}) {
  const zip = new JSZip();
  const sheets = [{ name: '工程清单', rows, ...config }, ...extras];
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  let workbook = '<workbook xmlns="' + ns + '" xmlns:r="' + rel + '"><sheets>';
  let links = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  for (const [i, sheet] of sheets.entries()) {
    workbook += '<sheet name="' + sheet.name + '" r:id="r' + i + '" state="' + (sheet.state || 'visible') + '"/>';
    const part = 'worksheets/sheet' + i + '.xml';
    links += '<Relationship Id="r' + i + '" Type="' + rel + '/worksheet" Target="' + part + '"/>';
    const content = sheet.rows.map((row, n) => {
      const cells = row.map((v, c) => xmlCell(v, String.fromCharCode(65 + c) + (n + 1))).join('');
      return '<row r="' + (n + 1) + '" hidden="' + (sheet.hiddenRow === n + 1 ? 1 : 0) + '">' + cells + '</row>';
    }).join('');
    const col = sheet.hiddenCol;
    const cols = col ? '<cols><col min="' + col + '" max="' + col + '" hidden="1"/></cols>' : '';
    zip.file('xl/' + part, '<worksheet xmlns="' + ns + '">' + cols + '<sheetData>' + content + '</sheetData></worksheet>');
  }
  zip.file('xl/workbook.xml', workbook + '</sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', links + '</Relationships>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('号码对齐插入行和列，计算准确的十进制金额差，并指明不同坐标', async () => {
  const before = await book([
    ['工程量清单'], ['序号', '项目编码', '金额（元）'],
    [1, 'A-001', 10.1], [2, 'A-002', 20.2],
  ]);
  const after = await book([
    ['工程量清单'], ['序号', '项目名称', '项目编码', '金额（元）'],
    [1, '钢筋', 'A-001', 10.1], [2, '模板', 'A-003', 1.2], [3, '土建', 'A-002', 20.3],
  ]);
  const { changes, amounts, alignment } = await compareWorkbooks(before, after);
  assert.match(alignment, /项目编码/);
  assert.equal(changes.filter(c => c.kind === 'row').length, 1);
  assert.ok(changes.some(c => c.kind === 'row' && c.action === 'add' && c.afterRef === '4' && c.key === 'A-003'));
  assert.ok(changes.some(c => c.kind === 'column' && c.action === 'add' && c.afterRef === 'B'));
  const price = changes.find(c => c.beforeRef === 'C4');
  assert.equal(price.afterRef, 'D5');
  assert.equal(price.delta, '+0.1');
  assert.equal(price.key, 'A-002');
  assert.equal(amounts[0].before, '30.3');
  assert.equal(amounts[0].after, '31.6');
  assert.equal(amounts[0].delta, '+1.3');
  const inverse = await compareWorkbooks(after, before);
  assert.equal(inverse.amounts[0].delta, '-1.3');
  assert.ok(inverse.changes.some(c => c.kind === 'row' && c.action === 'remove'));
  assert.ok(inverse.changes.some(c => c.kind === 'column' && c.action === 'remove'));
});

test('指定编号列匹配标题、调序和公式，合计行不与小计重复计入', async () => {
  const input = (formula, value, swapped) => book([
    ['工程款'], ['名称', '内部代号', '合价'],
    ['项目一', 'P1', { formula, value }], ['小计', null, value], ['项目二', 'P2', 30],
    ['总计', null, { formula: 'SUM(C3,C5)', value: swapped ? 40 : 50 }],
  ]);
  const before = await input('1+19', 20, false), after = await input('15-5', 10, true);
  const { amounts, changes } = await compareWorkbooks(before, after, { mode: 'key', keyColumn: 'b', headerRow: 2 });
  assert.equal(amounts[0].before, '50');
  assert.equal(amounts[0].after, '40');
  assert.equal(amounts[0].delta, '-10');
  const f = changes.filter(c => c.kind === 'formula');
  assert.equal(f.length, 2);
  assert.ok(f.some(c => c.before.includes('=1+19') && c.after.includes('=15-5') && c.key === 'P1'));
  assert.ok(f.some(c => c.beforeRef === 'C6' && c.label.includes('公式缓存变化')));
  const rows = [['代号', '金额'], ['甲', 11], ['乙', 22]];
  const swap = [rows[0], rows[2], rows[1]];
  const byKey = await compareWorkbooks(await book(rows), await book(swap), { mode: 'key', keyColumn: 'A', headerRow: 1 });
  assert.ok(byKey.changes.length && byKey.changes.every(c => c.kind === 'row' && c.action === 'move'));
  const byAddress = await compareWorkbooks(await book(rows), await book(swap), { mode: 'address' });
  assert.equal(byAddress.changes.length, 4);
  assert.ok(byAddress.changes.every(c => c.kind === 'value'));
});

test('工作表增删、显隐、隐藏行列和缓存缺失均有明确说明', async () => {
  const rows = [['编号', '金额'], ['A', 100]];
  const before = await book(rows, [{ name: '甲', rows }, { name: '隐藏', rows, state: 'veryHidden' }]);
  const incoming = [['编号', '金额'], ['A', { formula: '2*50' }]];
  const after = await book(incoming, [{ name: '乙', rows }, { name: '隐藏', rows: [['编号', '金额'], ['A', 30]] }], { hiddenRow: 2, hiddenCol: 2 });
  const { changes, warnings, amounts } = await compareWorkbooks(before, after);
  assert.ok(changes.some(c => c.kind === 'sheet' && c.action === 'add' && c.sheet === '乙'));
  assert.ok(changes.some(c => c.kind === 'sheet' && c.action === 'remove' && c.sheet === '甲'));
  assert.ok(changes.some(c => c.kind === 'sheet' && c.action === 'edit' && c.sheet === '隐藏'));
  assert.ok(changes.some(c => c.kind === 'row' && c.label.includes('显隐')));
  assert.ok(changes.some(c => c.kind === 'column' && c.label.includes('显隐')));
  assert.ok(changes.some(c => c.kind === 'formula' && c.after.includes('无缓存值')));
  assert.ok(changes.some(c => c.sheet === '隐藏' && c.delta === '-70'));
  assert.ok(warnings.some(w => w.includes('跳过金额')));
  assert.ok(!amounts.some(a => a.sheet === '工程清单'));
});

test('重复、空缺编号不强行配对，保留逐行核实线索；相同文件零差异', async () => {
  const make = price => book([['编号', '单价'], ['P1', 10], ['P1', price], [null, 20], ['P3', { value: '1.000E-2' }]]);
  const a = await make(50), b = await make(60);
  const { warnings, changes } = await compareWorkbooks(a, b);
  assert.ok(warnings.some(w => w.includes('重复编号')));
  assert.equal(changes.length, 2);
  assert.ok(changes.every(c => /待核对/.test(c.label)));
  assert.equal((await compareWorkbooks(a, a)).changes.length, 0);
});

test('指定列随唯一表头移动，数值与科学计数法等价，数值文本独立区分', async () => {
  const a = await book([['标题', '合同号', '数量'], ['甲', 'P1', { value: '2E-2' }], ['乙', 'P2', 20]]);
  const b = await book([['合同号', '标题', '数量'], ['P2', '乙', '20'], ['P1', '甲', 0.02]]);
  const { changes, alignment } = await compareWorkbooks(a, b, { mode: 'key', keyColumn: 'B' });
  assert.match(alignment, /B → A/);
  const values = changes.filter(c => c.kind === 'value');
  assert.equal(values.length, 1);
  assert.equal(values[0].key, 'P2');
  assert.match(values[0].label, /数值 → 文本/);
  assert.ok(changes.some(c => c.kind === 'column' && c.action === 'move'));
});

test('格式损坏、单份超限或对照选项非法时明确停止', async () => {
  const a = await book([['A', 1]]);
  await assert.rejects(compareWorkbooks(Buffer.from('bad'), a), /基准稿无法读取/);
  await assert.rejects(compareWorkbooks(a, { byteLength: 49 * 1024 * 1024 }), /48 MiB/);
  for (const keyColumn of ['XFE', 'A0', '', '1']) {
    await assert.rejects(compareWorkbooks(a, a, { mode: 'key', keyColumn }), /列字母/);
  }
  await assert.rejects(compareWorkbooks(a, a, { headerRow: 0 }), /表头行/);
});

test('未标注的求和行和明细不重复汇总，空行造成的位置变化可见', async () => {
  const head = ['项目编号', '金额'], detail = ['P1', 30];
  const total = ['Z', { formula: 'SUM(B2:B2)', value: 30 }];
  const a = await book([head, detail, total]);
  const b = await book([head, [], detail, total]);
  const { changes, warnings, amounts } = await compareWorkbooks(a, b);
  assert.equal(amounts.length, 0);
  assert.ok(warnings.some(w => w.includes('跳过金额汇总')));
  assert.ok(changes.some(c => c.action === 'move' && c.beforeRef === '2' && c.afterRef === '3'));
});

test('报告长字段分行后可完整读回，外部公式文本不会变成可执行公式', async () => {
  const { makeReport } = require('../electron/trace-sheet-report.cjs');
  const { readWorkbook } = require('../electron/trace-ai-excel.cjs');
  const before = '=1+2' + '工😀程'.repeat(11000);
  const after = '=2+3';
  const report = await makeReport(['原稿', '新稿'], {
    sheets: ['工程'], amounts: [], warnings: [], alignment: '按位置',
    changes: [{ sheet: '工程', kind: 'column', action: 'edit', before, after }],
  });
  const { cells } = (await readWorkbook(report, { local: true })).get('差异明细');
  assert.equal(['G4','G5','G6'].map(ref => cells.get(ref).value).join(''), before);
  assert.equal(cells.get('H4').value, after);
  assert.ok([...cells.values()].every(c => !c.formula && c.value.length <= 32767));
});

test('清单中插行重排序号，按两边唯一的项目名称找回原项目', async () => {
  const header = ['序号', '项目名称', '金额'];
  const old = await book([header, [1, '混凝土', 80], [2, '钢筋', 120]]);
  const next = await book([header, [1, '混凝土', 80], [2, '模板', 40], [3, '钢筋', 130]]);
  const result = await compareWorkbooks(old, next);
  assert.match(result.alignment, /项目名称/);
  assert.equal(result.changes.find(c => c.afterRef === 'C4').delta, '+10');
  assert.ok(result.changes.some(c => c.kind === 'row' && c.action === 'add' && c.afterRef === '3'));
  const duplicate = await book([header, [1, '钢筋', 80], [2, '钢筋', 130]]);
  assert.doesNotMatch((await compareWorkbooks(old, duplicate)).alignment, /项目名称/);
  const explicit = await compareWorkbooks(old, next, {mode:'key', keyColumn:'A'});
  assert.match(explicit.alignment, /序号/);
});

test('缺失指定编号列时，严格按坐标回退，不能把移动过来的其他列当编号', async () => {
  const old = await book([['项目编号', '项目名称', '单价'], ['P1', '钢筋', 100]]);
  const next = await book([['项目名称', '单价'], ['钢筋', 101]]);
  const result = await compareWorkbooks(old, next, {mode:'key', keyColumn:'A'});
  assert.match(result.alignment, /坐标/);
  assert.ok(result.changes.some(c => c.beforeRef === 'A2' && c.afterRef === 'A2'));
});

test('不把累计和本期、元和万元混比，也不重复累加手写合计公式', async () => {
  const head = ['项目编号', '金额'];
  const sum = label => book([head, ['P1', 10], ['P2', 20], [label, 30]]);
  for (const [l, r] of [['累计', '本期合计'], ['合计（元）', '合计（万元）']]) {
    const { amounts, warnings } = await compareWorkbooks(await sum(l), await sum(r));
    assert.equal(amounts.length, 0);
    assert.ok(warnings.some(w => w.includes('跳过金额')));
  }
  const indirect = await book([head, ['P1', 10], ['P2', 20], [null, { formula: '$B$2+B3', value: 30 }]]);
  assert.equal((await compareWorkbooks(indirect, indirect)).amounts.length, 0);
});

test('列出同名工作表的相对顺序变化，插入新表不会连带误报', async () => {
  const a = { name: '一期', rows: [[1]] }, b = { name: '二期', rows: [[2]] };
  const first = await book([['目录']], [a, b]);
  const other = await book([['目录']], [b, a]);
  const result = await compareWorkbooks(first, other);
  assert.deepEqual(result.changes.filter(c => c.kind === 'sheet' && c.action === 'move').map(c => c.sheet),
    ['一期','二期']);
  const add = await compareWorkbooks(first, await book([['目录']], [{ name: '说明', rows: [[3]] }, a, b]));
  assert.equal(add.changes.length, 1);
  assert.equal(add.changes[0].action, 'add');
});

test('共享公式仅修改起始表达式时，指出影响的从属单元格，组号重排不误报', async () => {
  const make = (formula, shared) => book([
    ['项目编号', '数量', '单价', '金额'],
    ['甲', 2, 30, { formula, value:60, shared, range:'D2:D3' }],
    ['乙', 3, 30, { value:90, shared }],
  ]);
  const a = await make('B2*C2', 1);
  const { changes } = await compareWorkbooks(a, await make('ROUND(B2*C2,2)', 1));
  const second = changes.find(c => c.beforeRef === 'D3');
  assert.equal(second?.kind, 'formula');
  assert.match(second.after, /D2.*ROUND/);
  assert.equal((await compareWorkbooks(a, await make('B2*C2', 9))).changes.length, 0);
});

test('表头上方货币单位或项目单位变化时，不直接相减不同量纲的值', async () => {
  const data = (money, unit, value) => book([
    ['金额单位：' + money], ['项目编号','计量单位','工程量','单价','金额'],
    ['A1', unit, value, value, value * value],
  ]);
  const a = await data('元', 'm', 10), b = await data('万元', '㎡', 11);
  const { changes, amounts, warnings } = await compareWorkbooks(a, b);
  assert.equal(amounts.length, 0);
  assert.ok(warnings.some(w => w.includes('单位')));
  for (const ref of ['C3','D3','E3']) {
    const change = changes.find(c => c.beforeRef === ref);
    assert.ok(change && change.delta == null);
  }
  const same = await compareWorkbooks(a, await data('元', 'm', 11));
  assert.equal(same.amounts[0].delta, '+21');
  assert.ok(same.amounts[0].label.includes('金额（元）'));
  assert.equal(same.changes.find(c => c.beforeRef === 'D3').delta, '+1');
});

test('备注中的累计字样不能把某一项误当整表金额', async () => {
  const data = await book([['编号', '金额', '备注'], ['A1', 10, '累计'], ['A2', 20, '本次']]);
  const { amounts } = await compareWorkbooks(data, data);
  assert.ok(!amounts.length || amounts[0].before === '30');
});
