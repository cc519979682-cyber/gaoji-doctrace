'use strict';

// 监控端只读元数据。内容校验和按内容去重由 onFile 负责，失败时不确认本次变更。
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { extensions, ignored } = require('./trace-formats.cjs');

const key = p => process.platform === 'win32' ? p.toLowerCase() : p;
const accepts = (s, name) => !ignored(name) && s.ext.has(path.extname(name).slice(1).toLowerCase());
const stat = p => fs.promises.lstat(p, { bigint: true });
const signature = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.birthtimeNs].join('/');

function withinScope(scope, file) {
  if (!scope) return true;
  for (let p = key(file); ; p = path.dirname(p)) {
    if (scope.has(p)) return true;
    if (p === path.dirname(p)) return false;
  }
}

// 只对缺失候选逐层验证。父目录可读、目录列表中没有该项、单独 lstat 也返回
// ENOENT 才算一次有效观察。子树整批消失时同一轮只读一次公共父目录。
async function absent(base, file, listings, missing) {
  let parent = base;
  for (const part of path.relative(base, file).split(path.sep)) {
    const child = path.join(parent, part);
    if (missing.has(child)) return true;
    if (!listings.has(parent)) {
      if (!(await stat(parent)).isDirectory()) return false;
      listings.set(parent, new Set((await fs.promises.readdir(parent)).map(key)));
    }
    if (!listings.get(parent).has(key(part))) {
      try { await stat(child); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        missing.add(child);
        return true;
      }
      return false;
    }
    parent = child;
  }
  return false;
}

