'use strict';
const path=require('node:path');

// Electron's kill() requests termination. Only "exit" releases the native child
// handle. Keep even a recently dismissed window's worker until that callback.
function createWorkers(utilityProcess) {
  const live=new Map();
  let closing=false;
  function fork(script,serviceName) {
    if(closing)throw Error('稿迹正在退出。');
    const child=utilityProcess.fork(path.join(__dirname,script),[],{serviceName});
    const done=new Promise(resolve=>child.once('exit',()=>{
      live.delete(child);
      // Leave Electron's native exit callback before tearing down the app.
      setImmediate(resolve);
    }));
    live.set(child,{done,stopping:false});
    return child;
  }
  function stop(child) {
    const job=live.get(child);
    if(!job||job.stopping)return;
    job.stopping=true;
    function terminate() {
      if(!live.has(child))return;
      try {return child.kill();}
      catch(err) {console.warn('无法结束稿迹后台任务',err);return false;}
    }
    if(terminate()===false && !child.pid)child.once('spawn',terminate);
  }
  function close() {
    closing=true;
    const pending=Array.from(live.values(),job=>job.done);
    for(const child of live.keys())stop(child);
    return Promise.all(pending);
  }
  return {fork,stop,close};
}
module.exports={createWorkers};
