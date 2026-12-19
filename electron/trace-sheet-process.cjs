'use strict';

const { compareWorkbooks } = require('./trace-sheet-diff.cjs');
const { makeReport } = require('./trace-sheet-report.cjs');

let pair;
let report;

async function handle({ command, input, options }) {
  if (input) pair = input;
  if (command === 'export') {
    if (!report) throw Error('请先完成比对。');
    return makeReport(report.names, report.result);
  }
  if (command !== 'compare' || !pair) throw Error('请重新选择两份工作簿。');
  const [base, next] = options.reverse ? [pair[1], pair[0]] : pair;
  const result = await compareWorkbooks(Buffer.from(base.data), Buffer.from(next.data), options);
  if (base.converted || next.converted) {
    result.warnings.push('旧格式经本机 LibreOffice 转换，公式和缓存值可能变化，请对照原件复核。');
  }
  report = { names: [base.name, next.name], result };
  return result;
}

process.parentPort.on('message', async ({ data }) => {
  try {
    const value = await handle(data);
    process.parentPort.postMessage({ value });
  } catch (error) {
    process.parentPort.postMessage({ error: error.message || '比对未完成，请检查文件。' });
  }
});
