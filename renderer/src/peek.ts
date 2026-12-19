import './peek.css';
import { closeVersionMenu, versionMenu } from './version-menu';

interface DocRow {
  id: number;
  name: string;
  path: string;
  count: number;
  mtime: number;
  latest?: number;
  latestSeq?: number;
}

interface VerRow {
  id: number;
  doc: number;
  seq: number;
  name: string;
  mtime: number;
  saved: number;
  size: number;
  note: string;
  labels?: string[];
  summary: string;
}

interface HistoryPayload {
  doc?: DocRow;
  versions?: VerRow[];
  docs?: DocRow[];
  why?: string;
  source?: string;
  requested?: string;
  canCompare?: boolean;
  canPreview?: boolean;
  possibleMove?: {newDoc: number; event: number} | null;
  canRollback?: boolean;
}

const api = (window as any).peek;
const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, css = '', text = '') => {
  const n = document.createElement(tag);
  if (css) n.className = css;
  if (text) n.textContent = text;
  return n;
};

const PREVIEW_LIMIT = 48 * 1024 * 1024;
const PREVIEW_EXT = /\.(?:docx|docm|xlsx|xlsm)$/i;
const DRAWING_EXT = /\.(dwg|dxf)$/i;
const WPS_EXT = /\.(?:doc[xm]?|xls[xmb]?|ppt[xm]?)$/i;
const WPS_HINT = '双击版本，用 WPS 只读打开';
const COMPARE_EXT = /\.(?:xlsx?|xlsm|xlsb|xltx?|xltm|docx?|docm|dotx?|dotm|pdf)$/i;

let page: HistoryPayload | null = null;
let selected = 0;
let expanded = false;
let multiple = false;
let pool: DocRow[] = [];
let busy = false;
let token = 0;
let toastTimer: number | undefined;
let hot = false;
let shortcutText = 'Ctrl + Alt + H';
let editingNote = false;

function setView(id: 'loading' | 'hist' | 'find') {
  for (const v of ['loading', 'hist', 'find']) {
    $(v).hidden = v !== id;
  }
}

function showToast(msg: string, ok = false) {
  const a = $('toast');
  a.textContent = msg;
  a.className = ok ? 'ok' : '';
  a.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { a.hidden = true; }, ok ? 3400 : 8500);
}

window.addEventListener('unhandledrejection', (e) => {
  showToast(e.reason?.message || String(e.reason));
  e.preventDefault();
});

function formatTime(time: number) {
  const d = new Date(time);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const day = d.toDateString() === today.toDateString()
    ? '今天'
    : d.toDateString() === yesterday.toDateString()
      ? '昨天'
      : (today.getFullYear() !== d.getFullYear() ? d.getFullYear() + '/' : '') + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  return day + '  ' + d.toTimeString().slice(0, 5);
}

function setKindIcon(node: HTMLElement, name: string) {
  node.classList.remove('word', 'pdf', 'ppt', 'cad');
  if (/\.(?:docx?|docm|dotx?|dotm|wps|wpt|rtf)$/i.test(name)) {
    node.classList.add('word');
    node.textContent = 'W';
  } else if (/\.pdf$/i.test(name)) {
    node.classList.add('pdf');
    node.textContent = 'PDF';
  } else if (/\.(?:pptx?|pptm|ppsx?|ppsm|potx?|potm|dps)$/i.test(name)) {
    node.classList.add('ppt');
    node.textContent = 'P';
  } else if (/\.(?:dwg|dxf|dwt|dwf|dwfx|dgn)$/i.test(name)) {
    node.classList.add('cad');
    node.textContent = 'CAD';
  } else {
    node.textContent = 'S';
  }
}

function dirOf(doc: DocRow) {
  const cut = doc.path.lastIndexOf('\\');
  return cut < 0 ? doc.path : doc.path.slice(0, cut);
}

function closeNoteEditor() {
  if (!editingNote) return;
  editingNote = false;
  $('note-context').hidden = true;
  $('note-form').hidden = true;
  void api.call('hold', false).catch(() => {});
}

