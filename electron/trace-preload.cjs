const {contextBridge,ipcRenderer,webUtils}=require('electron');
contextBridge.exposeInMainWorld('trace',{
  call:(cmd,payload)=>ipcRenderer.invoke('trace:command',cmd,payload),
  paths: files=>Array.from(files).map(f=>webUtils.getPathForFile(f)),
  listen: cb=>{
    const fn=(_,msg)=>cb(msg);
    ipcRenderer.on('trace:event',fn);
    return ()=>ipcRenderer.off('trace:event',fn);
  }
});
