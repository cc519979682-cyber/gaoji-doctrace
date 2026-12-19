/**
 * 悬停提示（2.0 · 组件 Tooltip，CODE-ALIGN C17）：替代系统提示框。
 * 做法：全局接管带 title 的元素——悬停 / 键盘聚焦 500ms 后在元素下方（放不下就上方）画一个 .tip；
 * 悬停期间把 title 暂存到 data-tip，避免系统提示框同时出现，离开后还原（读屏名称不受影响）。
 * 这样 1.9.9 里约 160 处 title= 不必逐个改写，以后新代码照常写 title 即可。
 */
const DELAY = 500;
let tipEl: HTMLDivElement | null = null;
let timer = 0;
let cur: HTMLElement | null = null;

function hide() {
  window.clearTimeout(timer);
  if (cur && cur.dataset.tip !== undefined) {
    if (!cur.hasAttribute('title')) cur.setAttribute('title', cur.dataset.tip);
    delete cur.dataset.tip;
  }
  cur = null;
  if (tipEl) { tipEl.remove(); tipEl = null; }
}

function place(el: HTMLElement, text: string) {
  tipEl = document.createElement('div');
  tipEl.className = 'tip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.textContent = text;
  document.body.appendChild(tipEl);
  const r = el.getBoundingClientRect();
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 4) top = r.top - h - 6;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
  tipEl.style.top = `${Math.max(4, top)}px`;
  tipEl.style.left = `${left}px`;
}

function show(el: HTMLElement) {
  if (cur === el) return;
  hide();
  const text = el.getAttribute('title');
  if (!text || !text.trim()) return;
  cur = el;
  el.dataset.tip = text;
  el.removeAttribute('title');
  if (!el.getAttribute('aria-label') && !(el.textContent || '').trim()) el.setAttribute('aria-label', text);
  timer = window.setTimeout(() => { if (cur === el && el.isConnected) place(el, text); }, DELAY);
}

export function installTooltips() {
  const target = (e: Event) => (e.target as HTMLElement | null)?.closest?.('[title]') as HTMLElement | null;
  document.addEventListener('mouseover', (e) => { const el = target(e); if (el) show(el); else if (cur && !cur.contains(e.target as Node)) hide(); }, true);
  document.addEventListener('mouseout', (e) => { if (cur && !cur.contains((e as MouseEvent).relatedTarget as Node)) hide(); }, true);
  document.addEventListener('focusin', (e) => { if (document.documentElement.classList.contains('kbd-nav')) { const el = target(e); if (el) show(el); } }, true);
  document.addEventListener('focusout', hide, true);
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}

/** F15：焦点框只在键盘操作时显示——按键时给 <html> 加 kbd-nav，鼠标按下时去掉 */
export function installFocusModality() {
  const html = document.documentElement;
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') html.classList.add('kbd-nav'); }, true);
  document.addEventListener('mousedown', () => html.classList.remove('kbd-nav'), true);
  document.addEventListener('pointerdown', () => html.classList.remove('kbd-nav'), true);
}
