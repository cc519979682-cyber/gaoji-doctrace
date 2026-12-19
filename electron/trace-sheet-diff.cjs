'use strict';

const { readWorkbook, localWorkbookLimit, columnNumber, sameCell, numericKey } = require('./trace-ai-excel.cjs');

const keyHeadings = /^(?:工程项目编码|工程项目编号|清单项目编码|清单项目编号|项目编码|项目编号|工程编码|工程编号|清单编码|清单编号|材料编号|物料编码|编号|编码|序号|itemid|id|code|no\.?)$/i;
const amountHeadings = /^(?:(?:含税|未税|不含税|合同|本期|上期|本次|结算|变更|核定|审定|送审|累计|暂定|应付|实付|完成|申报|综合)?(?:合价|金额|总价|价款|总金额|合计金额|金额合计)|amount|totalprice|合计(?=[（(]))(?:[（(]?(?:人民币|万元|元|美元|千元|￥|¥|含税|不含税|RMB|CNY)[）)]?)?$/i;
const fields = /^(?:工作内容|单位|项目名称|项目特征|项目特征描述|材料名称|名称|品名|规格|单价|数量|工程量|计量单位|综合单价|备注|说明|name|qty|price)$/i;
const totalLabels = /^(?:合计|总计|小计|金额合计|合计金额|汇总|总金额|价税合计|本页合计|本期合计|累计|总合计|total|subtotal)(?:[（(](?:元|万元|人民币|小写|含税|不含税)[）)])?[：:]?$/i;
const ascending = (a, b) => a - b;
const clean = text => (text || '').replace(/\s+/gu, '').trim();
const heading = cell => cell?.type === '文本' ? clean(cell.value) : '';

function columnName(n) {
  let name = '';
  while (n > 0) {
    n--;
    name = String.fromCharCode(65 + n % 26) + name;
    n = Math.floor(n / 26);
  }
  return name;
}

function parseOptions(input = {}) {
  const mode = input?.mode || 'auto';
  if (!['auto', 'address', 'key'].includes(mode)) throw Error('请选择有效的 Excel 对照方式。');
  const key = mode === 'key' ? String(input.keyColumn ?? '').trim().toUpperCase() : '';
  if (mode === 'key' && (!/^[A-Z]{1,3}$/.test(key) || columnNumber(key) > 16384))
    throw Error('编号列请填写 Excel 列字母 A 至 XFD。');
  const header = input?.headerRow;
  if (header != null && (!Number.isInteger(header) || header < 1 || header > 1048576))
    throw Error('表头行须为 1 至 1048576 之间的整数。');
  return { mode, key: columnNumber(key), header };
}

// 按十进制整数和小数位数计算，避免小数相减产生浮点尾数。
function decimal(cell) {
  if (!cell || cell.type !== '数值' || !cell.value || cell.value.length > 512) return null;
  const key = numericKey(cell.value);
  if (key === '0') return { digits: 0n, scale: 0 };
  const parts = /^(-?\d+)e(-?\d+)$/.exec(key);
  if (!parts || Math.abs(Number(parts[2])) > 512) return null;
  return { digits: BigInt(parts[1]), scale: -Number(parts[2]) };
}

function combine(first, second, sign = 1n) {
  const scale = Math.max(first.scale, second.scale);
  const atScale = n => n.digits * 10n ** BigInt(scale - n.scale);
  return { scale, digits: atScale(first) + sign * atScale(second) };
}

function formatted(number, signed = false) {
  const { digits, scale } = number;
  if (!digits) return '0';
  const sign = digits < 0 ? '-' : signed ? '+' : '';
  const abs = (digits < 0 ? -digits : digits).toString();
  if (scale <= 0) return sign + abs + '0'.repeat(-scale);
  const whole = abs.padStart(scale + 1, '0');
  const fraction = whole.slice(-scale).replace(/0+$/, '');
  return sign + whole.slice(0, -scale) + (fraction ? '.' + fraction : '');
}

function difference(before, after) {
  if (before && after) return formatted(combine(after, before, -1n), true);
}

function display(cell) {
  if (!cell) return '';
  const expr = cell.formula;
  if (expr) {
    const cache = cell.value === '' ? '无缓存值' : '缓存 ' + cell.value;
    const details = [expr.type === 'normal' ? '' : expr.type, expr.group, expr.range].filter(Boolean).join(' ');
    const source = expr.anchor ? '共享公式源 ' + expr.anchor.ref + '：=' + expr.anchor.text : '';
    return (source || (expr.text ? '=' + expr.text : '公式')) + (details ? ' [' + details + ']' : '') + '  (' + cache + ')';
  }
  return cell.type === '布尔' ? (cell.value === '1' ? 'TRUE' : 'FALSE') : cell.value;
}

function indexSheet(sheet, header) {
  const rows = new Map(), columns = new Set();
  for (const [address, cell] of sheet.cells) {
    const [, letters, number] = /^([A-Z]+)(\d+)$/.exec(address);
    const col = columnNumber(letters), row = Number(number);
    if (!rows.has(row)) rows.set(row, new Map());
    rows.get(row).set(col, cell);
    columns.add(col);
  }
  const numbers = [...rows.keys()].sort(ascending);
  const table = { ...sheet, rows, numbers, columns: [...columns].sort(ascending) };
  table.header = header ?? detectHeader(table);
  table.headings = new Map();
  for (const [col, cell] of rows.get(table.header) || []) {
    const label = heading(cell);
    if (label) table.headings.set(col, label);
  }
  table.unitColumn = [...table.headings].find(([, label]) => /^(?:单位|计量单位)$/.test(label))?.[0];
  table.currency = currencyDeclaration(table);
  return table;
}

function currencyDeclaration(table) {
  const units = new Set();
  for (const n of table.numbers) {
    if (n > table.header) break;
    for (const cell of table.rows.get(n).values()) {
      const unit = /(?:^|[（(，,])(?:金额|货币|计价)?单位[:：](?:人民币)?(万元|千元|元|美元)[）)]?$/.exec(heading(cell));
      if (unit) units.add(unit[1]);
    }
  }
  return [...units].sort().join('、');
}

function detectHeader(table) {
  let best = 0, score = 0;
  for (const number of table.numbers.slice(0, 60)) {
    const cells = table.rows.get(number);
    const labels = [...cells.values()].map(heading).filter(Boolean);
    const known = labels.filter(v => fields.test(v) || amountHeadings.test(v)).length;
    const key = labels.some(v => keyHeadings.test(v));
    const first = number === table.numbers[0];
    if (!key && !known && !(first && labels.length >= 2 && labels.length === cells.size)) continue;
    const points = (key ? 12 : 0) + Math.min(8, known * 2) + Math.min(5, labels.length) / 10;
    if (points > score) {
      score = points;
      best = number;
    }
  }
  return best;
}

// 只有两侧均唯一的名称或编号可建立对应关系。
function uniqueIndex(entries) {
  const index = new Map();
  for (const [position, label] of entries) {
    if (label) index.set(label, index.has(label) ? null : position);
  }
  return index;
}

function matching(labelsA, labelsB) {
  const pairs = new Map();
  const left = uniqueIndex(labelsA), right = uniqueIndex(labelsB);
  for (const [value, from] of left) {
    const to = right.get(value);
    if (from != null && to != null) pairs.set(from, to);
  }
  return pairs;
}

function byPosition(positions, targets, mapping) {
  const free = new Set(targets);
  for (const target of mapping.values()) free.delete(target);
  for (const pos of positions) {
    if (free.has(pos) && !mapping.has(pos)) mapping.set(pos, pos);
  }
  return mapping;
}

function pairedColumns(a, b, options) {
  const pairs = options.mode === 'address' ? new Map() : matching(a.headings, b.headings);
  return byPosition(a.columns, b.columns, pairs);
}

// 一般的序号会在插行后重新生成。当两份表的项目名称完整、唯一且
// 确实发生错位时，改用名称核对。项目编码和手动指定的编号始终优先。
function uniqueNames(table, col) {
  const names = new Map();
  for (const n of table.numbers) {
    if (n <= table.header) continue;
    const row = table.rows.get(n);
    if (totalLabel(row, table.headings)) continue;
    const cell = row.get(col);
    const name = cell?.type === '文本' && cell.value.trim();
    if (!name || names.has(name)) return null;
    names.set(name, n);
  }
  return names;
}

function chooseKeys(a, b, cols, options) {
  if (options.mode === 'address') return null;
  if (options.key) {
    const other = cols.get(options.key);
    return other ? [options.key, other] : null;
  }
  const possible = [], names = [];
  for (const [col, label] of a.headings) {
    const to = cols.get(col);
    if (b.headings.get(to) !== label) continue;
    if (keyHeadings.test(label)) possible.push([col, to]);
    if (/^(?:项目名称|材料名称|品名|名称|name)$/i.test(label)) names.push([col, to]);
  }
  const find = pattern => possible.find(([col]) => !pattern.test(a.headings.get(col)));
  const code = find(/^(?:序号|编号|编码|no\.?)$/i) || find(/^(?:序号|no\.?)$/i);
  if (code) return code;
  if (names.length === 1) {
    const [i, j] = names[0];
    const old = uniqueNames(a, i), next = uniqueNames(b, j);
    if (old && next) {
      let overlap = 0, shifted = false;
      for (const [name, n] of old) {
        if (!next.has(name)) continue;
        overlap++;
        if (next.get(name) !== n) shifted = true;
      }
      if (shifted && overlap * 2 >= Math.min(old.size, next.size)) return names[0];
    }
  }
  return possible[0];
}

function totalLabel(row, headings) {
  for (const [col, cell] of row) {
    if (/^(?:备注|说明|附注|备注说明)$/.test(headings?.get(col))) continue;
    const label = heading(cell);
    if (totalLabels.test(label)) return label;
  }
  return '';
}

function rowIdentity(row, column, headings) {
  const cell = row.get(column);
  const numeric = decimal(cell);
  const key = numeric ? formatted(numeric) : cell?.value.trim();
  if (key) return '编号 ' + key;
  const total = totalLabel(row, headings);
  return total ? '汇总 ' + total : '';
}

function keyedRows(a, b, keys, warn) {
  const identities = (sheet, col) => new Map(sheet.numbers.filter(n => n > sheet.header).map(n =>
    [n, rowIdentity(sheet.rows.get(n), col, sheet.headings)]));
  const left = identities(a, keys[0]), right = identities(b, keys[1]);
  const mapA = uniqueIndex(left), mapB = uniqueIndex(right);
  const pairs = matching(left, right);
  const uncertain = id => !id || mapA.get(id) === null || mapB.get(id) === null;
  const ambiguousOld = new Set([...left].filter(([, id]) => uncertain(id)).map(([n]) => n));
  const ambiguousNew = new Set([...right].filter(([, id]) => uncertain(id)).map(([n]) => n));
  if (ambiguousOld.size || ambiguousNew.size) {
    warn('有空白或重复编号，基准稿 ' + ambiguousOld.size + ' 行、对照稿 ' + ambiguousNew.size +
      ' 行。内容相同的行已抵消，其余标为待核对。');
  }
  if (a.rows.has(a.header) && b.rows.has(b.header)) pairs.set(a.header, b.header);
  byPosition(a.numbers.filter(n => n < a.header), b.numbers.filter(n => n < b.header), pairs);
  return { pairs, ambiguousOld, ambiguousNew };
}

function rowSignature(row, mapping) {
  const content = [];
  for (const [col, cell] of row) {
    const target = mapping ? mapping.get(col) : col;
    if (!target) return null;
    content.push([target, cell.type, cell.type === '数值' ? numericKey(cell.value) : cell.value, cell.formula]);
  }
  return JSON.stringify(content.sort((a, b) => a[0] - b[0]));
}

function pairIdenticalRows(a, b, cols, oldRows, newRows, pairs) {
  const slots = new Map();
  for (const n of newRows) {
    const sig = rowSignature(b.rows.get(n));
    if (!slots.has(sig)) slots.set(sig, []);
    slots.get(sig).push(n);
  }
  for (const positions of slots.values()) positions.reverse();
  for (const n of oldRows) {
    const sig = rowSignature(a.rows.get(n), cols);
    const slot = slots.get(sig);
    if (slot?.length) pairs.set(n, slot.pop());
  }
}

function pairedRows(a, b, cols, keys, options, warn) {
  if (keys) {
    const result = keyedRows(a, b, keys, warn);
    pairIdenticalRows(a, b, cols, result.ambiguousOld, result.ambiguousNew, result.pairs);
    return result;
  }
  const pairs = new Map();
  if (options.mode === 'auto') {
    // 无编号时，只把逐格完全相同的行当作插入、删除或位置变化的锚点。
    pairIdenticalRows(a, b, cols, a.numbers, b.numbers, pairs);
  }
  byPosition(a.numbers, b.numbers, pairs);
  return { pairs, ambiguousOld: new Set(), ambiguousNew: new Set() };
}

function moves(pairs, oldSize, newSize) {
  const ordered = [...pairs.keys()].sort(ascending);
  const targets = [...pairs.values()].sort(ascending);
  const shifted = new Set();
  for (const [i, n] of ordered.entries()) {
    // 有内容的行列数相同但坐标变化时，亦能识别空行、空列造成的整体偏移。
    const full = pairs.size === oldSize && pairs.size === newSize;
    if (pairs.get(n) !== n && (full || pairs.get(n) !== targets[i])) shifted.add(n);
  }
  return shifted;
}

function amountSummary(sheet, col) {
  const totals = [];
  let amount;
  // 未标明合计的手写加法同样可能引用本列的明细，不能再参与列求和。
  const ownColumn = new RegExp('(?:^|[^A-Z0-9_.])\\$?' + columnName(col) + '\\$?[1-9]\\d*\\b', 'i');
  let incomplete = false;
  for (const n of sheet.numbers) {
    if (n <= sheet.header) continue;
    const row = sheet.rows.get(n), cell = row.get(col);
    const label = totalLabel(row, sheet.headings);
    if (label) {
      totals.push({ label, amount: decimal(cell), ref: columnName(col) + n });
    } else if (cell) {
      // 未能定位可靠合计时，防止把分段合计行再次累加到明细。
      const expression = cell.formula?.anchor?.text || cell.formula?.text || '';
      if (/\b(?:SUM(?:IF|IFS|PRODUCT)?|SUBTOTAL|AGGREGATE|INDIRECT|OFFSET)\s*\(/i.test(expression) ||
          ownColumn.test(expression) || (cell.formula && !expression) ||
          [...row.values()].some(c => /(?:小计|总计|合计|累计|汇总)/.test(heading(c)))) incomplete = true;
      const value = decimal(cell);
      if (value) amount = amount ? combine(amount, value) : value;
      else incomplete = true;
    }
  }
  if (totals.length) {
    // 只采纳明确、唯一的汇总行。多个分项小计不能再与总计相加。
    const grand = totals.filter(t => /^(?:总计|总合计|价税合计|总金额)/.test(t.label));
    const candidates = grand.length ? grand : totals.filter(t => !/^(?:小计|本页合计|subtotal)/i.test(t.label));
    if (candidates.length === 1 && candidates[0].amount) return candidates[0];
    return null;
  }
  if (incomplete || !amount) return null;
  return { amount, ref: columnName(col) + ' 列求和' };
}

function currencyMismatch(a, b) {
  return a.currency !== b.currency || a.currency.includes('、');
}

function compareAmounts(a, b, sheet, amounts, warn) {
  if (currencyMismatch(a, b)) {
    warn('金额单位不同（' + (a.currency || '未注明') + ' → ' + (b.currency || '未注明') +
      '），已跳过金额汇总及相关字段增减。');
    return;
  }
  const labelsA = uniqueIndex(a.headings), labelsB = uniqueIndex(b.headings);
  const headers = new Set([...labelsA.keys(), ...labelsB.keys()]);
  let checked = 0;
  for (const label of headers) {
    if (!amountHeadings.test(label)) continue;
    const first = labelsA.get(label), second = labelsB.get(label);
    if (!first || !second) {
      warn('「' + label + '」列缺失或重名，已跳过该列金额汇总。');
      continue;
    }
    // 防止极宽稀疏表导致对每个标签反复遍历全部行。
    if (++checked > 24) {
      warn('金额列超过 24 列，仅汇总前 24 列。全部单元格仍参与比对。');
      break;
    }
    const old = amountSummary(a, first), next = amountSummary(b, second);
    if (!old || !next || Boolean(old.label) !== Boolean(next.label)) {
      warn('「' + label + '」缺少唯一可核实的合计，或存在文本、公式缓存缺失等情况，已跳过金额汇总。');
      continue;
    }
    const normalize = text => text?.normalize('NFKC').replace(/:$/, '').toLowerCase();
    if (normalize(old.label) !== normalize(next.label)) {
      warn('「' + label + '」汇总行标识不同（' + old.label + ' → ' + next.label + '），已跳过金额汇总。');
      continue;
    }
    const unit = a.currency && !/元|人民币|￥|¥|RMB|CNY/i.test(label) ? '（' + a.currency + '）' : '';
    amounts.push({
      sheet, label: label + unit + '（' + old.ref + ' → ' + next.ref + '）',
      before: formatted(old.amount), after: formatted(next.amount), delta: difference(old.amount, next.amount),
    });
  }
}

function rowText(row) {
  const values = [];
  for (const [col, cell] of row) values.push(columnName(col) + ' ' + display(cell));
  return values.join(' ｜ ');
}

function columnDetails(sheet, selected) {
  const values = new Map([...selected].map(col => [col, []]));
  if (values.size) {
    for (const [n, row] of sheet.rows) {
      for (const [col, cell] of row) values.get(col)?.push(columnName(col) + n + ' ' + display(cell));
    }
  }
  return values;
}

function structuralChanges(a, b, cols, rows, keys, emit) {
  const reverseCols = new Map([...cols].map(([i, j]) => [j, i]));
  const reverseRows = new Map([...rows.pairs].map(([i, j]) => [j, i]));
  function missing(table, colMap, rowMap, ambiguous, keyColumn, isOld) {
    const noCol = table.columns.filter(col => !colMap.has(col));
    for (const [col, detail] of columnDetails(table, noCol)) {
      const ref = columnName(col), content = detail.join(' ｜ ');
      emit({
        kind: 'column', action: isOld ? 'remove' : 'add', label: table.headings.get(col) || '有内容的列',
        beforeRef: isOld ? ref : '', afterRef: isOld ? '' : ref,
        before: isOld ? content : '', after: isOld ? '' : content,
      });
    }
    for (const number of table.numbers) {
      if (rowMap.has(number)) continue;
      const row = table.rows.get(number), content = rowText(row);
      const review = ambiguous.has(number);
      emit({
        kind: 'row', action: review ? 'edit' : isOld ? 'remove' : 'add',
        label: review ? '待核对 · ' + (isOld ? '基准稿' : '对照稿') + '编号缺失或重复' : '有内容的行',
        beforeRef: isOld ? String(number) : '', afterRef: isOld ? '' : String(number),
        before: isOld ? content : '', after: isOld ? '' : content,
        key: keyColumn && number > table.header ? row.get(keyColumn)?.value : undefined,
      });
    }
  }
  missing(a, cols, rows.pairs, rows.ambiguousOld, keys?.[0], true);
  missing(b, reverseCols, reverseRows, rows.ambiguousNew, keys?.[1], false);
  const movedColumns = moves(cols, a.columns.length, b.columns.length);
  const movedRows = moves(rows.pairs, a.numbers.length, b.numbers.length);
  for (const [i, j] of cols) {
    const refs = { beforeRef: columnName(i), afterRef: columnName(j) };
    if (movedColumns.has(i)) {
      emit({ kind: 'column', action: 'move', ...refs, label: '列顺序变化',
        before: a.headings.get(i) || refs.beforeRef, after: b.headings.get(j) || refs.afterRef });
    }
    if (a.hiddenColumns[i] !== b.hiddenColumns[j]) {
      emit({ kind: 'column', action: 'edit', ...refs, label: '列显隐变化',
        before: a.hiddenColumns[i] ? '隐藏' : '显示', after: b.hiddenColumns[j] ? '隐藏' : '显示' });
    }
  }
  for (const [i, j] of rows.pairs) {
    const refs = { beforeRef: String(i), afterRef: String(j), key: keys ? a.rows.get(i).get(keys[0])?.value : undefined };
    if (movedRows.has(i)) {
      emit({ kind: 'row', action: 'move', ...refs, label: '行顺序变化', before: '第 ' + i + ' 行', after: '第 ' + j + ' 行' });
    }
    if (a.hiddenRows.has(i) !== b.hiddenRows.has(j)) {
      emit({ kind: 'row', action: 'edit', ...refs, label: '行显隐变化',
        before: a.hiddenRows.has(i) ? '隐藏' : '显示', after: b.hiddenRows.has(j) ? '隐藏' : '显示' });
    }
  }
  return reverseCols;
}

function cellChanges(a, b, cols, reverseCols, pairs, keys, emit, warn) {
  for (const [i, j] of pairs) {
    const first = a.rows.get(i), second = b.rows.get(j);
    const key = keys && i > a.header ? first.get(keys[0])?.value : undefined;
    const unitChanged = heading(first.get(a.unitColumn)) !== heading(second.get(b.unitColumn));
    const totalChanged = totalLabel(first, a.headings) !== totalLabel(second, b.headings);
    const occupied = new Set(first.keys());
    for (const col of second.keys()) if (reverseCols.has(col)) occupied.add(reverseCols.get(col));
    for (const oldCol of occupied) {
      const nextCol = cols.get(oldCol);
      if (!nextCol) continue;
      const old = first.get(oldCol), next = second.get(nextCol);
      if (sameCell(old, next)) continue;
      const formula = old?.formula || next?.formula;
      const oldHeading = a.headings.get(oldCol), nextHeading = b.headings.get(nextCol);
      const label = [nextHeading || oldHeading];
      let delta = difference(decimal(old), decimal(next));
      if (delta !== undefined) {
        const amount = amountHeadings.test(nextHeading) || amountHeadings.test(oldHeading);
        const price = /单价|price/i.test(label[0]);
        const unitMismatch = unitChanged && (price || /数量|工程量|qty/i.test(label[0]));
        if ((amount && (totalChanged || oldHeading !== nextHeading)) || unitMismatch ||
            ((amount || price) && currencyMismatch(a, b))) {
          label.push('口径变化，未计算增减');
          warn('部分字段的计量单位或汇总口径不同，仅列出原值和对照值。');
          delta = undefined;
        }
      }
      if (old && next && old.type !== next.type) label.push(old.type + ' → ' + next.type);
      if (formula) {
        label.push(JSON.stringify(old?.formula) === JSON.stringify(next?.formula) ? '公式缓存变化' : '公式变化');
      }
      emit({
        kind: formula ? 'formula' : 'value', action: !old ? 'add' : !next ? 'remove' : 'edit',
        beforeRef: columnName(oldCol) + i, afterRef: columnName(nextCol) + j,
        before: display(old), after: display(next), delta,
        label: label.filter(Boolean).join(' · '), key,
      });
    }
  }
}

async function load(bytes, label) {
  if (!bytes || !Number.isSafeInteger(bytes.byteLength) || bytes.byteLength > localWorkbookLimit)
    throw Error(label + '无法比对，单份 Excel 最大为 48 MiB。');
  try {
    return await readWorkbook(bytes, { local: true });
  } catch (error) {
    if (error.message.includes('超过'))
      throw Error(label + '的工作表、文字或单元格数量超出本地比对上限，请拆分后重试。');
    throw Error(label + '无法读取，请确认工作簿完整、已解除加密且格式为 XLSX 或 XLSM。');
  }
}

function describeSheet(sheet) {
  if (!sheet) return '';
  const state = { hidden: '隐藏', veryHidden: '深度隐藏', visible: '显示' }[sheet.state] || '状态未知';
  return state + ' · ' + sheet.cells.size + ' 个有内容的单元格';
}

async function compareWorkbooks(oldBytes, newBytes, options) {
  const settings = parseOptions(options);
  const old = await load(oldBytes, '基准稿');
  const next = await load(newBytes, '对照稿');
  const sheets = [...new Set([...old.keys(), ...next.keys()])];
  // 只对双方共有的工作表比较相对顺序。单纯增删表，不把所有后续页误报为移动。
  const common = (a, b) => [...a.keys()].filter(name => b.has(name));
  const previousOrder = common(old, next), currentOrder = common(next, old);
  const oldNames = [...old.keys()], newNames = [...next.keys()];
  const warnings = new Set(), changes = [], amounts = [];
  const alignment = new Set();
  let budget = 16 * 1024 * 1024;
  let hasFormulas = false, hasHidden = false;

  for (const name of sheets) {
    const first = old.get(name), second = next.get(name);
    const warn = note => warnings.add('「' + name + '」' + note);
    function emit(change) {
      for (const text of Object.values(change)) if (text) budget -= text.length;
      if (changes.length >= 100000 || budget < 0)
        throw Error('差异明细超过 10 万条或文字量超出上限，请分表后重试。');
      changes.push({ sheet: name, ...change });
    }
    if (first?.state === 'unsupported' || second?.state === 'unsupported') {
      warn('含有图表页或无法读取的关系，本页未参与单元格比对。');
      continue;
    }
    for (const source of [first, second]) {
      if (!source) continue;
      if (source.unresolved) warn('存在未能定位起始单元格的共享公式，仅核对已保存的表达式、组号和缓存。');
      if (source.state !== 'visible' || source.hiddenRows.size || source.hiddenColumns.includes(1)) hasHidden = true;
      if (!hasFormulas) for (const cell of source.cells.values()) if (cell.formula) { hasFormulas = true; break; }
    }
    if (!first || !second || first.state !== second.state) {
      emit({
        kind: 'sheet', action: !first ? 'add' : !second ? 'remove' : 'edit',
        label: !first || !second ? name : '工作表显隐变化',
        beforeRef: first ? name : '', afterRef: second ? name : '',
        before: describeSheet(first), after: describeSheet(second),
      });
    }
    if (!first || !second) continue;
    if (previousOrder.indexOf(name) !== currentOrder.indexOf(name)) {
      emit({ kind: 'sheet', action: 'move', label: '工作表顺序变化',
        beforeRef: name, afterRef: name, before: '第 ' + (oldNames.indexOf(name) + 1) + ' 张',
        after: '第 ' + (newNames.indexOf(name) + 1) + ' 张' });
    }
    const a = indexSheet(first, settings.header), b = indexSheet(second, settings.header);
    let cols = pairedColumns(a, b, settings);
    const keys = chooseKeys(a, b, cols, settings);
    if (!keys && settings.mode === 'key') {
      cols = pairedColumns(a, b, {mode:'address'});
      warn('指定编号列缺少数据，已按单元格坐标对照。');
    }
    if (settings.header && (!a.rows.has(a.header) || !b.rows.has(b.header))) warn('指定表头行缺少内容，请核对行号。');
    if (keys) {
      const left = columnName(keys[0]), right = columnName(keys[1]);
      alignment.add('按' + (a.headings.get(keys[0]) || '编号') + '（' + (left === right ? left : left + ' → ' + right) + ' 列）');
    } else alignment.add(settings.mode === 'auto' ? '按表头及行内容自动对齐' : '按单元格坐标');
    const rows = pairedRows(a, b, cols, keys, settings, warn);
    const reverse = structuralChanges(a, b, cols, rows, keys, emit);
    cellChanges(a, b, cols, reverse, rows.pairs, keys, emit, warn);
    compareAmounts(a, b, name, amounts, warn);
  }
  if (hasFormulas) warnings.add('公式采用文件中保存的表达式和缓存值。公式未重算，缓存可能缺失或过期。');
  if (hasHidden) warnings.add('比对范围含隐藏工作表和隐藏行列，金额列求和也包含隐藏行。');
  const methods = [...alignment];
  return {
    sheets, changes, amounts, warnings: [...warnings],
    alignment: methods.length > 3 ? '各工作表分别对齐，共 ' + methods.length + ' 种方式' : methods.join('，') || '按工作表名称',
  };
}

module.exports = { compareWorkbooks };
