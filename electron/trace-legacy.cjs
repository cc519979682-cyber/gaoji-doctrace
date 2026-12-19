'use strict';

const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// 与日常 LibreOffice 进程隔离，转换副本时关闭宏、活动内容和链接更新。
const offlineSettings = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry">' +
  ['DisableMacrosExecution','DisableActiveContent','BlockUntrustedRefererLinks'].map(name =>
    '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="' + name +
    '" oor:op="fuse"><value>true</value></prop></item>').join('') +
  ['Calc/Content/Update','Writer/Content/Update'].map(name =>
    '<item oor:path="/org.openoffice.Office.' + name +
    '"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>').join('') +
  '</oor:items>';

async function localOffice() {
  const folders = [];
  if (process.platform === 'win32') {
    const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe');
    try {
      const { stdout } = await exec(reg, ['query', 'HKLM\\SOFTWARE\\LibreOffice\\UNO\\InstallPath', '/ve'],
        { windowsHide: true, timeout: 4000 });
      const match = stdout.match(/REG_SZ\s+([a-z]:\\[^\r\n]+)/i);
      if (match) folders.push(match[1].trim());
    } catch { /* 另查标准安装位置 */ }
    for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      if (root) folders.push(path.join(root, 'LibreOffice', 'program'));
    }
  }
  for (const folder of folders) {
    const file = path.join(folder, 'soffice.com');
    if (await fs.stat(file).then(stat => stat.isFile(), () => false)) return file;
  }
  throw Error('此格式需要本机安装 LibreOffice，或先另存为 XLSX、DOCX 后比较。');
}

async function convertLegacy(bytes, ext, target) {
  if (!['.xls','.xlt','.xlsb','.doc','.dot'].includes(ext) || !['xlsx','docx'].includes(target)) {
    throw Error('格式无法转换。');
  }
  const office = await localOffice();
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'doctrace-local-'));
  try {
    const input = path.join(dir, 'input' + ext);
    const profile = path.join(dir, 'profile');
    const user = path.join(profile, 'user');
    await fs.mkdir(user, { recursive: true });
    await fs.writeFile(path.join(user, 'registrymodifications.xcu'), offlineSettings);
    await fs.writeFile(input, bytes, {flag:'wx'});
    await exec(office, ['-env:UserInstallation=' + pathToFileURL(profile).href,
      '--headless', '--norestore', '--nodefault', '--nologo', '--nofirststartwizard',
      '--convert-to', target, '--outdir', dir, input],
    { cwd: dir, windowsHide: true, timeout: 75000 });
    const out = path.join(dir, 'input.' + target);
    const stat = await fs.lstat(out);
    if (!stat.isFile() || stat.size > (target === 'xlsx' ? 48 : 512) * 1024 * 1024) {
      throw Error('转换后的文件过大。');
    }
    return await fs.readFile(out);
  } catch {
    throw Error('本机格式转换失败，请将可正常打开的副本另存为 ' + target.toUpperCase() + ' 后比对。');
  } finally {
    if (path.dirname(dir) === parent && /^doctrace-local-[a-z0-9]{6}$/i.test(path.basename(dir))) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    }
  }
}

module.exports = { convertLegacy };
