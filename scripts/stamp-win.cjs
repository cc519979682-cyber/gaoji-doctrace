'use strict';

// Run after electron-builder --win dir, before signing or archiving the app.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');
const pkg = require('../package.json');

const name = pkg.productName || pkg.name;
const fileName = name + '.exe';
const target = path.resolve(__dirname, '..',pkg.build.directories.output,'win-unpacked', fileName);
const ico = path.resolve(__dirname, '../build/trace.ico');
const parts = pkg.version.split(/[+-]/, 1)[0].split('.').map(Number);
if (parts.length !== 3 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 65535)) {
  throw new Error('Windows 版本号超出范围 ' + pkg.version);
}

const fields = {
  ProductName: name,
  FileDescription: name,
  FileVersion: pkg.version,
  ProductVersion: pkg.version,
  InternalName: pkg.name,
  OriginalFilename: fileName,
  CompanyName: (typeof pkg.author === 'string' ? pkg.author : pkg.author?.name) || name,
  LegalCopyright: pkg.build?.copyright || '',
  Comments: pkg.description || '',
};

// Preserve unrelated resources and their languages, including the manifest.
const icons = Data.IconFile.from(fs.readFileSync(ico)).icons.map(item => item.data);
const exe = NtExecutable.from(fs.readFileSync(target));
const resources = NtExecutableResource.from(exe);
const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
const versions = Resource.VersionInfo.fromEntries(resources.entries);
if (!icons.length || !groups.length || !versions.length) throw new Error('缺少应用图标或版本资源');
for (const group of groups) {
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
}
for (const info of versions) {
  const languages = info.getAllLanguagesForStringValues();
  if (!languages.length) throw new Error('缺少 Windows 版本语言表');
  for (const lang of languages) {
    info.setFileVersion(...parts, 0, lang.lang);
    info.setProductVersion(...parts, 0, lang.lang);
    info.setStringValues(lang, fields);
  }
  info.outputToResourceEntries(resources.entries);
}
resources.outputResource(exe);

// Validate a separate file before replacing the unpacked binary. The default
// parser refuses an already signed executable rather than dropping its signature.
const work = path.resolve(__dirname, '../work');
fs.mkdirSync(work, { recursive: true });
const temp = path.join(work, 'stamp-' + randomUUID() + '.tmp');
// Windows can briefly hold a lock on a newly built or just closed executable.
function retryLocked(action) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try { return action(); }
    catch (err) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(wait, 0, 0, 150);
    }
  }
}
try {
  fs.writeFileSync(temp, Buffer.from(exe.generate()), { flag: 'wx' });
  const { entries } = NtExecutableResource.from(NtExecutable.from(fs.readFileSync(temp)));
  const stamped = Resource.VersionInfo.fromEntries(entries);
  const stampedGroups = Resource.IconGroupEntry.fromEntries(entries);
  if (stamped.length !== versions.length || stampedGroups.length !== groups.length) {
    throw new Error('Windows 资源数量异常');
  }
  for (const v of stamped) {
    for (const lang of v.getAllLanguagesForStringValues()) {
      const values = v.getStringValues(lang);
      if (Object.keys(fields).some(key => fields[key] !== values[key])) throw new Error('版本信息校验失败');
    }
  }
  for (const group of stampedGroups) {
    const images = group.getIconItemsFromEntries(entries);
    // The one-byte dimensions in RT_GROUP_ICON encode 256 pixels as zero.
    if (images.length !== icons.length || images.some((img, i) =>
      (img.width || 256) !== icons[i].width || (img.height || 256) !== icons[i].height ||
      (icons[i].isRaw() && (!img.isRaw() || !Buffer.from(img.bin).equals(Buffer.from(icons[i].bin)))))) {
      throw new Error('应用图标校验失败');
    }
  }
  retryLocked(() => fs.renameSync(temp, target));
  console.log(fileName + '  v' + pkg.version + '  已验证 ' + icons.length + ' 个图标尺寸和 Windows 产品信息');
} finally {
  if (fs.existsSync(temp)) retryLocked(() => fs.unlinkSync(temp));
}