function openNoteEditor(saved?: {changed: boolean}) {
  if (!page?.versions?.length) return;
  const v = page.versions[selected];
  if (!v) return;
  editingNote = true;
  const context = $('note-context');
  context.hidden = false;
  context.textContent = saved
    ? (saved.changed ? '已保存 V' : '内容未变，仍是 V') + v.seq + ' · 给这一版写备注'
    : '给 V' + v.seq + ' 写备注';
  void api.call('hold', true).catch(() => {});
  const form = $('note-form');
  const input = $('note-input') as HTMLInputElement;
  input.value = v.note || '';
  form.hidden = false;
  input.focus();
  input.select();
}

function selectVersion(i: number, keepNote = false) {
  if (!page?.doc || !page.versions?.length) return;
  if (!keepNote) closeNoteEditor();
  selected = i;
  const versions = page.versions;
  const v = versions[i];
  const last = versions[0];
  Array.from($('rows').children).forEach((n, j) => n.setAttribute('aria-pressed', String(j === i)));

  const name = v.name || page.doc.name;
  const canPreview = PREVIEW_EXT.test(name) && v.size <= PREVIEW_LIMIT;
  const canCompare = versions.length >= 2 && COMPARE_EXT.test(page.doc.name);

  const viewBtn = $('view') as HTMLButtonElement;
  const diffBtn = $('diff') as HTMLButtonElement;
  viewBtn.disabled = !canPreview;
  viewBtn.textContent = i ? '预览旧版' : '预览此版';
  diffBtn.disabled = !canCompare;

  const pair = canCompare ? `对比 V${(i === 0 ? versions[1] : v).seq} 与 V${last.seq}` : '';
  let tip: string;
  if (DRAWING_EXT.test(name)) {
    tip = '图纸按留版顺序编号 · 右键写备注，另存副本不覆盖原图';
  } else if (WPS_EXT.test(name)) {
    tip = '双击用 WPS 只读打开 · 右键标记' + (versions.length>1?'或恢复':'');
    if (PREVIEW_EXT.test(name) && v.size > PREVIEW_LIMIT) tip += '  ·  超过 48 MiB，无法快速预览';
    else if (pair) tip += '  ·  ' + pair;
  } else if (v.size > PREVIEW_LIMIT) {
    tip = '文件超过 48 MiB 预览上限，可点「另存副本」或专业比对';
  } else if (pair) {
    tip = `支持专业${pair}，单版请点「另存副本」`;
  } else if (versions.length < 2) {
    tip = '当前仅有 1 版  ·  可点「另存副本」保存快照';
  } else {
    tip = '该格式暂不支持对比，可点「另存副本」查看原文件';
  }
  $('tip').textContent = tip;
}

function openMenu(e: MouseEvent, i: number) {
  e.preventDefault();
  if (busy || !page?.doc || !page.versions?.[i]) return;
  const v = page.versions[i], doc = page.doc.id, head = page.versions[0].id;
  const same = () => page?.doc?.id === doc && page?.versions?.[selected]?.id === v.id;
  selectVersion(i);
  $('toast').hidden = true;
  versionMenu({
    event: e, version: v, current: !i,
    tag: async (label, add) => {
      if (!same() || busy) return;
      busy = true;
      try {
        await api.call('tag', { doc, id: v.id, label, add });
        if (same()) showToast('V' + v.seq + (add ? ' 已标记「' : ' 已移除「') + label + '」', true);
      } finally { busy = false; }
    },
    restore: i > 0 && page.canRollback && !DRAWING_EXT.test(v.name) ? async () => {
      if (!same() || busy) return;
      busy = true;
      try {
        const result = await api.call('rollback', { doc, id: v.id, head });
        if (!result || page?.doc?.id !== doc) return;
        selected = 0;
        renderVersions();
        $('rows').scrollTop = 0;
        showToast(result.warning || '已用 V' + v.seq + ' 恢复为 V' + result.seq + '，此前版本都在', !result.warning);
      } finally { busy = false; }
    } : undefined,
    note: () => { if (same()) openNoteEditor(); },
    copy: () => { if (same()) void copyVersion(); },
    compare: ($('diff') as HTMLButtonElement).disabled ? undefined : () => { if (same()) void triggerDiff(); },
  });
}

