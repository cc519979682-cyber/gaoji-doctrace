'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const {TraceStore} = require('../electron/trace-store.cjs');
const {buildAIPreview} = require('../electron/trace-ai-evidence.cjs');
const {readWorkbook} = require('../electron/trace-ai-excel.cjs');

async function fixture(t) {
  const parent = require('node:os').tmpdir();
  const dir = await fs.mkdtemp(path.join(parent,'ai-evidence-'));
  const db = new TraceStore(path.join(dir,'vault'));
  t.after(async()=>{
    db.close();
    assert.equal(path.dirname(dir),parent);
    assert.match(path.basename(dir),/^ai-evidence-[a-z\d]+$/i);
    await fs.rm(dir,{recursive:true,force:true});
  });
  async function record(name,bytes,type='version') {
    const source = path.join(dir,name);
    await fs.writeFile(source,bytes);
    const input = await db.read(source,{allowOpaque:true});
    const {id} = type==='mail' ? await db.receive(input,true) : db.record(input);
    return {type,id};
  }
  return {db,record,dir};
}

async function word(lines) {
  const zip = new JSZip();
  const body = lines.map(line=>'<w:p><w:r><w:t>'+line+'</w:t></w:r></w:p>').join('');
  zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+body+'</w:body></w:document>');
  return zip.generateAsync({type:'nodebuffer'});
}

