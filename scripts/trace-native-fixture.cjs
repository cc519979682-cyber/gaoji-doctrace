'use strict';
// Compile test-only Windows helpers in a scratch directory. Stub the OS entry
// points before compilation, never by adding a bypass to the shipped binaries.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

function nativeFixture(root) {
  const base = fs.realpathSync.native(os.tmpdir());
  const local = fs.realpathSync.native(root);
  assert.equal(path.dirname(local), base);
  assert.match(path.basename(local), /^doctrace-[\w-]+$/);
  const src = path.resolve(__dirname, '..', 'electron');
  const csc = ['Framework64','Framework'].map(name =>
    path.join(process.env.WINDIR, 'Microsoft.NET', name, 'v4.0.30319', 'csc.exe')).find(file => fs.existsSync(file));
  assert.ok(csc, '需要 .NET Framework 4.x 编译器');
  const isolated = path.join(local, 'probe-fixture.cs');
  const source = fs.readFileSync(path.join(src,'wps-probe.cs'),'utf8');
  const first = source.indexOf('[DllImport("oleaut32.dll")]');
  const last = source.indexOf('static extern IntPtr GetForegroundWindow();') + 'static extern IntPtr GetForegroundWindow();'.length;
  assert.ok(first > 0 && last > first);
  const native = source.slice(first, last);
  assert.deepEqual([...native.matchAll(/static extern \w+ (\w+)\(/g)].map(m => m[1]),
    ['GetActiveObject','WNetGetConnection','GetForegroundWindow']);
  const safe = source.slice(0,first) + [
    'static int GetActiveObject(ref Guid id, IntPtr reserved, out object app) { app = null; return 1; }',
    'static int WNetGetConnection(string drive, StringBuilder remote, ref int length) { return 2250; }',
    'static IntPtr GetForegroundWindow() { return IntPtr.Zero; }',
  ].join('\n') + source.slice(last);
  assert.doesNotMatch(safe, /extern .*(?:GetActiveObject|WNetGetConnection|GetForegroundWindow)\(/);
  fs.writeFileSync(isolated, safe, {flag:'wx'});
  return function compile(main, name, extra = []) {
    assert.match(name, /^[\w-]+\.exe$/);
    const file = path.join(local,name);
    assert.equal(fs.existsSync(file), false);
    execFileSync(csc, ['/nologo','/target:exe','/codepage:65001','/r:System.Web.Extensions.dll',
      '/out:'+file,'/main:'+main,isolated,...extra], {cwd:local,windowsHide:true,stdio:'inherit'});
    return file;
  };
}
module.exports = {nativeFixture};
