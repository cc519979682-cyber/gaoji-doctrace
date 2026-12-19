'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');

const DRIVE = /^[a-z]:[\\/]/i;
const SHARE = /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+[\\/]/;
const fold = s => String(s || '').normalize('NFC').toLowerCase().replaceAll('/', '\\');

function normalizeKey(p) {
  if (typeof p !== 'string' || p.includes('\0') || !(DRIVE.test(p) || SHARE.test(p))) return null;
  return fold(path.win32.normalize(p.replaceAll('/', '\\')));
}

function defaultProbePath() {
  const raw = path.join(__dirname, 'wps-probe.exe');
  const unpacked = raw.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return fs.existsSync(unpacked) ? unpacked : raw;
}

const ACTIVE_DOC_FILTER =
  "d.path <> '' AND NOT EXISTS (SELECT 1 FROM deletions x WHERE x.doc = d.id AND x.resolvedAt IS NULL)";

const DOC_SELECT =
  'SELECT d.id, d.name, d.path, ' +
  '(SELECT COUNT(*) FROM versions c WHERE c.doc = d.id) AS count, ' +
  'COALESCE(d.modifiedAt, v.mtime) AS mtime, v.id AS latest, v.seq AS latestSeq ' +
  'FROM docs d ' +
  'JOIN versions v ON v.id = (SELECT id FROM versions WHERE doc = d.id ORDER BY seq DESC LIMIT 1) ' +
  'WHERE ' + ACTIVE_DOC_FILTER;

function activeFiles(db) {
  return db.all(DOC_SELECT + ' ORDER BY mtime DESC, d.id DESC').map(Object.freeze);
}

function searchCatalog(db) {
  const extra = new Map();
  for(const row of db.all("SELECT doc,labels || ' ' || note AS text FROM versions WHERE labels<>'[]' OR note<>'' UNION ALL SELECT doc,oldPath AS text FROM moves")) {
    const list=extra.get(row.doc)||[];
    list.push(fold(row.text));extra.set(row.doc,list);
  }
  // Retain row order. Character postings only narrow the candidates. A
  // substring check below still verifies every term and version boundary.
  const index = new Map();
  for (const row of db.view(activeFiles)) {
    const key = fold(row.name+' '+row.path);
    const more = extra.get(row.id);
    const entry = {row,key,more};
    const text = more ? key + more.join('') : key;
    for (let i=0; i<text.length; i++) {
      const c = text.charCodeAt(i);
      const ids = index.get(c);
      if (!ids) index.set(c,[entry]);
      else if (ids[ids.length-1]!==entry) ids.push(entry);
    }
  }
  return index;
}

function searchActiveDocs(db, query = '') {
  const needle = fold(String(query || '').trim().slice(0, 500));
  if (!needle) return db.view(activeFiles).slice();
  const index = db.view(searchCatalog);
  const parts = needle.split(/\s+/).filter(Boolean);
  let candidates;
  for (const term of parts) {
    for (let i=0; i<term.length; i++) {
      const rows = index.get(term.charCodeAt(i));
      if (!rows) return [];
      if (!candidates || rows.length < candidates.length) candidates=rows;
    }
  }
  const result = [];
  for (const {row,key,more} of candidates || []) {
    let j=0;
    while (j<parts.length && key.includes(parts[j])) j++;
    // Unmatched terms must occur together on one version or one old path.
    if (j===parts.length || more?.some(t=>parts.every(p=>key.includes(p)||t.includes(p)))) result.push(row);
  }
  return result;
}

