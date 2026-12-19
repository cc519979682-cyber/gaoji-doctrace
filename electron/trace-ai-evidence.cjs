'use strict';
const path = require('node:path');
const {workbookLimit, readWorkbook, describeSheets} = require('./trace-ai-excel.cjs');

const excel = name => /\.xls[mx]$/i.test(name);
const docx = name => /\.docx$/i.test(name);
const shortText = (value, max) => value.length>max ? value.slice(0,max-1)+'…' : value;

function version(db, id) {
  return db.get('SELECT v.id,v.doc,v.seq,v.sha,v.name,o.size FROM versions v JOIN objects o ON o.sha=v.sha WHERE v.id=?',id);
}

function mail(db, id) {
  return db.get(`SELECT m.id,m.sha,m.name,m.hits,m.lastReceived,o.size,
    EXISTS(SELECT 1 FROM mail prior WHERE prior.sha=m.sha AND prior.id<m.id) AS earlierCopy
    FROM mail m JOIN objects o ON o.sha=m.sha WHERE m.id=?`,id);
}

function comparison(db, ref, current) {
  if (ref.baseVersionId != null) {
    if (ref.type !== 'mail' || !Number.isSafeInteger(ref.baseVersionId) || ref.baseVersionId<1) throw Error('请选择有效的工作稿基准版本');
    const row = version(db,ref.baseVersionId);
    if (!row) throw Error('所选的工作稿基准版本不存在');
    const sameFormat = path.extname(row.name).toLowerCase() === path.extname(current.name).toLowerCase();
    if (!sameFormat && !(excel(row.name) && excel(current.name))) throw Error('工作稿与来稿的文件格式不一致，请选择对应格式的工作稿');
    return {row,type:'version',label:'手动选择的工作稿「'+fileName(row.name)+'」 V'+row.seq};
  }
  if (ref.type === 'version') {
    const prev = db.get('SELECT id,seq FROM versions WHERE doc=? AND seq<? ORDER BY seq DESC LIMIT 1',current.doc,current.seq);
    if (!prev) return null;
    return {row:version(db,prev.id),type:'version',label:'同一工作稿上一版 V'+prev.seq};
  }
  // 保留本次核对的候选及版本号。收稿之后形成的其他版本不会自动替换基准。
  const best = JSON.parse(current.hits)[0];
  if (Number.isSafeInteger(best?.id)) {
    const row = version(db,best.id);
    if (row) return {row,type:'version',label:'本机来稿核对候选「'+fileName(row.name)+'」 V'+row.seq};
  }
  const prev = db.get('SELECT id FROM mail WHERE path=(SELECT path FROM mail WHERE id=?) AND id<? ORDER BY id DESC LIMIT 1',ref.id,ref.id);
  if (prev) return {row:mail(db,prev.id),type:'mail',label:'同一收件路径的上一次来稿（候选基准）'};
  return null;
}

function fileName(name) {
  return shortText(path.win32.basename(name).replace(/[\r\n\t]/g,' '),160);
}

function unmatched(lines, baseline) {
  const pool = new Map(), samples = [];
  for (const line of baseline) pool.set(line,(pool.get(line)||0)+1);
  let count = 0;
  for (const [i,line] of lines.entries()) {
    const remaining = pool.get(line)||0;
    if (remaining) pool.set(line,remaining-1);
    else {
      count++;
      if (samples.length<5) samples.push('第 '+(i+1)+' 段「'+shortText(line,180)+'」');
    }
  }
  return {samples,count};
}

function describeWord(current, prior) {
  if (current.binary || prior?.binary) return ['至少一份 DOCX 快照缺少可读正文，仅能核实文件级事实。'];
  const lines = current.text.split('\n').filter(Boolean);
  if (!prior) {
    return ['本机提取到 '+lines.length+' 个非空段落。以下为开头摘录。',...lines.slice(0,3).map(line=>shortText(line,180))];
  }
  const oldLines = prior.text.split('\n').filter(Boolean);
  const removed = unmatched(oldLines,lines), added = unmatched(lines,oldLines);
  const facts = ['按段落文字核对。基准独有 '+removed.count+' 段，所选稿件独有 '+added.count+' 段。'];
  if (!removed.count && !added.count) facts.push(prior.text===current.text ? '提取的文字及段落顺序相同。' : '提取的段落顺序发生变化。');
  const mediaRemoved = unmatched(prior.media||[],current.media||[]).count;
  const mediaAdded = unmatched(current.media||[],prior.media||[]).count;
  if (mediaRemoved || mediaAdded) facts.push('图片内容核对发现基准独有 '+mediaRemoved+' 个、所选稿件独有 '+mediaAdded+' 个。');
  for (const line of removed.samples) facts.push('基准独有　'+line);
  for (const line of added.samples) facts.push('所选稿件独有　'+line);
  return facts;
}

async function sheetEvidence(db, ref, current, baseline) {
  if (current.size>workbookLimit || (baseline && baseline.row.size>workbookLimit)) return ['工作簿超过本地摘录上限，本次仅提供文件级事实。'];
  // 只解析经过内容校验的历史快照；选中的原件或 NAS 无需在线。
  async function parse(reference) {
    const {bytes} = await db.resolve(reference);
    try {return await readWorkbook(bytes);}
    catch {return null;}
  }
  const selected = await parse(ref);
  if (!selected) return ['所选工作簿无法提取单元格（复杂度上限、加密或格式原因），本次仅提供文件级事实。'];
  const previous = baseline ? await parse({type:baseline.type,id:baseline.row.id}) : null;
  if (baseline && !previous) return ['基准工作簿无法提取单元格，本次只提供文件级事实。'];
  return describeSheets(previous,selected);
}

async function buildAIPreview(db, ref) {
  if (!ref || !['version','mail'].includes(ref.type) || !Number.isSafeInteger(ref.id) || ref.id<1) throw Error('请选择有效的工作稿版本或来稿');
  const isMail = ref.type==='mail';
  const current = isMail ? mail(db,ref.id) : version(db,ref.id);
  if (!current) throw Error('这条记录不存在，请刷新后再试');
  const base = comparison(db,ref,current);
  const lines = [
    (isMail?'所选来稿':'所选工作稿 V'+current.seq)+'　'+fileName(current.name),
    '文件大小　'+current.size+' 字节',
    base ? '比对基准　'+base.label : '没有可用比对基准，仅凭这份留存稿无法判断修改了什么。',
  ];
  if (isMail && (current.lastReceived!=null || current.earlierCopy)) lines.push('此前也收录过与这份来稿全部字节相同的附件。');
  if (base && base.row.sha===current.sha) {
    lines.push('本机已核验两份文件全部字节相同。');
  } else {
    if (base) lines.push('两份留存文件的字节有差异。');
    if (docx(current.name) && (!base || docx(base.row.name))) {
      lines.push(...describeWord(db.feature(current.sha),base && db.feature(base.row.sha)));
    } else if (excel(current.name) && (!base || excel(base.row.name))) {
      lines.push(...await sheetEvidence(db, ref, current, base));
    } else lines.push('本次仅有文件级事实，缺少可核对的正文或单元格明细。');
  }
  return {kind:isMail?'mail':'note',evidence:shortText(lines.join('\n'),4000)};
}

module.exports = {buildAIPreview};