async function workbook(value='85', expression='B2+7', extra='') {
  const z = new JSZip();
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  z.file('xl/workbook.xml','<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="清单" r:id="r1"/><sheet name="私密表" state="hidden" r:id="r2"/></sheets></workbook>');
  const link=(id,type,target)=>'<Relationship Id="'+id+'" Type="'+rel+'/'+type+'" Target="'+target+'"/>';
  z.file('xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+link('r1','worksheet','/xl/worksheets/price.xml')+link('r2','worksheet','worksheets/private.xml')+link('r3','sharedStrings','strings.xml')+'</Relationships>');
  z.file('xl/strings.xml','<sst xmlns="'+ns+'"><si><r><t>工程</t></r><r><t>量</t></r><rPh><t>读音无关</t></rPh></si></sst>');
  const sheet=(body)=>'<worksheet xmlns="'+ns+'"><cols><col min="5" max="5" hidden="1"/></cols><sheetData>'+body+'</sheetData></worksheet>';
  z.file('xl/worksheets/price.xml',sheet('<row r="1"><c t="s" r="A1"><v>0</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>单价</t></is></c><c r="B2"><v>'+value+'</v></c><c r="C2"><f>'+expression+'</f><v>100</v></c><c r="E2" t="inlineStr"><is><t>隐藏列</t></is></c></row><row r="3" hidden="1"><c r="A3" t="inlineStr"><is><t>隐藏行</t></is></c></row>'+extra));
  z.file('xl/worksheets/private.xml',sheet('<row><c r="A1" t="inlineStr"><is><t>隐藏表</t></is></c></row>'));
  return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

test('DOCX 只摘录相邻版本独有段落，排除内部备注、路径及其他工作稿',async t=>{
  const {db,record,dir}=await fixture(t);
  const name='项目说明.docx';
  await record(name,await word(['多个版本之前的初稿']));
  await record(name,await word(['相同段落','单价暂为 85 元。','重复','重复']));
  const current=await record(name,await word(['相同段落','单价暂为 92 元。','重复']));
  await record('无关工作稿.docx',await word(['不应传出']));
  db.note(current.id,'未公开备注');
  await fs.unlink(path.join(dir,name));
  const {kind,evidence}=await buildAIPreview(db,current);
  assert.equal(kind,'note');
  assert.match(evidence,/工作稿 V3/);
  assert.match(evidence,/上一版 V2/);
  assert.match(evidence,/基准独有 2 段，所选稿件独有 1 段/);
  assert.match(evidence,/85 元/);
  assert.match(evidence,/92 元/);
  assert.doesNotMatch(evidence,/相同段落|多个版本之前|未公开备注|不应传出|ai-evidence-|[a-f0-9]{64}/);
});

test('初稿与精确来稿、无基准的其他格式分别陈述可验证事实',async t=>{
  const {db,record}=await fixture(t);
  const data=await word(['主题','正文']);
  const first=await record('申报说明.docx',data);
  assert.match((await buildAIPreview(db,first)).evidence,/没有可用比对基准[\s\S]+主题/);
  const incoming=await record('转发.docx',data,'mail');
  const preview=await buildAIPreview(db,incoming);
  assert.equal(preview.kind,'mail');
  assert.match(preview.evidence,/申报说明.docx」 V1[\s\S]+全部字节相同/);
  assert.doesNotMatch(preview.evidence,/主题|[a-f0-9]{64}/);
  const pdf=await record('图纸.pdf','opaque','mail');
  assert.match((await buildAIPreview(db,pdf)).evidence,/文件级事实/);
  for(const ref of [null,{type:'mail',id:-1},{type:'unknown',id:1},{type:'mail',id:999}]) await assert.rejects(buildAIPreview(db,ref));
});

test('XLSX 及 XLSM 从留存副本核对值和公式并排除隐藏资料',async t=>{
  const {db,record,dir}=await fixture(t);
  for (const suffix of ['xlsx','xlsm']) {
    const name='计价.'+suffix;
    const before=await record(name,await workbook());
    const sample=(await buildAIPreview(db,before)).evidence;
    assert.match(sample,/清单!A1.*工程量/);
    assert.doesNotMatch(sample,/私密表|隐藏行|隐藏列|隐藏表|读音无关/);
    const after=await record(name,await workbook('92','B2+8'));
    await fs.unlink(path.join(dir,name));
    const {evidence}=await buildAIPreview(db,after);
    assert.match(evidence,/2 处不同/);
    assert.match(evidence,/清单!B2.*85.*92/);
    assert.match(evidence,/清单!C2.*=B2\+7.*=B2\+8/);
    assert.doesNotMatch(evidence,/清单!A1|清单!A2|私密表|隐藏行|隐藏列|隐藏表/);
  }
});

test('同一路径的先前来稿可供核对，同名的其他工作稿不能自动作为基准',async t=>{
  const {db,record,dir}=await fixture(t);
  await fs.mkdir(path.join(dir,'另外的文件夹'));
  await record(path.join('另外的文件夹','计量.xlsx'),await workbook('1'));
  const first=await record('计量.xlsx',await workbook('75'),'mail');
  assert.match((await buildAIPreview(db,first)).evidence,/没有可用比对基准/);
  const next=await record('计量.xlsx',await workbook('76'),'mail');
  const {evidence}=await buildAIPreview(db,next);
  assert.match(evidence,/同一收件路径的上一次来稿/);
  assert.match(evidence,/清单!B2.*75.*76/);
  assert.doesNotMatch(evidence,/另外的文件夹/);
  await record('计量.xlsx',await workbook('76'),'mail');
  assert.match((await buildAIPreview(db,next)).evidence,/此前也收录过/);
});

test('工作稿和来稿可手动选基准，自动无命中时也能比较改名的 Excel',async t=>{
  const {db,record}=await fixture(t);
  const work=await record('合同单价.xlsm',await workbook('85.00'));
  const ref=await record('同事转发附件.xlsx',await workbook('92'),'mail');
  assert.match((await buildAIPreview(db,ref)).evidence,/没有可用比对基准/);
  const selected={...ref,baseVersionId:work.id};
  const {evidence}=await buildAIPreview(db,selected);
  assert.match(evidence,/手动选择的工作稿「合同单价.xlsm」 V1/);
  assert.match(evidence,/清单!B2.*85.00.*92/);
  await record('当前工作稿.xlsx',await workbook('92'));
  await db.recheck(ref.id);
  assert.match((await buildAIPreview(db,ref)).evidence,/全部字节相同/);
  assert.match((await buildAIPreview(db,selected)).evidence,/1 处不同/);
  const same=await record('同价来稿.xlsx',await workbook('8.5E1'),'mail');
  assert.match((await buildAIPreview(db,{...same,baseVersionId:work.id})).evidence,/0 处不同/);
  const doc=await record('其他格式.docx',await word(['测试']));
  await assert.rejects(buildAIPreview(db,{...ref,baseVersionId:doc.id}),/格式不一致/);
  for (const invalid of [0, -1, '1', 99999]) await assert.rejects(buildAIPreview(db,{...ref,baseVersionId:invalid}),/基准版本/);
});

test('限制摘录大小，复杂工作簿降级，副本损坏时停止',async t=>{
  const {db,record}=await fixture(t);
  const long=Array.from({length:20},(_,i)=>'行'+i+'数'.repeat(2100));
  const ref=await record('长段落.docx',await word(long));
  const {evidence}=await buildAIPreview(db,ref);
  assert.ok(evidence.length<=4000);
  assert.doesNotMatch(evidence,/行19/);
  const broken=await record('缺少部件.xlsx','not zip');
  assert.match((await buildAIPreview(db,broken)).evidence,/无法提取单元格/);
  await fs.writeFile(db.snapshot(broken).path,'damaged');
  await assert.rejects(buildAIPreview(db,broken),/校验/);
  const z=await JSZip.loadAsync(await workbook());
  const sheet='xl/worksheets/price.xml';
  z.file(sheet,'<!DOCTYPE worksheet>'+await z.file(sheet).async('string'));
  await assert.rejects(readWorkbook(await z.generateAsync({type:'nodebuffer'})),/无法读取/);
});
