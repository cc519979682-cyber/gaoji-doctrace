'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');

// Word、PDF 和 Excel 报告遵循同一规则。用户在保存对话框选中过的路径也可能已经变化。
async function writeNewReport(file, data, guard) {
  guard(file);
  let handle;
  try {
    guard(await fs.realpath(path.dirname(file)));
    handle=await fs.open(file,'wx');
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    return file;
  } catch (err) {
    if (handle) {
      const ours=await handle.stat({bigint:true}).catch(()=>null);
      await handle.close().catch(()=>{});
      const current=await fs.lstat(file,{bigint:true}).catch(()=>null);
      if (ours?.ino && current?.ino===ours.ino && current.dev===ours.dev)
        await fs.unlink(file).catch(()=>{});
    }
    if (err.code==='EEXIST') throw Error('已有同名文件，未覆盖。请换一个新文件名保存。');
    if (err.code) throw Error('文件写入失败，请检查保存位置、权限和可用空间。');
    throw err;
  }
}
module.exports={writeNewReport};