function createWatcher({
  onFile, onStatus = () => {}, tracked = () => [], onMissing, knownAtStartup,
  intervalMs = 60000, settleMs = 320, missingDelayMs = 2500,
}) {
  if (typeof onFile !== 'function') throw new TypeError('onFile 必须是函数');
  const roots = new Map();
  let closed = false;

  function status(s, state, message) {
    if (s.stopped || (state === s.state && message === s.message)) return;
    s.state = state;
    s.message = message;
    onStatus(s.root, { state, message, degraded: state === 'ready' && !s.listener });
  }

  function disconnect(s) {
    const old = s.listener;
    s.listener = null;
    old?.close();
  }

  function scheduleConfirmation(s) {
    clearTimeout(s.confirm);
    if (!s.candidates.size || s.stopped) return;
    let first = Infinity;
    for (const { at } of s.candidates.values()) first = Math.min(first, at);
    s.confirm = setTimeout(() => {
      const due = new Set();
      const now = Date.now();
      for (const { file, at } of s.candidates.values()) {
        if (now - at >= missingDelayMs) due.add(file);
      }
      if (due.size) enqueue(s, 'confirm', due);
      else scheduleConfirmation(s);
    }, Math.max(1, first + missingDelayMs - Date.now()));
    s.confirm.unref();
  }

  async function checkMissing(s, targets, scopes, found, failed, listings) {
    if (!onMissing) return;
    const current = new Set();
    for (const file of found.keys()) {
      current.add(key(file));
      if (s.reported.delete(key(file))) s.known.delete(key(file));
    }
    const scope = targets && new Set([...targets].map(key));
    const prior = s.candidates;
    s.candidates = new Map();
    // 未涉及的其他候选保留原时间。遇到权限错误、链接或重新出现即取消本次候选。
    for (const [id, pending] of prior) {
      if (!withinScope(scope, id)) s.candidates.set(id, pending);
    }
    if (!targets || scopes.size) {
      const base = s.single ? path.dirname(s.root) : s.root;
      const missing = new Set();
      const delivered = new Set();
      const blocked = new Set([...failed].map(key));
      for (const file of tracked(s.root)) {
        if (s.stopped) return;
        const id = key(file);
        if (current.has(id) || s.reported.has(id) || !path.isAbsolute(file)) continue;
        if (targets && !withinScope(scopes, id)) continue;
        if (withinScope(blocked, id) || !accepts(s, path.basename(file))) continue;
        if (s.single && id !== key(s.root)) continue;
        const relative = path.relative(base, file);
        if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(ignored)) continue;
        try {
          if (!(await absent(base, file, listings, missing)) || s.stopped) continue;
          s.known.delete(id);
          const pending = prior.get(id);
          const now = Date.now();
          if (!pending || now - pending.at < missingDelayMs) {
            s.candidates.set(id, pending || { file, at: now });
          } else {
            onMissing(file, s.root, pending.at);
            delivered.add(id);
          }
        } catch { failed.add(file); }
      }
      // 已持久化的删除会从 tracked 中消失。若恢复后很快再次移走，
      // 即使监听器没有观察到中间的放回，也必须允许再报一次。
      if (delivered.size && !s.stopped) {
        for (const file of tracked(s.root)) {
          if (delivered.has(key(file))) s.reported.add(key(file));
        }
      }
    }
    scheduleConfirmation(s);
  }

  // 对明确命名的通知只检查该文件或新移入的子树。丢失文件名才进行全量核对。
  function schedule(s, file) {
    if (s.stopped) return;
    if (file) {
      const id = key(file);
      // SMB 可能保留原时间戳，同长度覆盖仍要在明确的保存通知后核对内容。
      // 合并同一文件的一批事件。真正入库前仍需静置和内容去重。
      if (s.known.has(id)) s.known.set(id, null);
      s.startupEvents?.add(id);
      s.events.set(id, file);
    } else s.full = true;
    if (s.wakeup) return;
    s.wakeup = setTimeout(() => {
      s.wakeup = null;
      const targets = s.full ? null : new Set(s.events.values());
      s.events.clear();
      s.full = false;
      enqueue(s, 'change', targets);
    }, Math.min(settleMs, 80));
    s.wakeup.unref();
  }

  function connect(s, single, id) {
    if (s.listener && s.watchId === id) return;
    disconnect(s);
    s.watchId = id;
    // 监视单个文件时监听父目录，才能跟随 WPS 另写临时文件再替换原名。
    const target = single ? path.dirname(s.root) : s.root;
    try {
      const listener = fs.watch(target, { recursive: !single, persistent: false }, (event, name) => {
        if (s.stopped || s.listener !== listener) return;
        if (!name) return schedule(s);
        if (single) {
          if (key(name) === key(path.basename(s.root))) schedule(s, s.root);
          return;
        }
        if (path.isAbsolute(name) || name.split(/[\\/]/).some(ignored)) return;
        const file = path.resolve(target, name);
        const relative = path.relative(target, file);
        if (!relative || path.isAbsolute(relative) || relative.startsWith('..' + path.sep)) return;
        // 改名也可能是整个目录移入，不能只看后缀。
        if (event === 'change' && !accepts(s, path.basename(name))) return;
        schedule(s, file);
      });
      s.listener = listener;
      const started = Date.now();
      function lost() {
        if (s.stopped || s.listener !== listener) return;
        disconnect(s);
        // 监听器关闭到恢复之间可能漏事件。尽快重连并全查一次，持续失败则退避。
        if (s.state === 'ready') status(s, 'ready', '定时检查中，文件通知已中断，正在重连');
        if (s.reconnect) return;
        if (Date.now() - started >= intervalMs) s.backoff = 0;
        s.backoff = Math.min(intervalMs, s.backoff ? s.backoff * 2 : 500);
        s.reconnect = setTimeout(() => {
          s.reconnect = null;
          enqueue(s, 'reconnect');
        }, s.backoff);
        s.reconnect.unref();
      }
      listener.on('error', lost);
      listener.on('close', lost);
    } catch {
      // 仍然执行全量轮询。下一轮会重试注册。
    }
  }

  async function scan(s, mode, targets) {
    // 手动检查或常规全查已包含断线补查，避免再次遍历整棵目录。
    if (!targets && s.reconnect) {
      clearTimeout(s.reconnect);
      s.reconnect = null;
    }
    if (mode === 'initial' || mode === 'manual') status(s, 'scanning', '正在检查所选类型的文件');
    const listings = new Map();
    let rootInfo;
    try { rootInfo = await stat(s.root); }
    catch (error) {
      if (error.code !== 'ENOENT' || s.single === false || !accepts(s, path.basename(s.root))) throw error;
      // 单文件可以不存在，但父目录必须在线。继续监听父目录以捕获原件放回。
      const parent = path.dirname(s.root);
      if (!(await stat(parent)).isDirectory()) throw error;
      listings.set(parent, new Set((await fs.promises.readdir(parent)).map(key)));
    }
    if (s.stopped) return;
    const single = !rootInfo || rootInfo.isFile();
    if (s.single !== undefined && single !== s.single) throw new Error('监控位置的文件类型已改变，请检查路径');
    if (single ? !accepts(s, path.basename(s.root)) : !rootInfo.isDirectory()) {
      throw new Error('请选择支持的普通文件或文件夹，不能选择链接或临时文件');
    }
    s.single = single;
    const id = single ? 'file' : 'dir/' + rootInfo.dev + '/' + rootInfo.ino;
    if (s.watchId && id !== s.watchId) s.candidates.clear();
    if (!s.primed || id !== s.watchId || s.state === 'offline') targets = null;
    connect(s, single, id);

    const found = new Map();
    const failed = new Set();
    const scopes = new Set();
    // 复用首轮遍历已取得的元数据，避免重启后对每个未变工作稿再串行访问 NAS 两次。
    // 扫描期间有明确写入通知，仍走完整的稳定性检查和留版流程。
    async function collect(file, info) {
      const stamp=signature(info);
      found.set(file,stamp);
      if (s.primed || !knownAtStartup || s.stopped) return;
      const id=key(file);
      if (s.startupEvents.has(id)) return;
      try {
        const known=await knownAtStartup(file,s.root,info);
        if (known && !s.stopped && !s.startupEvents.has(id)) s.known.set(id,stamp);
      } catch { /* 索引不能确认时仍读取并校验原件。 */ }
    }
    if (single && rootInfo) await collect(s.root,rootInfo);
    else if (single) {
      s.known.delete(key(s.root));
      scopes.add(key(s.root));
    }
    const directories = single || targets ? [] : [s.root];
    if (targets && !single) {
      const checked = new Map();
      const batch = new Set([...targets].map(key));
      for (const file of targets) {
        if (s.stopped) return;
        // 移入整个文件夹时常同时收到各级子目录和文件通知，最外层遍历已覆盖它们。
        if (withinScope(batch, path.dirname(file))) continue;
        try {
          // 快速路径也逐层排除链接，避免进入联接点、符号链接指向的目录。
          let parent = s.root;
          for (const part of path.relative(s.root, file).split(path.sep).slice(0, -1)) {
            parent = path.join(parent, part);
            // 移出整个子目录时，按批次复用父级检查（含失败）。后续 absent 仍独立核实。
            if (!checked.has(parent)) checked.set(parent, stat(parent));
            if (!(await checked.get(parent)).isDirectory()) { parent = null; break; }
          }
          if (!parent) continue;
          const info = await stat(file);
          if (info.isDirectory()) { directories.push(file); scopes.add(key(file)); }
          else if (info.isFile() && accepts(s, path.basename(file))) found.set(file, signature(info));
        } catch (error) {
          if (error.code === 'ENOENT') { s.known.delete(key(file)); scopes.add(key(file)); }
          else failed.add(file);
        }
      }
    }
    while (directories.length && !s.stopped) {
      const dir = directories.pop();
      let entries;
      try {
        if (dir !== s.root && !(await stat(dir)).isDirectory()) continue;
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (dir === s.root) throw error;
        failed.add(dir);
        continue;
      }
      const files = [];
      for (const entry of entries) {
        if (s.stopped) return;
        if (entry.isSymbolicLink() || ignored(entry.name)) continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) directories.push(file);
        else if (entry.isFile() && accepts(s, entry.name)) files.push(file);
      }
      // 限制同时发出的 NAS 元数据请求数，避免海量文件占满事件循环。
      for (let i = 0; i < files.length && !s.stopped; i += 8) {
        await Promise.all(files.slice(i, i + 8).map(async file => {
          try {
            const info = await stat(file);
            if (info.isFile()) await collect(file,info);
          } catch { failed.add(file); }
        }));
      }
    }
    if (s.stopped) return;
    // 子目录暂时不可读时保留旧记录，重连后不重复导入。
    if (!targets && !failed.size) {
      const seen = new Set([...found.keys()].map(key));
      for (const id of s.known.keys()) if (!seen.has(id)) s.known.delete(id);
    }
    await checkMissing(s, targets, scopes, found, failed, listings);
    if (s.stopped) return;

    // 同一轮的文件共用一次静置期，避免首次扫描按文件数累加等待时间。
    const changes = [...found].filter(([file, stamp]) => s.known.get(key(file)) !== stamp);
    const writing = new Set();
    if (changes.length) await delay(settleMs, undefined, { signal: s.cancel.signal });
    for (const [file, stamp] of changes) {
      if (s.stopped) return;
      const id = key(file);
      try {
        const info = await stat(file);
        if (s.stopped) return;
        if (!info.isFile() || !info.size || signature(info) !== stamp) {
          failed.add(file);
          if (info.isFile() && signature(info) !== stamp) writing.add(file);
          continue;
        }
        // 此后若回调读文件期间又收到保存通知，保留失效标记供下一轮核查。
        s.known.set(id, stamp);
        if (await onFile(file, s.root, !s.primed) === false) {
          s.known.delete(id);
          failed.add(file);
        }
      } catch { s.known.delete(id); failed.add(file); }
    }
    const message = (s.listener ? '监控中' : '定时检查中') +
      (rootInfo ? '，已检查 ' + s.known.size + ' 份文件' : '，原件暂不可见，将继续检查');
    status(s, 'ready', message + (failed.size ? '，' + failed.size + ' 项待重试' : ''));
    // 启动时 NAS 可能还没挂载，首次连通仍需让收件箱建立基线。
    s.primed = true;
    s.startupEvents = null;
    // 连续写入、原子替换、临时占用时尽快补查一次。长期失败恢复正常轮询频率。
    // 补查时若文件还在变动，仅继续跟进写入中的文件。锁定或损坏的文件不高速重试。
    const retry = mode === 'retry' ? writing : failed;
    if (retry.size && !s.stopped) {
      for (const file of retry) s.recheck.add(file);
      if (!s.retry) {
        s.retry = setTimeout(() => {
          s.retry = null;
          const paths = s.recheck;
          s.recheck = new Set();
          enqueue(s, 'retry', paths);
        }, Math.min(intervalMs, 1000));
        s.retry.unref();
      }
    }
  }

  // 每个根目录串行，同一轮执行期间再次收到的批量通知最多排一次补扫。
  function enqueue(s, mode, targets = null) {
    if (!s || s.stopped) return Promise.resolve();
    if (s.pending) {
      if (!targets) s.pending.targets = null;
      else if (s.pending.targets) for (const file of targets) s.pending.targets.add(file);
      if (mode === 'manual' && s.pending.mode !== 'initial') s.pending.mode = mode;
      return s.tail;
    }
    const job = { mode, targets };
    s.pending = job;
    s.tail = s.tail.then(async () => {
      s.pending = null;
      if (s.stopped) return;
      try {
        await scan(s, job.mode, job.targets);
      } catch (error) {
        clearTimeout(s.confirm);
        s.candidates.clear();
        if (s.watchId !== 'file' || error.code !== 'ENOENT') disconnect(s);
        if (!s.stopped) {
          const why = error.code ? '路径暂不可用（' + error.code + '），将自动重试' : error.message;
          status(s, 'offline', why);
        }
      }
      // 增量任务不推迟全量补查。频繁保存时仍须发现未收到通知的文件。
      if (s.stopped || (s.poll && job.targets && s.state !== 'offline')) return;
      clearTimeout(s.poll);
      const wait = s.state === 'offline' ? Math.min(5000, intervalMs) : intervalMs;
      s.poll = setTimeout(() => { s.poll = null; enqueue(s, 'poll'); }, wait);
      s.poll.unref();
    });
    return s.tail;
  }

  function add(root, formats) {
    if (closed) return Promise.resolve();
    const absolute = path.resolve(root);
    const id = key(absolute);
    if (roots.has(id)) return roots.get(id).tail;
    const s = {
      root: absolute, ext: new Set(extensions(formats)), cancel: new AbortController(),
      known: new Map(), events: new Map(), startupEvents:new Set(), recheck: new Set(), tail: Promise.resolve(),
      candidates: new Map(), reported: new Set(),
    };
    roots.set(id, s);
    return enqueue(s, 'initial');
  }

  function remove(root) {
    const id = key(path.resolve(root));
    const s = roots.get(id);
    if (!s) return Promise.resolve();
    roots.delete(id);
    s.stopped = true;
    s.cancel.abort();
    clearTimeout(s.wakeup);
    clearTimeout(s.poll);
    clearTimeout(s.retry);
    clearTimeout(s.reconnect);
    clearTimeout(s.confirm);
    disconnect(s);
    return s.tail;
  }

  function close() {
    closed = true;
    return Promise.all([...roots.values()].map(s => remove(s.root)));
  }

  return { add, remove, close, rescan: root => enqueue(roots.get(key(path.resolve(root))), 'manual') };
}

module.exports = { createWatcher, absent };
