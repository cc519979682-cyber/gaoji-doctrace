import { useEffect, useMemo, useState } from 'react';
import type { Sec } from '../lib/model';
import type { DiffResult } from '../lib/engine';
import { t } from '../lib/i18n';

const LABEL: Record<Sec, string> = { header: '页眉', body: '正文', footnote: '脚注', footer: '页脚' };

export interface SecHeadProps { sec: Sec; n: number; open: boolean; onToggle: () => void; span?: boolean; reviewed?: number }

/** 区段标题条：页眉 / 正文 / 脚注 / 页脚，带差异数，可以折叠 */
/** 2.0.0 打磨 P4：分区折叠——收起时这一段先淡出上移再隐藏；展开后新出现的行淡入下移。行是虚拟列表的兄弟节点，所以直接按 DOM 找。 */
function rowsAfter(head: HTMLElement | null) { const out: HTMLElement[] = []; let n = head?.nextElementSibling as HTMLElement | null; while (n && !n.classList.contains('sec-head') && out.length < 120) { out.push(n); n = n.nextElementSibling as HTMLElement | null; } return out; }
const ANIM = 'max-height var(--dur-advance) var(--ease), opacity var(--dur-advance) var(--ease), margin var(--dur-advance) var(--ease), padding var(--dur-advance) var(--ease)';
function squash(r: HTMLElement) { r.style.maxHeight = '0px'; r.style.opacity = '0'; r.style.marginTop = '0px'; r.style.marginBottom = '0px'; r.style.paddingTop = '0px'; r.style.paddingBottom = '0px'; }
function clear(r: HTMLElement) { for (const k of ['maxHeight', 'opacity', 'marginTop', 'marginBottom', 'paddingTop', 'paddingBottom', 'overflow', 'transition'] as const) (r.style as any)[k] = ''; }
function animToggle(head: HTMLElement | null, open: boolean, toggle: () => void) {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) { toggle(); return; }
  if (open) {
    const rows = rowsAfter(head);
    rows.forEach((r) => { r.style.maxHeight = `${r.offsetHeight}px`; r.style.overflow = 'hidden'; });
    void head?.offsetHeight;
    rows.forEach((r) => { r.style.transition = ANIM; squash(r); });
    setTimeout(() => { toggle(); requestAnimationFrame(() => rows.forEach(clear)); }, 220);
    return;
  }
  toggle();
  requestAnimationFrame(() => {
    const rows = rowsAfter(head);
    const hs = rows.map((r) => r.offsetHeight);
    rows.forEach((r) => { r.style.overflow = 'hidden'; squash(r); });
    void head?.offsetHeight;
    rows.forEach((r, k) => { r.style.transition = ANIM; clear(r); r.style.overflow = 'hidden'; r.style.transition = ANIM; r.style.maxHeight = `${hs[k]}px`; });
    setTimeout(() => rows.forEach(clear), 260);
  });
}

export function SecHead({ sec, n, open, onToggle, span, reviewed }: SecHeadProps) {
  // 2.0 F16：修订审阅里审过后写「17 处 · 已审 17」，灰字；没审时仍是红字原始计数
  const rv = reviewed !== undefined && reviewed > 0;
  return (
    <div className={`sec-head${span ? ' span' : ''}${n && !rv ? ' has' : ''}`} data-sec={sec}>
      <button type="button" className="sec-toggle" aria-expanded={open} onClick={(e) => { e.stopPropagation(); animToggle(e.currentTarget.closest('.sec-head') as HTMLElement, open, onToggle); }}>
        <span className={`chev ${open ? 'open' : ''}`} aria-hidden="true">›</span>
        <b>{t(LABEL[sec])}</b>
        <span className={`sec-n${rv ? ' reviewed' : ''}`}>{!n ? t('无差异') : rv ? t('{n} 处 · 已审 {k}', { n, k: reviewed }) : t('{n} 处差异', { n })}</span>
      </button>
    </div>
  );
}

/**
 * 文档里有页眉 / 页脚 / 脚注时，在每个区段开头插一条标题。
 * 没有差异的非正文区段默认收起；选中某处变更时自动展开它所在的区段。
 */
export function useSections(res: DiffResult, decided?: (cid: number) => boolean) {
  const info = useMemo(() => {
    const has = res.rows.some((r) => r.sec && r.sec !== 'body');
    const count = new Map<Sec, number>();
    for (const c of res.changes) count.set(c.sec || 'body', (count.get(c.sec || 'body') || 0) + 1);
    const starts = new Map<number, Sec>();
    let prev: Sec | null = null;
    res.rows.forEach((r, i) => { const s = r.sec || 'body'; if (has && s !== prev) { starts.set(i, s); prev = s; } });
    return { has, count, starts };
  }, [res]);
  const [closed, setClosed] = useState<Set<Sec>>(new Set());
  useEffect(() => {
    const c = new Set<Sec>();
    for (const s of info.starts.values()) if (s !== 'body' && !info.count.get(s)) c.add(s);
    setClosed(c);
  }, [info]);
  const toggle = (s: Sec) => setClosed((x) => { const y = new Set(x); y.has(s) ? y.delete(s) : y.add(s); return y; });
  return {
    has: info.has,
    hidden: (s?: Sec) => closed.has(s || 'body'),
    reveal: (s?: Sec) => { const k = s || 'body'; if (closed.has(k)) setClosed((x) => { const y = new Set(x); y.delete(k); return y; }); },
    headAt: (i: number): SecHeadProps | null => {
      const s = info.starts.get(i);
      if (!s) return null;
      const reviewed = decided ? res.changes.filter((c) => (c.sec || 'body') === s && decided(c.id)).length : undefined;
      return { sec: s, n: info.count.get(s) || 0, open: !closed.has(s), onToggle: () => toggle(s), reviewed };
    },
  };
}
