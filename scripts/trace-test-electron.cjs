'use strict';
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');

function electronFixture(profile) {
  const windows=[], children=[], handlers=new Map(), dialogs=[], errors=[];
  const area={x:0,y:0,width:1280,height:800};
  const events={};
  const app=Object.assign(new EventEmitter(),{
    isPackaged:false, commandLine:{appendSwitch(name){events.switch=name;}}, setName(){}, setAppUserModelId(){},
    setPath(_key,value){assert.equal(value,profile);},
    getPath(){return profile;},
    requestSingleInstanceLock:()=>true, whenReady:()=>Promise.resolve(),
    quit(){
      const e={prevented:false,preventDefault(){this.prevented=true;}};
      this.emit('before-quit',e);
      if(!e.prevented) events.quit=(events.quit||0)+1;
      return e;
    },
    exit(){events.forced=true;},
  });
  class BrowserWindow extends EventEmitter {
    constructor(options){
      super();
      windows.push(this);
      this.options=options;
      this.bounds=area;
      this.messages=[];
      this.webContents=Object.assign(new EventEmitter(),{
        isCrashed:()=>false,setWindowOpenHandler(){},
        send:(...args)=>{this.messages.push(args);},
      });
    }
    static getAllWindows(){return windows.filter(w=>!w.isDestroyed());}
    setMenu(){} isMinimized(){return false;} isFocused(){return !!this.focused;}
    isVisible(){return !!this.visible;} isDestroyed(){return !!this.dead;}
    flashFrame(){} setShape(){} setAlwaysOnTop(){} isAlwaysOnTop(){return true;}
    getBounds(){return this.bounds;} setBounds(v){this.bounds=v;}
    getContentSize(){return [448,510];}
    moveTop(){} focus(){this.focused=true;} blur(){this.focused=false;}
    hide(){this.visible=false;this.emit('hide');}
    showInactive(){this.visible=true;}
    show(){this.visible=true;this.emit('show');}
    close(){this.destroy();}
    destroy(){if(!this.dead){this.dead=true;this.visible=false;this.emit('closed');}}
    async loadURL(url){this.url=url;await events.load?.(this);}
  }
  const ipcMain=Object.assign(new EventEmitter(),{
    handle(name,fn){handlers.set(name,fn);}, removeHandler(name){handlers.delete(name);},
  });
  const electron={app,BrowserWindow,ipcMain,
    session:{defaultSession:{
      setPermissionRequestHandler(fn){events.permission=fn;},
      webRequest:{onBeforeRequest(filter,fn){events.urls=filter.urls;events.request=fn;}}
    }},
    nativeTheme:{shouldUseDarkColors:false},
    Menu:{buildFromTemplate:t=>t,setApplicationMenu(){}},
    protocol:{registerSchemesAsPrivileged(){},handle(){}},
    nativeImage:{createFromPath:()=>({isEmpty:()=>true})},
    Notification:{isSupported:()=>false},
    dialog:{showMessageBox(parent,options){
      dialogs.push(options);
      if(options.type==='info')return Promise.resolve({response:0});
      return events.ask(parent,options);
    }},
    screen:{
      getPrimaryDisplay:()=>({workAreaSize:area}), getDisplayNearestPoint:()=>({workArea:area}),
      getDisplayMatching:()=>({workArea:area}), getCursorScreenPoint:()=>({x:0,y:0}),
      screenToDipRect:(_,rect)=>rect,
    },
    utilityProcess:{fork(){
      const child=Object.assign(new EventEmitter(),{
        kill(){this.killed=true;}, postMessage(data){this.data=data;},
      });
      children.push(child);
      return child;
    }},
  };
  const globals={process:{platform:process.platform,pid:process.pid,argv:['electron','test'],
    env:{DOCTRACE_TEST_DIR:profile,DOCTRACE_NO_SHORTCUT:'1'},exit(){events.forced=true;}},
    console:{log(){},error:(...msg)=>errors.push(msg),warn:(...msg)=>errors.push(msg)}};
  const call=(win,channel,...args)=>handlers.get(channel)({sender:win.webContents},...args);
  return {electron,globals,app,ipcMain,windows,children,events,dialogs,errors,call};
}
module.exports={electronFixture};
