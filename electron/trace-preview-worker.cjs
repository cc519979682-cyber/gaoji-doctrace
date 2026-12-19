'use strict';

// Utility process worker: parses verified snapshot bytes for read-only preview.
const { renderPreview } = require('./trace-preview.cjs');

process.parentPort.on('message', async ({ data }) => {
  try {
    const bytes = Buffer.isBuffer(data.bytes) ? data.bytes : Buffer.from(data.bytes);
    const result = await renderPreview({ name: data.name, seq: data.seq, bytes });
    process.parentPort.postMessage({ data: result });
  } catch (error) {
    process.parentPort.postMessage({ error: String(error?.message || '未能读取这个历史版本') });
  }
});
