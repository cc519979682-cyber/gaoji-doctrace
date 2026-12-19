'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { defaultProbePath } = require('./trace-wps.cjs');
const { digestFile, under, keyOf } = require('./trace-store.cjs');

function wpsMode(name) {
  const ext = path.win32.extname(name).toLowerCase();
  if (['.doc', '.docx', '.docm'].includes(ext)) return '/wps';
  if (['.xls', '.xlsx', '.xlsm', '.xlsb'].includes(ext)) return '/et';
  if (['.ppt', '.pptx', '.pptm'].includes(ext)) return '/wpp';
  return null;
}

async function findWps() {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await promisify(execFile)(defaultProbePath(), ['--find-wps'], {
        encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 32768,
      });
      const { exe } = JSON.parse(stdout.replace(/^\uFEFF/, ''));
      if (/^[a-z]:\\/i.test(exe) && path.win32.basename(exe).toLowerCase() === 'wps.exe') return exe;
    } catch { /* no verified WPS installation */ }
  }
  throw Error('未找到本机 WPS，请检查安装，或用「预览旧版」「另存副本」查看。');
}

function launchWps(exe, mode, file) {
  // The launcher often hands off to an existing WPS process and exits.
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['/prometheus', mode, file], {
      shell: false, detached: true, stdio: 'ignore', cwd: path.dirname(exe),
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

function copyName(dir, meta) {
  const base = path.win32.basename(meta.name);
  const ext = path.win32.extname(base);
  const prefix = 'V' + meta.seq + '（只读） ';
  const stem = base.slice(0, -ext.length).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  // Keep enough room for Office lock files and older Windows path limits.
  const limit = Math.min(100, 210 - dir.length - prefix.length - ext.length);
  if (limit < 1) throw Error('本机临时目录路径过长，无法创建只读副本。');
  return prefix + (stem.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') || '稿件') + ext;
}

async function plainDirectory(dir) {
  const info = await fs.lstat(dir);
  return info.isDirectory() && !info.isSymbolicLink() && keyOf(await fs.realpath(dir)) === keyOf(dir);
}

async function intact(file, sha) {
  const st = await fs.lstat(file);
  return st.isFile() && st.nlink === 1 && !(st.mode & 0o222) && await digestFile(file) === sha;
}

function createWpsOpener({ store, profile, locate = findWps, launch = launchWps }) {
  const pending = new Map();
  const copies = new Map();

  async function baseDir(create) {
    const base = path.join(await fs.realpath(profile), '.wps-preview');
    if (store.protects(base, true) || store.roots().some(r => under(base, r.path) || under(r.path, base))) {
      throw Error('只读副本目录与监控目录重叠，请使用「预览旧版」。');
    }
    if (create) await fs.mkdir(base, { recursive: true });
    if (!await plainDirectory(base)) throw Error('无法确认只读副本目录。');
    return base;
  }

  async function prepare(meta) {
    const base = await baseDir(true);
    const previous = copies.get(meta.id);
    if (previous && path.dirname(path.dirname(previous)) === base &&
        await plainDirectory(path.dirname(previous)).catch(() => false) &&
        await intact(previous, meta.sha).catch(() => false)) return previous;
    // restore makes a separate, verified file. Never pass WPS a vault object,
    // a hard link to one, or the original project path.
    const dir = path.join(base, 'v' + meta.id + '-' + randomBytes(10).toString('hex'));
    await fs.mkdir(dir);
    const dest = path.join(dir, copyName(dir, meta));
    try {
      await store.restore({ type: 'version', id: meta.id }, dest);
      const st = await fs.lstat(dest);
      if (!st.isFile() || st.nlink !== 1 || !await plainDirectory(dir)) throw Error('副本路径已变化。');
      await fs.chmod(dest, 0o444);
      if (!await intact(dest, meta.sha)) throw Error('无法验证副本只读状态，已取消打开。');
      copies.set(meta.id, dest);
      return dest;
    } catch (err) {
      await fs.rmdir(dir).catch(() => {}); // only if empty
      throw err;
    }
  }

  async function open({ docId, versionId } = {}) {
    if (![docId, versionId].every(v => Number.isSafeInteger(v) && v > 0)) throw Error('无效的版本记录。');
    const meta = store.get('SELECT id, name, seq, sha FROM versions WHERE id = ? AND doc = ?', versionId, docId);
    if (!meta) throw Error('版本与当前文档不匹配，请刷新后重试。');
    const mode = wpsMode(meta.name);
    if (!mode) throw Error('此格式暂不支持用 WPS 打开。');
    if (pending.has(versionId)) return pending.get(versionId);
    const task = (async () => {
      const exe = await locate();
      const dest = await prepare(meta);
      try { await launch(exe, mode, dest); }
      catch { throw Error('WPS 启动失败，请重试或使用「预览旧版」。'); }
    })();
    pending.set(versionId, task);
    try { await task; } finally { pending.delete(versionId); }
  }

  // Only collect our own older, unmodified copies. Use directory birth time
  // because restore preserves the original document's modification time.
  async function clean(now = Date.now()) {
    const base = await baseDir(false).catch(() => null);
    if (!base) return;
    for (const entry of await fs.readdir(base, { withFileTypes: true })) {
      const match = /^v([1-9]\d*)-[0-9a-f]{20}$/.exec(entry.name);
      if (!entry.isDirectory() || !match) continue;
      try {
        const dir = path.join(base, entry.name);
        if (!await plainDirectory(dir) || now - (await fs.stat(dir)).birthtimeMs < 86400000) continue;
        const id = Number(match[1]);
        if (copies.has(id) || pending.has(id)) continue;
        const meta = store.get('SELECT name, seq, sha FROM versions WHERE id = ?', id);
        if (!meta || !wpsMode(meta.name)) continue;
        const file = path.join(dir, copyName(dir, meta));
        if ((await fs.readdir(dir)).length !== 1 || !await intact(file, meta.sha)) continue;
        if (pending.has(id) || copies.has(id) || !await plainDirectory(dir)) continue;
        await fs.unlink(file);
        await fs.rmdir(dir);
      } catch { /* locked, changed or no longer present: leave it alone */ }
    }
  }
  return { open, clean };
}

module.exports = { createWpsOpener, wpsMode, findWps };
