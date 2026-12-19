import './peek-pill.css';

interface PillState {
  docId: number;
  name: string;
  count: number;
  latestSeq: number;
  canSave: boolean;
  generation: number;
  shortcut?: string;
  pulse?: string;
}

const api = (window as any).peek;
const dock = document.getElementById('dock')!;
const pill = document.getElementById('pill') as HTMLButtonElement;
const label = document.getElementById('label')!;
const save = document.getElementById('save') as HTMLButtonElement;
const saveText = document.getElementById('save-text')!;
const error = document.getElementById('error') as HTMLButtonElement;
const dismiss = document.getElementById('dismiss') as HTMLButtonElement;
let state: PillState | undefined;
let timer: number | undefined;
let opening = false;
let saving: number | undefined;
let pressed: number | undefined;

function reset() {
  clearTimeout(timer);
  dock.className = '';
  error.hidden = true;
  label.textContent = '历史 · ' + (state?.count ?? 1) + ' 版';
  saveText.textContent = '存一版';
  save.disabled = saving !== undefined;
}

function fail(message: string) {
  reset();
  error.hidden = false;
  error.textContent = message;
  dock.className = 'failed';
  timer = window.setTimeout(reset, 6500);
}

function render(next: PillState) {
  const changed = next.generation !== state?.generation;
  state = next;
  save.hidden = !next.canSave;
  if (changed) reset();
  const hint = next.shortcut ? ' (' + next.shortcut + ')' : '';
  pill.title = next.name + ' · 当前 V' + next.latestSeq + ' · 点击查看版本历史' + hint;
  save.title = next.name + '\n单击保存原件并留一版，右键保存后写备注';
  if (opening || !error.hidden || dock.classList.contains('saved')) return;
  if (next.pulse && saving === undefined) {
    reset();
    dock.className = 'pulse';
    label.textContent = next.pulse;
    timer = window.setTimeout(reset, 2500);
  } else if (!dock.classList.contains('pulse')) {
    label.textContent = '历史 · ' + next.count + ' 版';
  }
}

async function saveVersion(note: boolean) {
  const clicked = state;
  if (!clicked?.canSave || saving !== undefined || opening) return;
  if (pressed !== undefined && pressed !== clicked.generation) {
    pressed = undefined;
    fail('文件已切换，请核对后重试');
    return;
  }
  pressed = undefined;
  saving = clicked.generation;
  reset();
  dock.className = 'saving';
  saveText.textContent = '正在保存…';
  try {
    const result = await api.call('saveFromPill', { docId: clicked.docId, generation: clicked.generation, note });
    if (state?.generation !== clicked.generation) return;
    if (result.retryCell) {
      dock.className = 'editing';
      saveText.textContent = '按回车后再点保存';
      timer = window.setTimeout(reset, 6000);
      return;
    }
    dock.className = 'saved';
    saveText.textContent = (result.changed ? '已保存 V' : '已是 V') + result.seq;
    timer = window.setTimeout(reset, 2000);
  } catch (err) {
    if (state?.generation === clicked.generation) fail(err instanceof Error ? err.message : '保存未确认，请检查文件');
  } finally {
    saving = undefined;
    save.disabled = false;
  }
}

async function openHistory() {
  if (opening || saving !== undefined) return;
  opening = true;
  reset();
  label.textContent = '正在打开…';
  try {
    await api.call('openFromPill');
    reset();
  } catch (err) {
    fail(err instanceof Error ? err.message : '请按 Ctrl+Alt+H 查看历史');
  } finally {
    opening = false;
  }
}

api.on('peek:pill', render);
let reportedWidth = 0;
new ResizeObserver(() => {
  const width = Math.ceil(dock.getBoundingClientRect().width);
  if (width !== reportedWidth && width > 0) {
    reportedWidth = width;
    void api.call('dockWidth', width).catch(() => {});
  }
}).observe(dock);
save.addEventListener('pointerdown', () => { pressed = state?.generation; });
save.addEventListener('pointercancel', () => { pressed = undefined; });
save.addEventListener('click', () => void saveVersion(false));
save.addEventListener('contextmenu', e => { e.preventDefault(); void saveVersion(true); });
// Start loading the hidden panel on intent. The click still resolves the current document.
pill.addEventListener('pointerenter', () => void api.call('prepareHistory').catch(() => {}), { once: true });
pill.addEventListener('click', () => void openHistory());
error.addEventListener('click', reset);
dismiss.addEventListener('click', () => {
  if (!error.hidden) { reset(); return; }
  if (saving === undefined) void api.call('dismissPill').catch(() => {});
});
