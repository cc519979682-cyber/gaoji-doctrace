'use strict';
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
if (!process.versions.electron) {
  const parent = fs.realpathSync(require('node:os').tmpdir());
  const profile = fs.mkdtempSync(path.join(parent, 'doctrace-demo-'));
  try {
    const result = require('node:child_process').spawnSync(require('electron'),
      ['--disable-background-networking','--user-data-dir='+profile,__filename],
      {stdio:'inherit',timeout:30000,windowsHide:true});
    if (result.error) throw result.error;
    assert.equal(result.status,0);
  } finally {
    if (fs.realpathSync(profile)===profile && path.dirname(profile)===parent)
      fs.rmSync(profile,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
} else {
  const { app, BrowserWindow, session } = require('electron');
  app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    const external = [];
    session.defaultSession.webRequest.onBeforeRequest(
      {urls:['https://*/*','http://*/*','ws://*/*','wss://*/*']},
      (_,reply)=>{external.push(true);reply({cancel:true});});
    const win = new BrowserWindow({ show:false, webPreferences:{
      sandbox:true, nodeIntegration:false, contextIsolation:true
    }});
    await win.loadFile(path.join(__dirname,'../demo/index.html'));
    const values = await win.webContents.executeJavaScript(`(()=>{
      const get=id=>document.getElementById(id);
      const count=()=>get('history').children.length;
      const out=[count(),get('ver').value];
      get('use').click(); get('ok').click(); out.push(count(),get('ver').value);
      get('word').click(); out.push(count(),get('ver').value);
      get('excel').click(); out.push(count());
      get('reset').click(); out.push(count(),get('ver').value);
      return out;
    })()`);
    assert.deepEqual(values,[100,'37',101,'101',100,'37',101,100,'37']);
    assert.equal(external.length,0);
    console.log('Demo: Excel, Word, V37 -> V101 and reset passed');
    app.exit(0);
  }).catch(e=>{ console.error(e); app.exit(1); });
}
