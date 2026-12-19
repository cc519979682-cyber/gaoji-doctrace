'use strict';
const {ipcRenderer}=require('electron');
ipcRenderer.on('cad:version',(_event,{name,text,tone,action})=>{
  document.body.dataset.tone=tone;
  document.getElementById('name').textContent=name;
  document.getElementById('version').textContent=text;
  document.getElementById('action').textContent=action;
});
