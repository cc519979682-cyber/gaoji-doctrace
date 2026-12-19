'use strict';

const { app, BrowserWindow, ipcMain, globalShortcut, screen, dialog, shell, Notification } = require('electron');
const path = require('node:path');
const { createWpsMonitor, searchActiveDocs, activeDoc, loadDocHistory, resolveBadge, resolveProbe } = require('./trace-wps.cjs');
const { localPair, family } = require('./trace-local.cjs');
const { openSheetWindow } = require('./trace-sheet-window.cjs');
const { previewFamily } = require('./trace-preview.cjs');
const { localWorkbookLimit } = require('./trace-ai-excel.cjs');
const { createWpsOpener } = require('./trace-wps-open.cjs');
const { createCadTracker } = require('./trace-cad.cjs');
const { saveTarget } = require('./trace-quick-save.cjs');

const SHORTCUT = 'Ctrl+Alt+H';
const PILL_W = 270;
const PILL_H = 50;
const PANE_W = 448;
const PANE_H = 510;
const nativeShape = process.platform === 'win32';
// On Windows the 'floating' level is placed below the taskbar. It can
// end up behind a maximized WPS window. Use the native popup level and
// keep the bounds strictly inside the display work area.
const overlayLevel = nativeShape ? 'pop-up-menu' : 'floating';

// A layered transparent window can appear above WPS while Windows sends the
// click to the workbook underneath it. Clip an opaque native window to the
// visible control so both the drawing and hit region use the same pixels.
function roundWindow(win, x, y, width, height, radius) {
  if(!nativeShape || !win || win.isDestroyed())return;
  const rects=[{x,y:y+radius,width,height:height-radius*2}].filter(r=>r.height>0);
  for(let i=0;i<radius;i++) {
    const dx=Math.round(radius-Math.sqrt(radius*radius-(radius-i-.5)**2));
    for(const row of [y+i,y+height-1-i])rects.push({x:x+dx,y:row,width:width-2*dx,height:1});
  }
  win.setShape(rects.sort((a,b)=>a.y-b.y));
}

function toDipRect(raw) {
  if (!raw || typeof raw.width !== 'number' || typeof raw.height !== 'number') return null;
  if (raw.width <= 0 || raw.height <= 0) return null;
  try {
    return screen.screenToDipRect(null, {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: Math.round(raw.width),
      height: Math.round(raw.height),
    });
  } catch {
    return {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: Math.round(raw.width),
      height: Math.round(raw.height),
    };
  }
}

function clamp(v, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(v, max));
}

function pillBoundsFor(rawRect) {
  const dip = toDipRect(rawRect);
  if (!dip || dip.width < 360 || dip.height < 220) return null;
  const display = screen.getDisplayMatching(dip);
  const wa = display.workArea;
  const rawX = dip.x + dip.width - PILL_W - 40;
  const rawY = dip.y + dip.height - PILL_H - 46;
  return {
    x: clamp(Math.round(rawX), wa.x + 8, wa.x + wa.width - PILL_W - 8),
    y: clamp(Math.round(rawY), wa.y + 8, wa.y + wa.height - PILL_H - 8),
    width: PILL_W,
    height: PILL_H,
  };
}

function paneBoundsFor(rawRect,count=0) {
  const dip = rawRect ? toDipRect(rawRect) : null;
  const display = dip
    ? screen.getDisplayMatching(dip)
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const wa = display.workArea;
  const width = Math.min(PANE_W, Math.max(340, wa.width - 16));
  const height = Math.min(count && count<=2 ? 426 : PANE_H, Math.max(400, wa.height - 16));
  let x = wa.x + wa.width - width - 12;
  let y = wa.y + wa.height - height - 12;
  if (dip && dip.width >= 360 && dip.height >= 220) {
    x = clamp(Math.round(dip.x + dip.width - width - 26), wa.x + 8, wa.x + wa.width - width - 8);
    y = clamp(Math.round(dip.y + dip.height - height - 38), wa.y + 8, wa.y + wa.height - height - 8);
  }
  return { x, y, width, height };
}

function formatHistory(data) {
  if (!data?.doc) return data;
  return {
    ...data,
    canCompare: !!family(data.doc.name),
    canPreview: !!previewFamily(data.doc.name),
  };
}