function lookupActiveDocs(db, candidatePaths) {
  if (!Array.isArray(candidatePaths) || !candidatePaths.length) return [];
  const byId = new Map();
  for (const key of new Set(candidatePaths.map(normalizeKey).filter(Boolean))) {
    const row = db.get(DOC_SELECT + ' AND d.key = ?', key);
    if (row && normalizeKey(row.path) === key && !byId.has(row.id)) {
      byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}

// A background foreground-window notification only needs one exact match.
// Never read all versions or produce search suggestions just to hide the badge.
function resolveBadge(db, info) {
  if (!info.foregroundOffice) return null;
  const active = (info.paths || []).filter(p=>p?.active && typeof p.path==='string' && p.path.trim());
  if (active.length !== 1 || !normalizeKey(active[0].path)) return null;
  const {path:p,unc,mapped} = active[0];
  const found = lookupActiveDocs(db,[p,unc,mapped]);
  return found.length===1 ? found[0] : null;
}

function activeDoc(db, docId) {
  if (!Number.isSafeInteger(docId) || docId < 1) throw Error('文档编号无效');
  const doc = db.get(DOC_SELECT + ' AND d.id = ?', docId);
  if (!doc) throw Error('本机历史库中未找到这份文档');
  return doc;
}

function historyOf(db, doc) {
  const versions = db.versions(doc.id);
  if (!versions.length) throw Error('本机历史库中暂无可用版本');
  return { doc, versions };
}

function loadDocHistory(db, docId) {
  return historyOf(db, activeDoc(db,docId));
}

function sourceLabel(requestedFile, active, info) {
  if (requestedFile) return '所选文件';
  const wps = info.foregroundWps || active.some(c => c.app === 'kwps' || c.app === 'ket' || c.app === 'kwpp');
  const brand = wps ? 'WPS' : 'Office';
  return active.length ? brand + ' 当前文件' : brand + ' 已打开';
}

function resolveProbe(db, info = {}, requestedFile = '') {
  const all = (info.paths || []).filter(f => f && typeof f.path === 'string' && f.path.trim());
  const active = all.filter(f => f.active);
  const chosen = active.length ? active : all;
  const lookupKeys = chosen.flatMap(f => [f.path, f.unc, f.mapped]).filter(Boolean);
  const hits = lookupKeys.length ? lookupActiveDocs(db, lookupKeys) : [];
  const uniquePaths = [...new Set(chosen.map(f => normalizeKey(f.path)).filter(Boolean))];
  const nameConflict = !!(
    !requestedFile &&
    chosen.length === 1 &&
    !active.length &&
    (
      (info.foregroundName && path.win32.basename(chosen[0].path).toLowerCase() !== info.foregroundName.toLowerCase()) ||
      (!info.foregroundName && info.foregroundStem &&
        path.win32.basename(chosen[0].path, path.win32.extname(chosen[0].path)).toLowerCase() !== info.foregroundStem.toLowerCase())
    )
  );

  if (hits.length === 1 && uniquePaths.length === 1 && !nameConflict) {
    return {
      matched: true,
      autoEligible: !requestedFile && !!info.foregroundOffice && active.length === 1,
      ...historyOf(db, hits[0]),
      source: sourceLabel(requestedFile, active, info),
      hwnd: info.hwnd || 0,
      rect: info.rect || null,
      app: info.foregroundApp || chosen[0].app || '',
    };
  }

  let why = requestedFile
    ? '历史库中未找到这个路径，请确认该目录已在稿迹监控中。'
    : info.failed
      ? '未能连接 WPS / Office，可搜索或手动选择文件。'
      : '未识别到已打开的 WPS / Office 文档。';
  if (chosen.length && !hits.length) why = '当前路径尚未纳入稿迹历史。';
  if (hits.length > 1) why = '检测到多个已收录文件，请核对路径后选择。';

  const name = requestedFile
    ? path.win32.basename(requestedFile)
    : info.foregroundName || (chosen.length === 1 ? path.win32.basename(chosen[0].path) : info.foregroundStem || '');

  let docs = hits.length ? hits : (name ? searchActiveDocs(db, name) : []);
  if (name && !hits.length && docs.length) why = '当前路径未收录，以下为同名候选，请核对路径。';
  if (name && chosen.length && !hits.length && !docs.length) {
    const short = name.length > 20 ? name.slice(0, 18) + '…' : name;
    why = '未收录「' + short + '」。下方为本机已收录历史。';
  }
  if (!docs.length) docs = searchActiveDocs(db, '');
  return {
    matched: false,
    autoEligible: false,
    docs,
    why,
    requested: name,
    hwnd: info.hwnd || 0,
    rect: info.rect || null,
  };
}

function parseJsonLine(raw) {
  return JSON.parse(String(raw || '').replace(/^\uFEFF/, '').trim());
}

function createWpsMonitor(options = {}) {
  const probeExe = options.probePath || defaultProbePath();
  const ownerPid = options.ownerPid || process.pid;
  const onState = typeof options.onState === 'function' ? options.onState : () => {};
  const onCad = typeof options.onCad === 'function' ? options.onCad : null;
  let cad = options.cadEnabled === true ? onCad : null;
  const supported = process.platform === 'win32';
  let enabled = options.enabled !== false;
  let closed = false;
  let child = null;
  let restartTimer = null;
  let restartDelay = 1200;
  let seq = 0;
  const pending = new Map();

  function failAllPending(reason) {
    for (const [id, item] of pending) {
      clearTimeout(item.timer);
      pending.delete(id);
      item.reject(Error(reason));
    }
  }

  function execOnce(args, timeoutMs = 2800) {
    if (!supported || !fs.existsSync(probeExe)) {
      return Promise.resolve({ paths: [], foregroundOffice: false, foregroundWps: false, failed: true });
    }
    return new Promise(resolve => {
      execFile(probeExe, args, { windowsHide: true, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 256 * 1024 }, (err, out) => {
        if (!err && out) {
          try { return resolve(parseJsonLine(out)); } catch {}
        }
        resolve({ paths: [], foregroundOffice: false, foregroundWps: false, failed: true });
      });
    });
  }

  function handleLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = parseJsonLine(line); } catch { return; }
    if ((msg.type === 'probe' || msg.type === 'map') && msg.id && pending.has(msg.id)) {
      const item = pending.get(msg.id);
      clearTimeout(item.timer);
      pending.delete(msg.id);
      item.resolve(msg);
      return;
    }
    if (msg.type === 'cad' && !closed && cad) {restartDelay=1200; cad(msg);return;}
    if (msg.type === 'state' && !closed && enabled) {
      restartDelay = 1200;
      onState(msg);
    }
  }

  function startChild() {
    if (closed || (!enabled && !cad) || !supported || child || !fs.existsSync(probeExe)) return;
    const proc = spawn(probeExe, ['--watch', '--owner-pid', String(ownerPid), ...(cad ? ['--cad'] : []), ...(!enabled ? ['--no-office'] : [])], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    child = proc;
    proc.stdout.setEncoding('utf8');
    let buffer = '';
    proc.stdout.on('data', chunk => {
      if(child!==proc)return;
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });
    const onDone = () => {
      if (child !== proc) return;
      child = null;
      failAllPending('wps-probe stopped');
      if (!closed && (enabled || cad)) {
        cad?.({state:"inactive"});
        if (enabled) onState({ foregroundOffice: false, foregroundWps: false, foregroundSelf: false, paths: [], rect: null, hwnd: 0 });
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          restartTimer = null;
          startChild();
        }, restartDelay);
        restartDelay = Math.min(restartDelay * 2, 15000);
      }
    };
    proc.stdin.on('error',()=>{});
    proc.once('error', onDone);
    proc.once('exit', onDone);
  }

  function stopChild() {
    clearTimeout(restartTimer);
    restartTimer = null;
    const proc = child;
    child = null;
    failAllPending('wps-probe closed');
    if (!proc) return;
    try { proc.stdin.write('quit\n'); proc.stdin.end(); } catch {}
    const killer = setTimeout(() => { try { proc.kill(); } catch {} }, 400);
    if (killer.unref) killer.unref();
  }

  function sendCommand(line, timeoutMs = 2600) {
    if (!child || !child.stdin || child.stdin.destroyed) return null;
    const id = 'r' + (++seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('probe timeout'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(line.replace('__ID__', id) + '\n');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  async function probe() {
    if (options.mockProbe) return options.mockProbe();
    const live = sendCommand('probe __ID__', 2600);
    if (live) {
      try { return await live; } catch {}
    }
    return execOnce(['--owner-pid', String(ownerPid)], 2800);
  }

  async function mapPath(file) {
    if (typeof file !== 'string' || !file.trim()) return { paths: [] };
    if (options.mockMap) return options.mockMap(file);
    const live = sendCommand('map __ID__ ' + file.replace(/[\r\n]/g, ''), 2000);
    if (live) {
      try {
        const res = await live;
        return { paths: res.path ? [{ path: res.path, unc: res.unc || '', mapped: res.mapped || '', active: false }] : [] };
      } catch {}
    }
    const res = await execOnce(['--map', file], 2000);
    if (res.paths?.length) return res;
    return { paths: [{ path: file, unc: '', mapped: '', active: false }], failed: !!res.failed };
  }

  function restartWatch() {
    stopChild();
    if ((enabled || cad) && !closed && !options.mockProbe) startChild();
  }

  function setEnabled(next) {
    if (enabled === !!next || closed) return;
    enabled = !!next;
    restartWatch();
    if (!enabled) onState({ foregroundOffice: false, foregroundWps: false, foregroundSelf: false, paths: [], rect: null, hwnd: 0 });
  }

  function setCadEnabled(next) {
    const handler = next === true ? onCad : null;
    if (cad === handler || closed) return;
    cad = handler;
    restartWatch();
  }

  if ((enabled || cad) && !options.mockProbe) startChild();

  return {
    probe,
    mapPath,
    setEnabled,
    setCadEnabled,
    isEnabled: () => enabled,
    close() {
      closed = true;
      stopChild();
    },
  };
}

module.exports = {
  normalizeKey,
  defaultProbePath,
  searchActiveDocs,
  lookupActiveDocs,
  activeDoc,
  resolveBadge,
  loadDocHistory,
  resolveProbe,
  createWpsMonitor,
};