function renderVersions(keepNote = false) {
  if (!page?.doc || !page.versions?.length) return;
  const rows = $('rows');
  const list = page.versions;
  rows.replaceChildren();
  const count = expanded ? list.length : Math.min(4, list.length);
  for (let i = 0; i < count; i++) {
    const v = list[i];
    const row = el('button', 'record') as HTMLButtonElement;
    row.type = 'button';
    row.dataset.seq = String(v.seq);
    const drawing = DRAWING_EXT.test(v.name || page.doc.name);
    const shownTime = drawing ? v.saved : v.mtime;
    row.title = 'V' + v.seq + '  ' + new Date(shownTime).toLocaleString('zh-CN') +
      (drawing ? ' · ' + v.size.toLocaleString('zh-CN') + ' 字节' : '') +
      (v.note ? '\n备注：' + v.note : '') + (v.summary ? '\n' + v.summary : '');
    const useWps = WPS_EXT.test(v.name || page.doc.name);
    row.title += '\n右键标记版本' + (i && page.canRollback && !drawing ? '、恢复或另存副本' : '或另存副本');
    row.setAttribute('aria-haspopup', 'dialog');
    if (useWps) row.title = WPS_HINT + '\n' + row.title;
    const info = el('span', 'meta');
    info.append(el('span', 'time', formatTime(shownTime) + (drawing ? ' · ' + (v.size >= 1048576 ? (v.size/1048576).toFixed(2)+' MB' : (v.size/1024).toFixed(1)+' KB') : '')));
    if (v.labels?.length) {
      const tags = el('span', 'version-labels', v.labels.join(' · '));
      row.title += '\n标记 ' + v.labels.join('、');
      info.append(tags);
    }
    if (v.summary.startsWith('从 V') && v.summary.includes('已保留')) info.append(el('span', 'recovered', v.summary));
    if (v.note) info.append(el('span', 'note', v.note));
    row.append(el('span', 'pin'), info);
    if (!i) row.append(el('em', '', drawing ? '最新留版' : '最近留存'));
    row.append(el('span', 'seq', 'V' + v.seq));
    row.addEventListener('click', () => selectVersion(i));
    row.addEventListener('contextmenu', e => openMenu(e, i));
    if (!drawing) row.addEventListener('dblclick', () => void (useWps ? openWps(v) : triggerPreview()));
    rows.append(row);
  }
  const expandBtn = $('expand') as HTMLButtonElement;
  expandBtn.textContent = list.length <= 4 ? `共 ${list.length} 版` : expanded ? '收起记录 ↑' : `查看全部 ${list.length} 版 ›`;
  expandBtn.disabled = list.length <= 4;
  selectVersion(Math.min(selected, count - 1), keepNote);
}

function showHistory(value: HistoryPayload, preserveSelection = false) {
  if (!value.doc || !value.versions?.length) { showFind(value); return; }
  const doc = value.doc;
  if (page?.doc?.id !== doc.id) closeVersionMenu();
  ++token;
  const previousId = preserveSelection && page?.doc?.id === doc.id ? page.versions?.[selected]?.id : undefined;
  const previousIndex = value.versions.findIndex(v => v.id === previousId);
  const keepNote = editingNote && previousIndex >= 0;
  if (!keepNote) closeNoteEditor();
  page = value;
  if (previousIndex < 0) {
    expanded = false;
    selected = value.versions.length > 1 && !DRAWING_EXT.test(doc.name) ? 1 : 0;
  } else {
    selected = previousIndex;
    if (selected >= 4) expanded = true;
  }
  $('source').textContent = page.source || '本机历史';
  $('document').title = doc.path;
  $('name').textContent = doc.name;
  setKindIcon($('appicon'), doc.name);
  $('where').textContent = '\u200e' + dirOf(doc) + '\u200e';
  $('where').title = doc.path;
  $('possible-move').hidden = !page.possibleMove;
  setView('hist');
  renderVersions(keepNote);
}

