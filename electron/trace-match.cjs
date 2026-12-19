'use strict';

// 只处理内存中的 DOCX。内容接近仅用于找候选，不能证明是同一个文件或已报送。
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { crc32 } = require('node:zlib');
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');

const MiB = 1024 * 1024;
const LIMIT = '文档过大或结构过于复杂，已跳过';
const BAD = '无法解析 DOCX，请确认文件完整且未加密';
const parts = /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i;
const isMedia = /^word\/media\/.+/i;
const tooLarge = () => { throw new Error(LIMIT); };
const invalid = () => { throw new Error(BAD); };

// 图片只存摘要。除预检 ZIP 声明值外，还对实际解压流计数。
async function readPart(file, budget, media) {
  const hash = media && createHash('sha256');
  const chunks = [];
  let size = 0, crc = 0;
  for await (const chunk of Readable.wrap(file.nodeStream('nodebuffer'))) {
    size += chunk.length;
    budget.total -= chunk.length;
    if (!media) budget.xml -= chunk.length;
    if (budget.total < 0 || budget.xml < 0 || (!media && size > 12 * MiB)) tooLarge();
    if (crc32) crc = crc32(chunk, crc);
    if (media) hash.update(chunk);
    else chunks.push(chunk);
  }
  const declared = file._data?.crc32;
  if (crc32 && declared != null && crc !== (declared >>> 0)) invalid();
  if (media) return hash.digest('hex');
  const bytes = Buffer.concat(chunks, size);
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

// 使用 xmldom 事件接口，避免为带大量样式和表格的 Word 常驻整棵 DOM。
// 段内拼接拆分的文字，忽略已删除的修订和兼容性备用副本。
function readParagraphs(xml, main, out, budget) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) invalid();
  let depth = 0, skip = 0, inText = false, root = false, body = false;
  const lines = [];
  const noop = () => {};
  const handler = {
    startDocument: noop, endDocument: noop, startPrefixMapping: noop, endPrefixMapping: noop,
    comment: noop, processingInstruction: noop, startCDATA: noop, endCDATA: noop,
    startElement(_uri, tag) {
      if (++depth > 160 || --budget.nodes < 0) tooLarge();
      if (depth === 1) {
        if (root || (main && tag !== 'document')) invalid();
        root = true;
      }
      if (depth === 2 && tag === 'body') body = true;
      if (skip) return;
      if (tag === 'del' || tag === 'moveFrom' || tag === 'Fallback') skip = depth;
      else if (tag === 'p') lines.push([]);
      else if (tag === 't') inText = true;
      else if (lines.length && (tag === 'tab' || tag === 'br' || tag === 'cr')) lines.at(-1).push(' ');
    },
    characters(s, start, count) {
      if (!skip && inText && lines.length) lines.at(-1).push(s.slice(start, start + count));
    },
    endElement(_uri, tag) {
      if (skip) {
        if (depth === skip) skip = 0;
      } else if (tag === 't') inText = false;
      else if (tag === 'p') {
        const line = lines.pop().join('').trim().replace(/\s+/gu, ' ');
        if (line) {
          budget.text -= line.length + 1;
          if (budget.text < 0 || out.length >= 50000) tooLarge();
          out.push(line);
        }
      }
      depth--;
    },
  };
  // xmldom 将回调里的异常交回 errorHandler，保留超限原因。
  const onError = message => { if (message.includes(LIMIT)) tooLarge(); invalid(); };
  new DOMParser({ domBuilder: handler, errorHandler: onError }).parseFromString(xml, 'application/xml');
  if (!root || depth || (main && !body)) invalid();
}

async function extract(buffer) {
  if (!buffer || !Number.isSafeInteger(buffer.byteLength)) invalid();
  if (buffer.byteLength > 64 * MiB) tooLarge();
  try {
    const zip = await JSZip.loadAsync(buffer);
    const files = Object.values(zip.files);
    const main = zip.file('word/document.xml');
    if (!main) invalid();
    if (files.length > 4096) tooLarge();
    const budget = { total: 128 * MiB, xml: 20 * MiB, text: 1000000, nodes: 500000 };
    const lines = [], media = [];
    const selected = files.filter(f => f !== main && !f.dir && (parts.test(f.name) || isMedia.test(f.name)));
    // 主文在前，其他部件按名称排序，不受另存时 ZIP 条目顺序影响。
    const order = new Intl.Collator('en', { numeric: true });
    selected.sort((a, b) => order.compare(a.name, b.name));
    for (const file of [main, ...selected]) {
      const image = isMedia.test(file.name);
      const size = file._data?.uncompressedSize;
      if (size > budget.total || (!image && size > Math.min(12 * MiB, budget.xml))) tooLarge();
      const content = await readPart(file, budget, image);
      if (image) media.push(content);
      else readParagraphs(content, file.name === 'word/document.xml', lines, budget);
    }
    return { text: lines.join('\n'), media: media.sort() };
  } catch (err) {
    if (err.message === LIMIT) throw err;
    invalid();
  }
}

