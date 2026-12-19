'use strict';

// Compiles electron/wps-probe.cs into electron/wps-probe.exe using Windows .NET Framework csc.exe.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'electron', 'wps-probe.cs');
const out = path.join(root, 'electron', 'wps-probe.exe');
const saver = path.join(root, 'electron', 'wps-save.exe');
const restore = path.join(root, 'electron', 'history-restore.exe');

if (process.platform !== 'win32') {
  console.log('wps-probe.exe 仅在 Windows 构建，已跳过');
  process.exit(0);
}

const winDir = process.env.WINDIR || 'C:\\Windows';
const csc = [
  path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
].find(p => fs.existsSync(p));

if (!csc) {
  throw new Error('找不到 .NET Framework 4.x 编译器 csc.exe，无法构建 wps-probe.exe');
}

const flags = [
  '/nologo',
  '/target:winexe',
  '/codepage:65001',
  '/optimize+',
  '/r:System.Web.Extensions.dll',
];
// The background probe is compiled without the Save entry point.
execFileSync(csc, [...flags, '/out:' + out, src], { stdio: 'inherit' });
execFileSync(csc, [...flags, '/out:' + saver, '/main:SaveProgram', src,
  path.join(root, 'electron', 'wps-save.cs')], { stdio: 'inherit' });

execFileSync(csc, [...flags, '/out:' + restore, '/main:HistoryRestore', src,
  path.join(root, 'electron', 'history-restore.cs')], { stdio: 'inherit' });
console.log('history-restore.exe 已编译  (' + fs.statSync(restore).size + ' bytes)');
if (!fs.existsSync(out)) throw new Error('wps-probe.exe 未生成');
console.log('wps-probe.exe  已编译  (' + fs.statSync(out).size + ' bytes)');
console.log('wps-save.exe   已编译  (' + fs.statSync(saver).size + ' bytes)');