// 复用同一行的可见文字。版本详情始终按 id 重新读取，避免沿用旧的版本列表。
const buttons = new Map<number, { doc: DocRow; item: HTMLElement }>();
function fileButton(doc: DocRow) {
  const prev = buttons.get(doc.id);
  if (prev && prev.doc.name === doc.name && prev.doc.path === doc.path && prev.doc.count === doc.count) return prev.item;
  const item = el('button', 'item') as HTMLButtonElement;
  item.type = 'button';
  item.dataset.doc = String(doc.id);
  item.title = doc.path;
  const logo = el('span', 'type'), copy = el('div');
  setKindIcon(logo, doc.name);
  copy.append(el('b', '', doc.name), el('small', '', '\u200e' + dirOf(doc)));
  item.append(logo, copy, el('span', doc.count > 1 ? 'count' : '', doc.count + ' 版'));
  if (buttons.size < 1024 || prev) buttons.set(doc.id, { doc, item });
  return item;
}

$('results').addEventListener('click', async (event) => {
  const id = (event.target as Element).closest<HTMLElement>('button[data-doc]')?.dataset.doc;
  if (!id) return;
  try {
    showHistory(await api.call('history', Number(id)));
  } catch (err: any) {
    showToast(err?.message || String(err));
  }
});

function renderList() {
  const target = $('results');
  const docs = multiple ? pool.filter(d => d.count > 1) : pool;
  $('multi').setAttribute('aria-pressed', String(multiple));
  const query = ($('query') as HTMLInputElement).value.trim();
  $('recent').textContent = (query ? '匹配文件' : '历史文件') + ' · ' + docs.length;
  const list = document.createDocumentFragment();
  if (!docs.length) list.append(el('p', '', multiple ? '没有多版记录，试试取消「只看多版」。' : '未找到已收录的文件。'));
  // 全部按钮均可通过 Tab 和搜索访问，只让浏览器布局靠近可视区域的组。
  for (let i = 0; i < docs.length; i += 16) {
    const block = el('div', i + 16 <= docs.length ? 'file-group' : '');
    for (let k = i; k < Math.min(i + 16, docs.length); k++) block.append(fileButton(docs[k]));
    list.append(block);
  }
  target.replaceChildren(list);
  target.scrollTop = 0;
}

function showFind(data: HistoryPayload = {}) {
  closeVersionMenu();
  ++token;
  closeNoteEditor();
  page = null;
  pool = data.docs || [];
  multiple = false;
  $('source').textContent = hot ? shortcutText : '本机历史';
  $('why').textContent = data.why || '按完整路径区分同名文件。';
  $('why').title = data.requested || '';
  ($('query') as HTMLInputElement).value = '';
  $('shortcut-hint').textContent = hot ? `${shortcutText} 随时呼出` : '可从托盘或浮标随时打开';
  setView('find');
  renderList();
}

function display(d?: HistoryPayload) {
  if (d?.doc) showHistory(d, true);
  else showFind(d || {});
}

async function openWps(v: VerRow) {
  if (busy || !page?.doc || page.versions?.[selected]?.id !== v.id) return;
  busy = true;
  try {
    await api.call('openWps', { versionId: v.id, docId: page.doc.id });
  } catch (err: any) {
    showToast(err?.message || String(err));
  } finally {
    busy = false;
  }
}

async function triggerPreview() {
  if (busy || !page?.versions?.length || ($('view') as HTMLButtonElement).disabled) return;
  busy = true;
  try {
    const v = page.versions[selected];
    await api.call('preview', { versionId: v.id });
  } catch (err: any) {
    showToast(err?.message || String(err));
  } finally {
    busy = false;
  }
}

async function triggerDiff() {
  if (busy || !page?.versions?.length || ($('diff') as HTMLButtonElement).disabled) return;
  busy = true;
  try {
    const versions = page.versions;
    const base = versions[selected === 0 ? 1 : selected];
    const target = versions[0];
    await api.call('compare', { baseId: base.id, targetId: target.id });
  } catch (err: any) {
    showToast(err?.message || String(err));
  } finally {
    busy = false;
  }
}