function counts(values, start = 0) {
  const map = new Map();
  for (let i = start; i < values.length; i++) {
    const item = values[i];
    map.set(item, (map.get(item) || 0) + 1);
  }
  return map;
}

// 保留重复数，例如两份插图中只少了一份。返回 left 中未配对的内容。
function unmatched(left, right) {
  // Consume matching prefixes in order, preserving multiplicity for the remaining lines.
  let start = 0;
  while (start < left.length && left[start] === right[start]) start++;
  if (start === left.length) return [];
  if (start === right.length) return left.slice(start);
  const pool = counts(right, start), missing = [];
  for (let i=start; i<left.length; i++) {
    const t = left[i];
    const n = pool.get(t) || 0;
    if (n) pool.set(t, n-1);
    else missing.push(t);
  }
  return missing;
}

const numbers = /[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[%％]?/g;
const digitList = s => s.match(numbers) || [];
const skeleton = s => s.replace(numbers, '#');

// 只在上下文能唯一对齐时显示“旧数 → 新数”，防止把增删的两行误配。
function numberHint(oldLines, newLines) {
  if (!oldLines.length || !newLines.length) return '';
  const oldByKey = new Map();
  for (const line of oldLines) {
    const key = skeleton(line);
    if (key !== line) oldByKey.set(key, oldByKey.has(key) ? null : line);
  }
  if (!oldByKey.size) return '';
  const keys = newLines.map(skeleton), newKeys = counts(keys);
  for (let n = 0; n < newLines.length; n++) {
    const key = keys[n];
    const old = oldByKey.get(key);
    if (!old || newKeys.get(key) !== 1) continue;
    const a = digitList(old), b = digitList(newLines[n]);
    if (a.length !== b.length) continue;
    const i = a.findIndex((num, j) => num !== b[j]);
    if (i >= 0 && Math.max(a[i].length, b[i].length) <= 18) return '数字 ' + a[i] + ' → ' + b[i];
  }
  return '';
}

// Two BMP characters fit losslessly in a signed 32-bit key. For supplementary
// code points retain the original text so mixed-language documents still intersect.
const pairKey = (s,i) => (s.charCodeAt(i) << 16) | s.charCodeAt(i+1);
function grams(chars, width) {
  const set = new Set();
  const plain = typeof chars === 'string';
  if (plain && width === 2) {
    for (let i=0; i<chars.length-1; i++) set.add(pairKey(chars,i));
    return set;
  }
  for (let i = 0; i <= chars.length - width; i++) {
    const part = chars.slice(i, i + width);
    const value = plain ? part : part.join('');
    set.add(value.length === 2 ? pairKey(value,0) : value);
  }
  return set;
}

function content(doc) {
  const text = doc.text || '';
  const clean = text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  // 大文档等距取样，保留首尾段，控制每次候选匹配的内存。
  const slice = 1024, max = 64 * slice;
  let sample = clean;
  if (clean.length > max) {
    sample = '';
    for (let i = 0; i < 64; i++) {
      const start = Math.floor(i * (clean.length - slice) / 63);
      sample += clean.slice(start, start + slice);
    }
  }
  const media = doc.media || [];
  return { text, media, sample, length: sample.length, nums: digitList(sample) };
}

function profile(doc) {
  const {sample, ...data} = content(doc);
  const chars = /[\uD800-\uDBFF]/.test(sample) ? Array.from(sample) : sample;
  const pairs = grams(chars, 2), quads = grams(chars, 4);
  return {
    ...data, length: chars.length, pairs, quads,
    pairCount: pairs.size, quadCount: quads.size, shape: skeleton(sample),
  };
}

function sharedPictures(a, b) {
  if (!a.media.length || !b.media.length) return 0;
  const old = a.images ??= counts(a.media), next = b.images ??= counts(b.media);
  let shared = 0;
  for (const [key, n] of old) shared += Math.min(n, next.get(key) || 0);
  return shared;
}

function sharedCount(a,b) {
  if (a.size > b.size) return sharedCount(b,a);
  let n=0;
  for (const item of a) if (b.has(item)) n++;
  return n;
}

// Scoring and reporting share exactly the same evidence. Text-line differences
// and number hints are only needed for versions that actually reach the UI.
function comparison(old, next, pairs, quads, minScore) {
  const sameText = old.text === next.text;
  const pictures = old.media.length + next.media.length;
  const minLength = Math.min(old.length, next.length);
  const dice2 = pairs ? 2*pairs/(old.pairCount+next.pairCount) : 0;
  const dice4 = quads ? 2*quads/(old.quadCount+next.quadCount) : 0;
  let similarity = sameText && old.length ? 1 : 0.58*dice2 + 0.42*dice4;
  if (!sameText && old.shape === next.shape && minLength >= 16 && unmatched(old.nums,next.nums).length===1)
    similarity += (1-similarity)*0.48;
  // At 27% text similarity even perfect media yield at most .27*.69+.31 = .4963.
  if (minLength && minScore >= 0.5 && similarity < 0.27) return null;
  const shared = sharedPictures(old, next);
  const sameMedia = pictures === 2 * shared;
  const weight = !pictures ? 0 : shared >= 3 ? 0.31 : shared ? shared * 0.055 : 0.1;
  let score = similarity * (1 - weight) + (pictures ? weight * 2 * shared / pictures : 0);
  if (!minLength) {
    // 无正文的单张图片可能只是同一个模板，不能作为强关联依据。
    score = shared && !old.length && !next.length ? 2 * shared / pictures * (shared >= 3 ? 0.88 : 0.48) : 0;
  } else if (score >= minScore && shared < 3 && minLength < 240 && !(sameText && sameMedia)) {
    const fields = Math.min(old.nums.length, next.nums.length);
    const stable = fields >= 3 && (old.nums.length - unmatched(old.nums, next.nums).length) / fields;
    // 压缩弱证据的高分区间而非截平，以免多个短稿都被排成相同分数。
    if (minLength < 12) score = Math.min(score, 0.30 + score * 0.19);
    else if ((minLength < 24 && !sameText) || (fields >= 3 && stable < 0.4)) {
      score = Math.min(score, 0.27 + score * 0.44);
    }
  }
  if ((!sameText || !sameMedia) && score > 0.98) score = 0.98 + (score - 0.98) / 2;
  if (score < minScore) return null;
  let details;
  return {score:Math.max(0, Math.min(1, score)), sameText, sameMedia,
    summary:()=>details ??= summarize(old,next,sameText,sameMedia,shared,pictures)};
}

function describeChanges(a,b) {
  // Comparing a known predecessor needs only the explanation, never a ranking.
  const old=content(a), next=content(b);
  const shared=sharedPictures(old,next), pictures=old.media.length+next.media.length;
  return summarize(old,next,old.text===next.text,shared*2===pictures,shared,pictures);
}

function summarize(old,next,sameText,sameMedia,shared,pictures) {
  const details = [];
  if (sameText) details.push(old.text ? '提取文字相同' : '未提取到文字');
  else {
    const before=old.lines ??= old.text.split('\n').filter(Boolean);
    const after=next.lines ??= next.text.split('\n').filter(Boolean);
    const removed=unmatched(before,after), inserted=unmatched(after,before);
    const hint = numberHint(removed, inserted);
    if (hint) details.push(hint);
    else if (old.nums.length !== next.nums.length || unmatched(old.nums, next.nums).length) details.push('数字有变化');
    if (removed.length || inserted.length) details.push('旧稿独有 ' + removed.length + ' 段，来稿独有 ' + inserted.length + ' 段');
    else details.push('段落顺序有变化');
  }
  if (pictures) details.push(sameMedia ? '图片一致' : '图片新增 ' + (next.media.length-shared) + '，减少 ' + (old.media.length-shared));
  if (sameText && sameMedia && (pictures || old.length)) details.push('请核对版式');
  if (!old.length && !next.length && !pictures) details.push('无可比内容');

  return details.join(' · ');
}

function direct(old,next,minScore=0) {
  return comparison(old,next,sharedCount(old.pairs,next.pairs),sharedCount(old.quads,next.quads),minScore);
}

function match(a,b) {
  const result=direct(profile(a),profile(b));
  return {...result,summary:result.summary()};
}

// Each distinct 2- or 4-character sequence contributes one vote per version
// fingerprint. Singletons use the document number directly to save heap.
function post(index, grams, id) {
  for (const g of grams) {
    const list=index.get(g);
    if (list===undefined) index.set(g,id);
    else if (typeof list==='number') index.set(g,[list,id]);
    else list.push(id);
  }
}

function tally(index, grams, count) {
  const scores=new Uint32Array(count);
  for (const g of grams) {
    const list=index.get(g);
    if (typeof list==='number') scores[list]++;
    else if (list) for (let i=0;i<list.length;i++) scores[list[i]]++;
  }
  return scores;
}

// Immutable, text-bearing objects are identified by SHA. The caller always
// gets the current version membership from SQLite. Never evict an input or
// approximate a score when the budget fills: fall back to the direct formula.
class WordIndex {
  constructor(budget=600000) {
    this.entries=new Map();
    this.pairs=new Map();
    this.quads=new Map();
    this.budget=budget;
  }
  query(doc, read, minScore=0) {
    const next=profile(doc), count=this.entries.size;
    const pairs=tally(this.pairs,next.pairs,count), quads=tally(this.quads,next.quads,count);
    return sha=>{
      const cached=this.entries.get(sha);
      if (cached && cached.id<count) return comparison(cached,next,pairs[cached.id],quads[cached.id],minScore);
      const feature=read(sha);
      if (feature.binary) return null;
      const old=profile(feature);
      const cost=old.pairCount+old.quadCount+Math.ceil(old.text.length/4)+old.media.length*8+1;
      if (!cached && cost<=this.budget && this.entries.size<4096) {
        const {pairs,quads,...entry}=old;
        entry.id=this.entries.size;
        this.budget-=cost;
        this.entries.set(sha,entry);
        post(this.pairs,pairs,entry.id);
        post(this.quads,quads,entry.id);
      }
      return direct(old,next,minScore);
    };
  }
}

module.exports = { extract, match, describeChanges, WordIndex };
