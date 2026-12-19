import './peek-viewer.css';

interface Section {
  title: string;
  columns: string[];
  rows: (string | number)[][];
}

interface ReportMessage {
  data?: { title: string; detail: string; sections: Section[] };
  error?: string;
  versionId?: number;
  seq?: number;
  name?: string;
}

const api = (window as any).peek;
const $ = (id: string) => document.getElementById(id)!;
const child = (tag: string, text?: string | number) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  return n;
};

let toastTimer: number | undefined;
function showToast(msg: string) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.hidden = true; }, 3500);
}

$('back').addEventListener('click', () => {
  void api.call('viewerBack').catch(() => {});
});

$('restore').addEventListener('click', async () => {
  try {
    const saved = await api.call('viewerRestore');
    if (saved) showToast('已另存副本并校验文件内容');
  } catch (err: any) {
    showToast(err?.message || String(err));
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    void api.call('viewerBack').catch(() => {});
  }
});

api.on('peek:report', (msg: ReportMessage) => {
  $('mode').textContent = msg.seq != null ? `本机历史库 · V${msg.seq} · 只读预览` : '本机历史库 · 只读预览';
  $('title').textContent = msg.data?.title || msg.name || '无法读取这一版';
  $('detail').textContent = msg.error || msg.data?.detail || '';
  if (msg.versionId) $('restore').hidden = false;

  const sections = msg.data?.sections || [];
  const tabs = $('tabs');
  const grid = $('grid');
  tabs.replaceChildren();
  grid.replaceChildren();

  if (!sections.length) {
    const empty = child('div', '没有可直接预览的内容。可使用右上角「另存此版副本」查看完整原件。');
    empty.className = 'empty';
    grid.append(empty);
    return;
  }

  function fill(index: number) {
    Array.from(tabs.children).forEach((btn, j) => {
      btn.setAttribute('aria-pressed', String(j === index));
    });
    const section = sections[index];
    const table = child('table') as HTMLTableElement;
    const headRow = table.createTHead().insertRow();
    for (const col of section.columns) headRow.append(child('th', col));
    const body = table.createTBody();
    for (const line of section.rows) {
      const tr = body.insertRow();
      for (const cell of line) tr.append(child('td', cell));
    }
    grid.replaceChildren(table);
    grid.scrollTo(0, 0);
  }

  sections.forEach((sec, i) => {
    const btn = child('button', sec.title) as HTMLButtonElement;
    btn.type = 'button';
    btn.addEventListener('click', () => fill(i));
    tabs.append(btn);
  });
  fill(0);
});
