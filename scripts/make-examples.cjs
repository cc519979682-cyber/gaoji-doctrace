'use strict';
// 只创建完全虚构的演示合同。不同内容的同名文件永不覆盖。
const fs = require('node:fs/promises');
const path = require('node:path');
const { Document, Packer, Paragraph } = require('docx');
const OURS = '示例团队甲';
async function build() {
  const root = path.resolve(__dirname, '../renderer/public');
  const dir = path.join(root, 'samples');
  await fs.mkdir(dir, {recursive:true});
  if (await fs.realpath(dir) !== path.join(await fs.realpath(root), 'samples')) throw Error('样例目录指向外部');
  for (const [version, days] of [['初稿', 5], ['修订稿', 8]]) {
    const name = path.join(dir, '示例合同-' + version + '.docx');
    const doc = new Document({creator:OURS, title:'虚构示例', sections:[{children:[
      new Paragraph('示例服务合同（虚构）'),
      new Paragraph('服务方为示例团队甲，验收方为示例团队乙。'),
      new Paragraph('交付后 ' + days + ' 个工作日内完成验收。'),
      new Paragraph(version === '初稿' ? '验收记录归档。' : '双方各保留一份验收记录。'),
    ]}]});
    const buf = await Packer.toBuffer(doc);
    try { await fs.writeFile(name,buf,{flag:'wx'}); }
    catch(e) {
      if (e.code !== 'EEXIST') throw e;
      const st = await fs.lstat(name);
      if (st.isSymbolicLink() || !st.isFile()) throw Error('请使用空的本地样例目录');
    }
  }
}
build().catch(err=>{console.error(err.message);process.exitCode=1;});