api.on('peek:fresh', (msg: any) => {
  if (!msg.passive) closeVersionMenu();
  hot = !!msg.registered;
  if (msg.shortcut) shortcutText = String(msg.shortcut).replace(/\+/g, ' + ');
  if (msg.pending || (msg.data?.doc?.id && msg.data.doc.id !== page?.doc?.id)) $('toast').hidden = true;
  if (msg.pending) {
    token++;
    closeNoteEditor();
    setView('loading');
    return;
  }
  if (msg.error) {
    showFind({ why: msg.error });
    return;
  }
  if (!msg.passive) closeNoteEditor();
  display(msg.data);
  if (msg.annotate && page?.versions) {
    const index = page.versions.findIndex(v => v.id === msg.annotate.id);
    if (index < 0) { showToast('请刷新后选择要备注的版本'); return; }
    selected = index;
    expanded = index >= 4;
    renderVersions();
    openNoteEditor(msg.annotate);
  }
});

$('diff').addEventListener('click', () => void triggerDiff());
$('view').addEventListener('click', () => void triggerPreview());
$('hide').addEventListener('click', () => void api.call('hide'));
$('refresh').addEventListener('click', () => void api.call('refresh'));
$('open-main').addEventListener('click', () => void api.call('openMain', { docId: page?.doc?.id || 0 }));
$('possible-move').addEventListener('click', async () => {
  if (busy || !page?.possibleMove) return;
  busy = true;
  try {
    const result = await api.call('reviewMove', page.possibleMove);
    if (!result) return;
    showHistory(result.data, true);
    showToast(result.separate ? '已分开保留两份历史' : '已接上历史，共 ' + result.data.versions.length + ' 版', true);
  } finally { busy = false; }
});
$('main-link').addEventListener('click', () => void api.call('openMain', { docId: 0 }));

$('expand').addEventListener('click', () => {
  expanded = !expanded;
  renderVersions();
});

$('more-btn').addEventListener('click', (e) => openMenu(e, selected));
$('note-cancel').addEventListener('click', () => closeNoteEditor());
$('note-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!page?.doc || !page.versions?.length || busy) return;
  const v = page.versions[selected];
  const label = ($('note-input') as HTMLInputElement).value;
  busy = true;
  try {
    const updated = await api.call('note', { docId: page.doc.id, versionId: v.id, label });
    closeNoteEditor();
    showHistory(updated, true);
    showToast('已保存版本备注', true);
  } catch (err: any) {
    showToast(err?.message || String(err));
  } finally {
    busy = false;
  }
});

async function copyVersion() {
  if (!page?.versions?.length || busy) return;
  const v = page.versions[selected];
  busy = true;
  try {
    const saved = await api.call('restore', { versionId: v.id });
    if (saved) showToast('已另存副本并校验文件内容', true);
  } catch (err: any) {
    showToast(err?.message || String(err));
  } finally {
    busy = false;
  }
}

$('pick').addEventListener('click', async () => {
  try {
    const d = await api.call('select');
    if (d) display(d);
  } catch (err: any) {
    showToast(err?.message || String(err));
  }
});

const openSwitcher = async () => {
  try {
    showFind({ docs: await api.call('search', '') });
    ($('query') as HTMLInputElement).focus();
  } catch (err: any) {
    showToast(err?.message || String(err));
  }
};
$('document').addEventListener('click', () => void openSwitcher());
$('switch').addEventListener('click', () => void openSwitcher());

$('multi').addEventListener('click', () => {
  multiple = !multiple;
  renderList();
});

$('query').addEventListener('input', async (e) => {
  const idx = ++token;
  try {
    const docs = await api.call('search', (e.target as HTMLInputElement).value);
    if (idx !== token) return;
    pool = docs;
    $('why').textContent = '按完整路径区分同名文件。';
    renderList();
  } catch (err: any) {
    showToast(err?.message || String(err));
  }
});

window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') {
    if (editingNote) {
      closeNoteEditor();
      return;
    }
    void api.call('hide');
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (page) void openSwitcher();
    else ($('query') as HTMLInputElement).focus();
  }
});
