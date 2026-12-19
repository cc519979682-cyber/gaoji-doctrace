import { useCallback, useContext, useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { FindAll } from '../components/FindBar';

type Span = { lo: number; hi: number };
type Sizes = { heights: Map<string, number>; unit: number };
const sizes = { plain: new WeakMap<object, Sizes>(), rich: new WeakMap<object, Sizes>() };
const selector = ':scope > [data-chunk]';

// 两个视图共享滚动与选区逻辑。各自保留行高估计、对齐方式和跳转目标。
export function useChunkViewport<C extends { units: number }>(
  scroller: RefObject<HTMLElement>, container: RefObject<HTMLElement>,
  result: object, mode: keyof typeof sizes, enabled: boolean,
  chunks: C[], key: (chunk: C) => string,
) {
  const [range, setRange] = useState({ lo: 0, hi: mode === 'plain' ? 1 : 0 });
  const [selection, setSelection] = useState<Span | 'all' | null>(null);
  const [width, setWidth] = useState(0);
  const [, setMeasured] = useState(0);
  const findAll = useContext(FindAll);
  const cache = sizes[mode];
  if (!cache.has(result)) cache.set(result, { heights: new Map(), unit: mode === 'plain' ? 20 : 26 });
  const metrics = cache.get(result)!;
  const heightKey = (c: C) => width + '|' + key(c);
  const estH = (c: C) => metrics.heights.get(heightKey(c)) ?? Math.round(c.units * metrics.unit);
  const visibleChunk = (i: number) => !enabled || findAll || selection === 'all' ||
    (i >= range.lo && i <= range.hi) || (selection && i >= selection.lo && i <= selection.hi);

  const recompute = useCallback(() => {
    const sc = scroller.current, kids = container.current?.querySelectorAll<HTMLElement>(selector);
    if (!sc || !kids?.length) return;
    const top = sc.scrollTop - sc.clientHeight, bottom = sc.scrollTop + sc.clientHeight * 2;
    let lo = -1, hi = -1;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i], y = el.offsetTop;
      if (y + el.offsetHeight >= top && y <= bottom) {
        if (lo < 0) lo = i;
        hi = i;
      }
    }
    if (lo < 0) lo = hi = kids.length - 1;
    setRange(r => (r.lo === lo && r.hi === hi ? r : { lo, hi }));
  }, [scroller, container]);

  useEffect(() => {
    const sc = scroller.current;
    if (!enabled || !sc) return;
    let raf = 0;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; recompute(); });
    };
    const observer = new ResizeObserver(() => {
      setWidth(Math.round(sc.clientWidth / 8) * 8);
      schedule();
    });
    sc.addEventListener('scroll', schedule, { passive: true });
    observer.observe(sc);
    return () => {
      sc.removeEventListener('scroll', schedule);
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [enabled, recompute, scroller]);

  // 选中时保留两端之间的块，全选时挂载全文，避免复制到占位符。
  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      const root = container.current, sel = window.getSelection();
      const r = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
      if (!root || !r?.intersectsNode(root)) { setSelection(null); return; }
      const chunkAt = (node: Node) => {
        const el = node instanceof Element ? node : node.parentElement;
        const c = el?.closest<HTMLElement>('[data-chunk]');
        return c && root.contains(c) ? Number(c.dataset.chunk) : null;
      };
      const a = chunkAt(r.startContainer), b = chunkAt(r.endContainer);
      if (a === null || b === null) { setSelection('all'); return; }
      const lo = Math.min(a, b), hi = Math.max(a, b);
      setSelection(s => s && s !== 'all' && s.lo === lo && s.hi === hi ? s : { lo, hi });
    };
    update();
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [enabled, container]);

  useLayoutEffect(() => {
    if (!enabled || !width || !container.current) return;
    let changed = false, sumH = 0, sumU = 0;
    container.current.querySelectorAll<HTMLElement>(selector + ':not([data-ph])').forEach(el => {
      const c = chunks[Number(el.dataset.chunk)];
      if (!c) return;
      const h = el.offsetHeight, k = heightKey(c);
      if (metrics.heights.get(k) !== h) { metrics.heights.set(k, h); changed = true; }
      sumH += h;
      sumU += c.units;
    });
    if (sumU && Math.abs(sumH / sumU - metrics.unit) > 0.05 * metrics.unit) {
      metrics.unit = sumH / sumU;
      changed = true;
    }
    if (changed) setMeasured(n => n + 1);
  });

  return { width, estH, visibleChunk, recompute };
}
