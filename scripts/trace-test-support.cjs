'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');

async function scratch(t, dispose = () => {}) {
  const parent = await fs.promises.realpath(os.tmpdir());
  const dir = await fs.promises.mkdtemp(path.join(parent, 'doctrace-case-'));
  t.after(async () => {
    await dispose();
    assert.equal(path.dirname(await fs.promises.realpath(dir)), parent);
    assert.match(path.basename(dir), /^doctrace-case-[a-z0-9]+$/i);
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });
  return dir;
}

// Run the actual CommonJS entry point with its own Electron events, IPC and
// application profile. No global module-cache replacement or live Electron.
function loadIsolated(name, imports, globals = {}) {
  const file = path.resolve(__dirname, '../electron', name);
  const realRequire = createRequire(file);
  const module = {exports:{}};
  const load = id => {
    if (Object.hasOwn(imports,id)) return imports[id];
    assert.notEqual(id,'electron','必须提供模拟的 Electron 对象');
    return realRequire(id);
  };
  load.resolve = realRequire.resolve;
  const scope = {require:load, module, exports:module.exports, __dirname:path.dirname(file),
    __filename:file, global:{}, ...globals};
  compileFunction(fs.readFileSync(file,'utf8'),Object.keys(scope), {filename:file})(...Object.values(scope));
  return module.exports;
}
// Windows may temporarily lock a newly created fixture while a junction is made.
// Retry only that setup operation. All assertions still run against a real link.
async function fixtureLink(target,link,type) {
  for (let attempt=0; ; attempt++) {
    try {
      await fs.promises.symlink(target,link,type);
      break;
    } catch (err) {
      if (process.platform!=='win32' || err.code!=='EBUSY' || attempt>=5) throw err;
      await new Promise(resolve=>setTimeout(resolve,80*(attempt+1)));
    }
  }
  assert.ok((await fs.promises.lstat(link)).isSymbolicLink());
  assert.equal(await fs.promises.realpath(link),await fs.promises.realpath(target));
}
module.exports = {scratch,loadIsolated,fixtureLink};