function createPeekController({
  store,
  workers,
  quickSave,
  history,
  confirmRollback,
  confirmMove,
  icon,
  openCompare,
  openMainDoc,
  onMutated,
  getSetting,
  setSetting,
  writeJob = start => start(),
}) {
  const qa = process.env.DOCTRACE_PEEK_QA === '1';
  const wpsOpener = createWpsOpener({ store, profile: app.getPath('userData') });
  void wpsOpener.clean().catch(() => {});
  const preload = path.join(__dirname, 'trace-peek-preload.cjs');
  let autoBadge = getSetting ? getSetting('peekAutoBadge', false) === true : false;
  let cadHints = getSetting ? getSetting('cadHints', false) === true : false;
  let pillWin = null;
  let pillReady = null;
  let pillTicket = 0;
  let paneWin = null;
  let paneReady = null;
  let viewerWin = null;
  let viewerVersionId = null;
  let viewerTicket = 0;
  let viewerRead = null;
  let worker = null;
  let closing = false;
  let dialogOpen = false;
  let editingNote = false;
  let openingFromPill = null;
  let returnTimer = null;
  let blurTimer = null;
  let ticket = 0;
  let shortcutRegistered = false;
  let generation = 0;
  let saving = null;
  let lastOffice = null; // { docId, name, count, latestSeq, hwnd, rect, app, at }
  let dismissedKey = '';
  let currentPaneDocId = 0;
  let lastPaneData = null;
  function decorateHistory(data) {
    if(!data?.doc)return data;
    return {...formatHistory(data),canRollback:history.canRollback(data.doc.path),
      possibleMove:history.possibleMoves(data.doc.id)[0]||null};
  }

  function loadPage(win, file) {
    return win.loadURL('app://local/' + file);
  }

  function hardenWindow(win) {
    win.setMenu(null);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
  }

  // Office or a Windows activation transition can reset the topmost flag.
  // Recheck once the transition settles, without activating an idle badge.
  function keepOverlayVisible(win) {
    if (process.platform !== 'win32') return;
    let timer;
    const refresh = () => {
      if (closing || dialogOpen || win.isDestroyed() || !win.isVisible()) return;
      if (!win.isAlwaysOnTop()) win.setAlwaysOnTop(true, overlayLevel);
    };
    const onVisible = () => {
      clearTimeout(timer);
      refresh();
      timer = setTimeout(refresh, 80);
    };
    win.on('show', onVisible);
    win.on('focus', onVisible);
    win.on('closed', () => clearTimeout(timer));
  }

  function ensurePill() {
    if (pillWin && !pillWin.isDestroyed()) return pillReady;
    pillWin = new BrowserWindow({
      width: PILL_W,
      height: PILL_H,
      frame: false,
      transparent: !nativeShape,
      backgroundColor:nativeShape?'#fbfffd':'#00000000',
      thickFrame:false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      // showInactive() keeps Office active. Accept focus when the user actually
      // clicks on Windows so the pane can become the active window in turn.
      focusable: process.platform === 'win32',
      show: false,
      icon,
      title: '稿迹悬浮入口',
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    hardenWindow(pillWin);
    keepOverlayVisible(pillWin);
    roundWindow(pillWin,48,7,213,36,18);
    try { pillWin.setAlwaysOnTop(true, overlayLevel); } catch {}
    pillWin.on('close', e => { if (!closing) { e.preventDefault(); pillWin.hide(); } });
    pillReady = loadPage(pillWin, 'peek-pill.html');
    return pillReady;
  }

  function ensurePane() {
    if (paneWin && !paneWin.isDestroyed()) return paneReady;
    paneWin = new BrowserWindow({
      width: PANE_W,
      height: PANE_H,
      frame: false,
      transparent: !nativeShape,
      backgroundColor:nativeShape?'#ffffff':'#00000000',
      thickFrame:false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      icon,
      title: '稿迹 · 版本历史浮窗',
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    hardenWindow(paneWin);
    keepOverlayVisible(paneWin);
    const shapePane=()=>{
      if(!paneWin||paneWin.isDestroyed())return;
      const [w,h]=paneWin.getContentSize();
      if(w>100&&h>100)roundWindow(paneWin,12,12,w-24,h-24,16);
    };
    paneWin.on('resize',shapePane);
    shapePane();
    try { paneWin.setAlwaysOnTop(true, overlayLevel); } catch {}
    paneWin.on('hide', () => {
      editingNote = false;
      clearTimeout(blurTimer);
      const hidden = ++ticket;
      // A fast close can fall between two probe samples. The monitor only
      // sends changes, so check the foreground once before restoring the pill.
      clearTimeout(returnTimer);
      if (!closing && !qa && autoBadge && lastOffice) {
        returnTimer = setTimeout(async () => {
          if (closing || !autoBadge || hidden !== ticket) return;
          const msg = await wps.probe();
          if (!closing && autoBadge && hidden === ticket && msg.foregroundOffice) handleWpsState(msg);
        }, 300);
      }
    });
    paneWin.on('blur', () => {
      clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (!dialogOpen && !editingNote && !closing && paneWin && !paneWin.isDestroyed() && !paneWin.isFocused()) {
          paneWin.hide();
        }
      }, 180);
    });
    paneWin.on('close', e => { if (!closing) { e.preventDefault(); paneWin.hide(); } });
    const win = paneWin;
    paneReady = loadPage(win, 'peek.html').catch(err => {
      if (!win.isDestroyed()) win.destroy();
      throw err;
    });
    return paneReady;
  }

  function hidePill() {
    ++pillTicket; // A pending page load must not reveal a badge after focus has moved away.
    if (pillWin && !pillWin.isDestroyed() && pillWin.isVisible()) {
      pillWin.hide();
    }
  }

  function hidePane() {
    clearTimeout(blurTimer);
    if (paneWin && !paneWin.isDestroyed() && paneWin.isVisible()) {
      paneWin.hide();
    }
  }

  async function showPill(info, pulse = '') {
    if (closing || !autoBadge || !info) return;
    if (paneWin && !paneWin.isDestroyed() && paneWin.isVisible()) return;
    const key = info.hwnd + ':' + info.docId;
    if (dismissedKey && dismissedKey === key) return;
    const bounds = pillBoundsFor(info.rect);
    if (!bounds) { hidePill(); return; }
    const request = ++pillTicket;
    await ensurePill();
    if (closing || request !== pillTicket || !pillWin || pillWin.isDestroyed()) return;
    if (info !== lastOffice || !autoBadge || dismissedKey === key) return;
    if (paneWin && !paneWin.isDestroyed() && paneWin.isVisible()) return;
    const current = pillWin.getBounds();
    if (Math.abs(current.x - bounds.x) > 1 || Math.abs(current.y - bounds.y) > 1 ||
        current.width !== bounds.width || current.height !== bounds.height) {
      pillWin.setBounds(bounds);
    }
    pillWin.webContents.send('peek:pill', {
      docId: info.docId,
      name: info.name,
      count: info.count,
      latestSeq: info.latestSeq,
      canSave: !!info.target && quickSave.eligible(info.target),
      generation: info.generation,
      shortcut: SHORTCUT,
      pulse: saving?.docId === info.docId ? '' : pulse,
    });
    if (!pillWin.isVisible()) {
      pillWin.showInactive();
      if (process.platform === 'win32') pillWin.moveTop();
    }
  }

  function handleWpsState(msg) {
    if (closing) return;
    if (msg.foregroundSelf) {
      // Don't remove the mouse target between press and release on Windows.
      if (pillWin && !pillWin.isDestroyed() && pillWin.isFocused()) return;
      hidePill();
      return;
    }
    if (!msg.foregroundOffice) {
      hidePill();
      if (!paneWin || paneWin.isDestroyed() || !paneWin.isVisible()) {
        if (lastOffice && Date.now() - lastOffice.at > 4000) lastOffice = null;
      }
      return;
    }
    let doc;
    try {
      doc = resolveBadge(store, msg);
    } catch {
      hidePill();
      return;
    }
    if (!doc) {
      lastOffice = null;
      hidePill();
      return;
    }
    const nextKey = (msg.hwnd || 0) + ':' + doc.id;
    if (dismissedKey && dismissedKey !== nextKey) dismissedKey = '';
    const prevCount = lastOffice?.docId === doc.id ? lastOffice.count : doc.count;
    const pulse = doc.count > prevCount ? '已留 V' + doc.latestSeq : '';
    const target = saveTarget(msg, doc);
    if (!lastOffice || lastOffice.docId !== doc.id || lastOffice.hwnd !== msg.hwnd ||
        target?.path !== lastOffice.target?.path || target?.app !== lastOffice.target?.app) ++generation;
    lastOffice = {
      target, generation,
      docId: doc.id,
      name: doc.name,
      count: doc.count,
      latestSeq: doc.latestSeq,
      hwnd: msg.hwnd || 0,
      rect: msg.rect || null,
      app: msg.foregroundApp || '',
      at: Date.now(),
    };
    void showPill(lastOffice, pulse);
  }

  let cadWin=null,cadReady,cadTimer,cadTicket=0;
  function hideCad(){
    ++cadTicket;
    clearTimeout(cadTimer);
    if(cadWin && !cadWin.isDestroyed())cadWin.hide();
  }
  async function showCad(data,rect){
    const ticket=++cadTicket;
    if(!cadWin || cadWin.isDestroyed()){
      cadWin=new BrowserWindow({
        show:false,frame:false,thickFrame:false,focusable:false,alwaysOnTop:true,skipTaskbar:true,
        resizable:false,movable:false,fullscreenable:false,hasShadow:true,backgroundColor:'#f9fcfb',
        width:358,height:100,
        webPreferences:{preload:path.join(__dirname,'trace-cad-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}
      });
      hardenWindow(cadWin);
      cadWin.setIgnoreMouseEvents(true);
      cadWin.setAlwaysOnTop(true,overlayLevel);
      cadReady=loadPage(cadWin,'cad-tip.html');
    }
    await cadReady;
    if(closing || ticket!==cadTicket || cadWin.isDestroyed())return;
    const dip=toDipRect(rect);
    if(!dip || dip.width<390 || dip.height<220)return;
    const wa=screen.getDisplayMatching(dip).workArea;
    const width=358,height=100;
    cadWin.setBounds({width,height,
      x:clamp(Math.round(dip.x+dip.width-width-26),wa.x+8,wa.x+wa.width-width-8),
      y:clamp(Math.round(dip.y+dip.height-height-52),wa.y+8,wa.y+wa.height-height-8)});
    roundWindow(cadWin,0,0,width,height,13);
    cadWin.webContents.send('cad:version',{...data,action:shortcutRegistered && data.doc ? SHORTCUT+' 查看历史' : '托盘右键打开主窗口'});
    cadWin.showInactive();
    clearTimeout(cadTimer);
    cadTimer=setTimeout(hideCad,3900);
  }
  const cad=createCadTracker({db:store,hide:hideCad,show:(data,rect)=>{
    void showCad(data,rect).catch(()=>hideCad());
  }});

  const wps = createWpsMonitor({
    onCad: cad.sample,
    cadEnabled: cadHints && !qa,
    enabled: autoBadge && !qa,
    onState: handleWpsState,
  });

  function stopWorker() {
    const w = worker;
    worker = null;
    if (w) {
      clearTimeout(w.timer);
      workers.stop(w.child);
    }
  }

  function rememberPane(data) {
    currentPaneDocId = data?.doc?.id || 0;
    if (data) lastPaneData = data;
    return data;
  }

  function pushPane(payload) {
    if (!paneWin || paneWin.isDestroyed()) return;
    rememberPane(payload?.data);
    paneWin.webContents.send('peek:fresh', {
      ...payload,
      shortcut: SHORTCUT,
      registered: shortcutRegistered,
      autoBadge,
    });
  }

  async function identifyCurrent(preferRecent = false) {
    const drawing=cad.history();
    if(drawing){
      hideCad();
      if(drawing.id){
        try{return decorateHistory({matched:true,autoEligible:false,...loadDocHistory(store,drawing.id),
          rect:drawing.rect,source:'AutoCAD · 图纸历史'});}catch{}
      }
      return {matched:false,why:'当前图纸未匹配到历史，请搜索或选择文件。',docs:searchActiveDocs(store),rect:drawing.rect};
    }
    const info = await wps.probe();
    const res = resolveProbe(store, info);
    if (res.matched) return decorateHistory(res);
    // 如果刚从托盘点开（焦点刚离开 WPS），且最近 3.5 秒内的 WPS 文档仍在打开列表里，优先定位它。
    if (preferRecent && !info.foregroundOffice && lastOffice && Date.now() - lastOffice.at <= 3500) {
      try {
        const hist = loadDocHistory(store, lastOffice.docId);
        return decorateHistory({
          matched: true,
          autoEligible: false,
          ...hist,
          source: 'WPS 当前文件',
          rect: lastOffice.rect,
        });
      } catch {}
    }
    return res;
  }

  async function openPopover({ fromPill = false, showLast = false, preferRecent = false, annotate = null } = {}) {
    if (closing) return;
    if (dialogOpen) {
      if (fromPill) throw Error('请先关闭文件选择框');
      return;
    }
    const clicked = fromPill ? lastOffice : null;
    const id = ++ticket;
    clearTimeout(blurTimer);
    clearTimeout(returnTimer);
    dismissedKey = '';
    await ensurePane();
    if (id !== ticket || closing || !paneWin || paneWin.isDestroyed()) return;
    if (!clicked) hidePill();

    if (showLast && lastPaneData) {
      paneWin.setBounds(paneBoundsFor(lastOffice?.rect || null,lastPaneData.versions?.length));
      pushPane({ data: lastPaneData });
      paneWin.show();
      paneWin.focus();
      return;
    }

    if (clicked) {
      if (annotate && clicked.generation !== lastOffice?.generation) return;
      let data;
      try {
        const hist = loadDocHistory(store, clicked.docId);
        data = decorateHistory({
          matched: true,
          autoEligible: true,
          ...hist,
          source: /^(winword|excel|powerpnt)$/i.test(clicked.app) ? 'Office 当前文件' : 'WPS 当前文件',
          rect: clicked.rect,
        });
      } catch (err) {
        data = { why: String(err?.message || err), docs: [] };
      }
      paneWin.setBounds(paneBoundsFor(clicked.rect,data.versions?.length));
      pushPane({ data, annotate });
      paneWin.show();
      paneWin.moveTop();
      paneWin.focus();
      hidePill();
      return;
    }

    pushPane({ pending: true });
    const anchor = lastOffice && Date.now() - lastOffice.at <= 3500 ? lastOffice.rect : null;
    paneWin.setBounds(paneBoundsFor(anchor));

    const reveal = () => {
      if (id === ticket && !closing && paneWin && !paneWin.isDestroyed() && !paneWin.isVisible()) {
        paneWin.show();
        paneWin.focus();
      }
    };
    // 给快速 COM 查询留一点时间读取原前台 HWND，再弹出浮窗。
    const wait = setTimeout(reveal, 340);
    try {
      const data = await identifyCurrent(preferRecent);
      clearTimeout(wait);
      if (id !== ticket || closing) return;
      paneWin.setBounds(paneBoundsFor(data?.rect||anchor,data?.versions?.length));
      pushPane({ data });
      reveal();
    } catch (err) {
      clearTimeout(wait);
      if (id !== ticket || closing) return;
      pushPane({ error: String(err?.message || err) });
      reveal();
    }
  }

  function togglePopover() {
    if (paneWin && !paneWin.isDestroyed() && paneWin.isVisible()) {
      hidePane();
      return;
    }
    void openPopover({ preferRecent: true });
  }

  async function pickFile() {
    if (!paneWin || paneWin.isDestroyed()) return null;
    dialogOpen = true;
    try {
      const result = await dialog.showOpenDialog(paneWin, {
        title: '按原文件路径查找版本历史',
        buttonLabel: '查找历史',
        properties: ['openFile', 'dontAddToRecent'],
        filters: [
          { name: '常用办公文档', extensions: ['xlsx', 'xlsm', 'xls', 'xlsb', 'docx', 'docm', 'doc', 'pdf', 'pptx', 'ppt'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const mapped = await wps.mapPath(result.filePaths[0]);
      return rememberPane(decorateHistory(resolveProbe(store, mapped, result.filePaths[0])));
    } finally {
      dialogOpen = false;
      if (!closing && paneWin && !paneWin.isDestroyed()) {
        paneWin.show();
        paneWin.focus();
      }
    }
  }

  async function restoreVersion(versionId, parentWin) {
    if (!Number.isSafeInteger(versionId) || versionId < 1) throw Error('无效的版本记录');
    const targetWin = parentWin && !parentWin.isDestroyed() ? parentWin : paneWin;
    const snap = store.snapshot({ type: 'version', id: versionId });
    const ext = path.extname(snap.name).slice(1).toLowerCase();
    dialogOpen = true;
    try {
      const saved = await dialog.showSaveDialog(targetWin, {
        title: '另存历史副本，不会覆盖同名文件',
        defaultPath: snap.name.replace(/ · /, '_副本_'),
        filters: ext ? [{ name: ext.toUpperCase() + ' 文件', extensions: [ext] }] : undefined,
      });
      if (closing || saved.canceled || !saved.filePath) return null;
      await writeJob(() => store.restore({ type: 'version', id: versionId }, saved.filePath));
      if (!closing) shell.showItemInFolder(saved.filePath);
      return saved.filePath;
    } finally {
      dialogOpen = false;
      if (!closing && targetWin === paneWin && paneWin && !paneWin.isDestroyed() && paneWin.isVisible()) {
        paneWin.focus();
      }
    }
  }

  async function openProfessionalDiff({ baseId, targetId }) {
    if (!Number.isSafeInteger(baseId) || baseId < 1 || !Number.isSafeInteger(targetId) || targetId < 1) {
      throw Error('请选择两个有效版本');
    }
    const { kind, files } = await localPair(store, [
      { type: 'version', id: baseId },
      { type: 'version', id: targetId },
    ]);
    if (closing) return;
    hidePane();
    if (kind === 'excel') openSheetWindow(files, store, icon, workers);
    else openCompare(files);
    return { kind };
  }

  async function openReadOnlyPreview({ versionId }) {
    if (closing) return;
    if (!Number.isSafeInteger(versionId) || versionId < 1) throw Error('无效的版本记录');
    const meta = store.get('SELECT v.seq,v.name,o.size FROM versions v JOIN objects o ON o.sha=v.sha WHERE v.id=?', versionId);
    if (!meta) throw Error('找不到这个历史版本');
    if (!previewFamily(meta.name)) throw Error('快速预览支持 DOCX、DOCM、XLSX、XLSM。其他格式请另存副本查看。');
    if (!Number.isSafeInteger(meta.size) || meta.size <= 0 || meta.size > localWorkbookLimit)
      throw Error('文件大小无效或超出快速预览上限，请另存副本查看。');

    const request = ++viewerTicket;
    const current = () => !closing && request === viewerTicket;
    viewerRead?.abort();
    if (viewerWin && !viewerWin.isDestroyed()) viewerWin.destroy();
    stopWorker();
    const read = viewerRead = new AbortController();
    let resolved;
    try {
      resolved = await store.resolve({ type: 'version', id: versionId }, true,
        { maxBytes: localWorkbookLimit, signal: read.signal });
    } catch (err) {
      if (!current()) return;
      throw err;
    } finally {
      if (viewerRead === read) viewerRead = null;
    }
    if (!current()) return;

    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const win = viewerWin = new BrowserWindow({
      width: Math.min(1100, width - 40),
      height: Math.min(760, height - 40),
      minWidth: 560,
      minHeight: 420,
      autoHideMenuBar: true,
      backgroundColor: '#f5f7f6',
      show: false,
      icon,
      title: '稿迹 · 只读预览',
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    viewerVersionId = versionId;
    hardenWindow(win);
    win.on('closed', () => {
      if (win === viewerWin) {
        viewerWin = null;
        viewerVersionId = null;
        stopWorker();
      }
    });
    try {
      await loadPage(win, 'peek-viewer.html');
      if (!current() || win !== viewerWin || win.isDestroyed()) return;
      hidePane();
      win.show();
      win.focus();
      startPreviewWorker(win, versionId, meta, resolved.bytes);
    } catch (err) {
      if (!current() || win.isDestroyed()) return;
      win.destroy();
      throw err;
    }
  }

  function startPreviewWorker(win, versionId, meta, bytes) {
    const child = workers.fork('trace-preview-worker.cjs', '稿迹 只读预览');
    const finish = msg => {
      if (worker?.child !== child) return;
      stopWorker();
      if (!closing && win === viewerWin && !win.isDestroyed()) {
        win.webContents.send('peek:report', { ...msg, versionId, seq: meta.seq, name: meta.name });
      }
    };
    worker = {
      child,
      timer: setTimeout(() => finish({ error: '预览超过 35 秒已停止，请点右上角「另存副本」查看完整文件。' }), 35000),
    };
    child.once('message', finish);
    child.once('error', () => finish({ error: '预览进程启动失败，请另存副本查看。' }));
    child.once('exit', () => finish({ error: '预览进程已退出，请点右上角「另存副本」查看完整文件。' }));
    child.postMessage({ name: meta.name, seq: meta.seq, bytes });
  }

  function onVaultChanged() {
    if (closing) return;
    cad.changed();
    if (lastOffice) {
      try {
        const doc = activeDoc(store, lastOffice.docId);
        const increased = doc.count > lastOffice.count;
        // Metadata refreshes must not invalidate the foreground identity while the page loads.
        Object.assign(lastOffice, {name:doc.name, count:doc.count, latestSeq:doc.latestSeq});
        if (pillWin && !pillWin.isDestroyed() && pillWin.isVisible()) {
          void showPill(lastOffice, increased ? '已留 V' + doc.latestSeq : '');
        }
      } catch {
        lastOffice = null;
        hidePill();
      }
    }
    if (paneWin && !paneWin.isDestroyed() && paneWin.isVisible() && currentPaneDocId) {
      try {
        const hist = loadDocHistory(store, currentPaneDocId);
        pushPane({
          passive: true,
          data: decorateHistory({
            ...lastPaneData,
            ...hist,
          }),
        });
      } catch {}
    }
  }

  function setAutoBadge(next) {
    if (setSetting) setSetting('peekAutoBadge', !!next);
    autoBadge = !!next;
    if (!autoBadge) hidePill();
    wps.setEnabled(autoBadge && !qa);
    return status();
  }

  function setCadHints(next) {
    if (setSetting) setSetting('cadHints', !!next);
    cadHints = !!next;
    wps.setCadEnabled(cadHints && !qa);
    if (!cadHints) cad.reset();
    return status();
  }

  function status() {
    return {
      autoBadge, cadHints,
      shortcut: SHORTCUT,
      shortcutRegistered,
      supported: process.platform === 'win32',
    };
  }

  async function saveFromPill(val) {
    const clicked = lastOffice;
    const current = () => !closing && autoBadge && !!clicked?.target &&
      clicked.generation === lastOffice?.generation && clicked.generation === val?.generation &&
      clicked.docId === val?.docId && pillWin && !pillWin.isDestroyed() && pillWin.isVisible();
    if (!current() || dialogOpen || openingFromPill || qa) throw Error('请切回当前工作稿再试');
    if (saving) throw Error('正在保存，请稍候');
    const note = val?.note === true;
    const opened = ticket;
    const buf = pillWin.getNativeWindowHandle();
    const pill = buf.length >= 8 ? Number(buf.readBigInt64LE()) : buf.readInt32LE();
    if (!Number.isSafeInteger(pill)) throw Error('无法确认浮窗，请重新打开历史。');
    const target = { ...clicked.target, note, owner: process.pid, pill };
    saving = target;
    try {
      let result;
      try {
        result = await quickSave.save(target, current);
      } catch (err) {
        if (current() && err.code === 'CELL_BUSY') return { retryCell: true };
        if (!closing && !current() && Notification.isSupported()) {
          new Notification({ title: '稿迹 · ' + clicked.name, body: err.message, silent: true }).show();
        }
        throw err;
      }
      if (note && current() && opened === ticket) {
        try { await openPopover({ fromPill: true, annotate: result }); }
        catch { throw Error('已存 V' + result.seq + '，请到历史写备注'); }
      } else if (current() && pillWin.isFocused()) {
        pillWin.blur();
      }
      return result;
    } finally {
      saving = null;
    }
  }

  async function handleOp(e, op, val) {
    const sender = e.sender;
    if (pillWin && !pillWin.isDestroyed() && sender === pillWin.webContents) {
      if(op==='dockWidth') {
        if(Number.isInteger(val)&&val>=60&&val<=252)roundWindow(pillWin,PILL_W-9-val,7,val,36,18);
        return true;
      }
      if (op === 'saveFromPill') return saveFromPill(val);
      if (op === 'prepareHistory') {
        if (!closing && pillWin.isVisible()) await ensurePane();
        return true;
      }
      if (op === 'openFromPill') {
        if (!openingFromPill && pillWin.isVisible()) {
          openingFromPill = openPopover({ fromPill: true }).finally(() => { openingFromPill = null; });
        }
        await openingFromPill;
        return true;
      }
      if (op === 'dismissPill') {
        if (lastOffice) dismissedKey = lastOffice.hwnd + ':' + lastOffice.docId;
        hidePill();
        return true;
      }
      throw Error('此操作不可用');
    }
    if (viewerWin && !viewerWin.isDestroyed() && sender === viewerWin.webContents) {
      if (op === 'viewerBack') { viewerWin.close(); await openPopover({ showLast: true }); return true; }
      if (op === 'viewerRestore') return restoreVersion(viewerVersionId, viewerWin);
      throw Error('此操作不可用');
    }
    if (!paneWin || paneWin.isDestroyed() || sender !== paneWin.webContents) {
      throw Error('窗口已关闭');
    }
    switch (op) {
      case 'hide': hidePane(); return true;
      case 'hold': editingNote = !!val && paneWin.isVisible(); return true;
      case 'refresh': await openPopover({ preferRecent: false }); return true;
      case 'select': return pickFile();
      case 'search': return searchActiveDocs(store, val);
      case 'history': return rememberPane(decorateHistory({ matched: true, ...loadDocHistory(store, Number(val)), source: '本机历史' }));
      case 'reviewMove': {
        if(!paneWin.isVisible() || dialogOpen || !currentPaneDocId || val?.newDoc!==currentPaneDocId)
          throw Error('文件已切换，请重新核对。');
        const before=ticket;
        dialogOpen=true;
        try {
          const result=await confirmMove(paneWin,val,()=>!closing && ticket===before &&
            paneWin.isVisible() && currentPaneDocId===val.newDoc);
          if(!result)return null;
          const data=rememberPane(decorateHistory({matched:true,...loadDocHistory(store,result.doc),source:'本机历史'}));
          return {data,separate:result.separate};
        } finally {
          dialogOpen=false;
          if(!closing && paneWin && !paneWin.isDestroyed() && paneWin.isVisible())paneWin.focus();
        }
      }
      case 'tag':
      case 'rollback': {
        if(!paneWin.isVisible()||dialogOpen||!currentPaneDocId||val?.doc!==currentPaneDocId)
          throw Error('当前文档已切换，请重新选择版本。');
        if(op==='tag')return history.tag(val);
        const before=ticket;
        dialogOpen=true;
        try {
          return await confirmRollback(paneWin,val,()=>!closing && ticket===before &&
            paneWin.isVisible() && currentPaneDocId===val.doc);
        } finally {
          dialogOpen=false;
          if(!closing && paneWin && !paneWin.isDestroyed() && paneWin.isVisible())paneWin.focus();
        }
      }
      case 'openWps': {
        if (!paneWin.isVisible() || !currentPaneDocId || val?.docId !== currentPaneDocId || dialogOpen) {
          throw Error('当前文档已切换，请重新选择版本。');
        }
        const opened = ticket;
        await wpsOpener.open(val);
        if (opened === ticket && currentPaneDocId === val.docId) hidePane();
        return true;
      }
      case 'note': {
        const versionId = Number(val?.versionId);
        const docId = Number(val?.docId);
        if (!Number.isSafeInteger(versionId) || versionId < 1 || docId !== currentPaneDocId ||
            !store.get('SELECT id FROM versions WHERE id=? AND doc=?', versionId, docId)) {
          throw Error('版本已切换，请重新选择');
        }
        store.note(versionId, String(val?.label || ''));
        onMutated?.();
        const refreshed = decorateHistory({
          ...(lastPaneData || {}),
          ...loadDocHistory(store, docId),
        });
        lastPaneData = refreshed;
        return refreshed;
      }
      case 'restore': return restoreVersion(Number(val?.versionId), paneWin);
      case 'compare': return openProfessionalDiff({ baseId: Number(val?.baseId), targetId: Number(val?.targetId) });
      case 'preview': return openReadOnlyPreview({ versionId: Number(val?.versionId) });
      case 'openMain': {
        hidePane();
        openMainDoc?.(val?.docId ? Number(val.docId) : 0, val?.tab || 'docs');
        return true;
      }
      default: throw Error('不支持此操作');
    }
  }

  ipcMain.handle('peek:op', async (e, op, val) => {
    try {
      return { ok: true, data: await handleOp(e, op, val) };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  if (process.platform === 'win32' && process.env.DOCTRACE_NO_SHORTCUT !== '1') {
    try {
      shortcutRegistered = globalShortcut.register(SHORTCUT, togglePopover);
    } catch {
      shortcutRegistered = false;
    }
  }

  const controller = {
    open: (opts) => openPopover(opts),
    toggle: togglePopover,
    onVaultChanged,
    status,
    setAutoBadge,
    setCadHints,
    shutdown() {
      closing = true;
      ++viewerTicket;
      viewerRead?.abort();
      clearTimeout(blurTimer);
      clearTimeout(returnTimer);
      stopWorker();
      cad.close();
      wps.close();
      try { if (shortcutRegistered) globalShortcut.unregister(SHORTCUT); } catch {}
      ipcMain.removeHandler('peek:op');
      for (const w of [pillWin, paneWin, viewerWin, cadWin]) {
        try { if (w && !w.isDestroyed()) w.destroy(); } catch {}
      }
      pillWin = null;
      paneWin = null;
      viewerWin = null;
    },
  };

  if (qa) {
    global.__doctracePeek = {
      controller,
      simulateWpsState: handleWpsState,
      getPillWin: () => pillWin,
      getPaneWin: () => paneWin,
      getViewerWin: () => viewerWin,
    };
  }

  return controller;
}

module.exports = { createPeekController, SHORTCUT, pillBoundsFor, paneBoundsFor };
