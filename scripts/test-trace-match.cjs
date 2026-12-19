// node scripts/test-trace-match.cjs — 所有 DOCX 都在内存中合成，不读写项目资料。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const JSZip = require('jszip');
const { extract, match } = require('../electron/trace-match.cjs');

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = s => '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>';
const base = '青山村排水工程修订说明\n根据现场踏勘结果，原定沟渠位置调整至道路西侧，增设两座检查井。\n本次预计增加 35.3 万元，具体数量按现场签认资料核实。';
const asText = text => ({ text, media: [] });
async function doc(text, media = [], extra = {}) {
  const zip = new JSZip();
  const body = text.split('\n').map(para).join('');
  zip.file('word/document.xml', '<w:document ' + ns + '><w:body>' + body + '</w:body></w:document>');
  media.forEach((data, i) => zip.file('word/media/image' + i + '.png', data));
  for (const [name, data] of Object.entries(extra)) zip.file('word/' + name, data);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('拆开的中文文字、表格、页眉页脚、批注及脚注。忽略已删除的修订', async () => {
  const buf = await doc('', ['a', 'b'], {
    'document.xml': '<w:document ' + ns + '><w:body><w:p><w:r><w:t>路</w:t></w:r>' +
      '<w:del><w:r><w:t>旧</w:t></w:r></w:del><w:r><w:t>面</w:t><w:tab/><w:t>A &amp; B</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc>' + para('核减 23,456.78 元') + '</w:tc></w:tr></w:tbl></w:body></w:document>',
    'header1.xml': '<w:hdr ' + ns + '>' + para('页首') + '</w:hdr>',
    'footer1.xml': '<w:ftr ' + ns + '>' + para('页尾') + '</w:ftr>',
    'footnotes.xml': '<w:footnotes ' + ns + '><w:footnote>' + para('脚注') + '</w:footnote></w:footnotes>',
    'comments.xml': '<w:comments ' + ns + '><w:comment>' + para('意见') + '</w:comment></w:comments>',
    'styles.xml': '<x>不应作为正文</x>',
  });
  const result = await extract(buf);
  assert.deepEqual(result.text.split('\n').slice(0, 2), ['路面 A & B', '核减 23,456.78 元']);
  assert.deepEqual(result.text.split('\n').slice(2).sort(), ['页首', '页尾', '脚注', '意见'].sort());
  assert.deepEqual(result.media, ['a', 'b'].map(x => createHash('sha256').update(x).digest('hex')).sort());
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('原样改名、重新打包、文件内部图片顺序变化均可匹配', async () => {
  const original = await doc(base, ['one', 'two']);
  const a = await extract(original);
  const renamed = await extract(Buffer.from(original));
  assert.equal(match(a, renamed).score, 1);
  const repacked = await extract(await doc(base, ['two', 'one'], { 'styles.xml': 'different styles' }));
  const m = match(a, repacked);
  assert.ok(m.sameText && m.sameMedia);
  assert.equal(m.score, 1);
  assert.match(m.summary, /版式/);
});

test('历史稿与来稿顺序、金额变化和相似度排序', async () => {
  const old = await extract(await doc(base));
  const next = await extract(await doc(base.replace('35.3', '87.3')));
  const bigger = asText(base.replace('35.3', '87.3').replace('道路西侧，增设两座检查井', '河道北岸，拆除老旧的混凝土渠'));
  const different = asText('年终晚会节目和座位安排\n参加人员请在活动开始前领取号码牌，按座位编号就座。');
  const m = match(old, next);
  assert.ok(!m.sameText && m.sameMedia && m.score > 0.85 && m.score < 1);
  assert.match(m.summary, /35\.3 → 87\.3/);
  assert.match(match(next, old).summary, /87\.3 → 35\.3/);
  assert.equal(match(next, old).score, m.score);
  assert.ok(m.score > match(old, bigger).score);
  assert.ok(match(old, bigger).score > 0.72);
  assert.ok(match(old, different).score < 0.2);
});

test('更换或删除图片，包含多次使用相同内容的媒体文件', async () => {
  const old = await extract(await doc(base, ['old', 'same', 'same']));
  const next = await extract(await doc(base, ['new', 'same']));
  const m = match(old, next);
  assert.ok(m.sameText && !m.sameMedia && m.score < 1 && m.score > 0.72);
  assert.match(m.summary, /图片新增 1，减少 2/);
  assert.equal(match(old, asText(base)).sameMedia, false);
});

test('空白、短文、同模板和公共标志不能单独证明是同一稿', () => {
  assert.equal(match(asText(''), asText('')).score, 0);
  assert.ok(match(asText('付款 3000 元'), asText('付款 3100 元')).score < 0.72);
  const templ = '工程款支付申请表\n编号 101\n申报金额 32000 元\n累计已付 57000 元\n请按流程审核，审批人签字后生效。';
  assert.ok(match(asText(templ), asText(templ.replace('101', '102').replace('32000', '33000').replace('57000', '58000'))).score < 0.72);
  assert.ok(match({ text: '会议通知', media: ['logo'] }, { text: '工资报表', media: ['logo'] }).score < 0.3);
  assert.ok(match({ text: '', media: ['logo'] }, { text: '', media: ['logo'] }).score < 0.72);
  assert.doesNotMatch(match(asText('增加 50 元\n增加 80 元'), asText('增加 90 元\n增加 30 元')).summary, /→/);
});

test('无效 ZIP、残缺 XML、缺少主文和极端输入会被跳过', async () => {
  await assert.rejects(extract(Buffer.from('not a document')), /无法解析/);
  await assert.rejects(extract(await new JSZip().generateAsync({ type: 'nodebuffer' })), /无法解析/);
  for (const xml of ['<w:document><w:body>', '<html/>', '<!DOCTYPE example><document><body/></document>']) {
    await assert.rejects(extract(await doc('', [], { 'document.xml': xml })), /无法解析/);
  }
  await assert.rejects(extract(await doc('A'.repeat(1000001))), /过大/);
  await assert.rejects(extract({ byteLength: 64 * 1024 * 1024 + 1 }), /过大/);
});
