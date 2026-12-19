import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dec } from '../lib/review';
import type { Change } from '../lib/engine';
import type { DecMap } from '../lib/review';
import type { Risk } from '../lib/insight';
import { t } from '../lib/i18n';
import { noteText, riskTag } from '../lib/describe';
import { groupChanges } from '../lib/report';
import type { CmThread } from '../lib/comments';
import * as I from './icons';

const KINDS: Record<string, string> = { del: '删除', ins: '新增', mod: '修改', fmt: '格式', move: '移动' };
export const KIND_LABEL = new Proxy({} as Record<string, string>, { get: (_, k: string) => t(KINDS[k] || k) });
const VERDICT: Record<string, string> = { a: '已接受', r: '已拒绝', h: '待议' };
const plain = (c: Change) => (c.kind === 'mod' ? `${short(c.before, 40)} → ${short(c.after, 40)}` : short(c.kind === 'ins' ? c.after : c.before, 80));

const PAGE = 400;
const FIRST = 60;
const hhmm = (ts: number) => { const d = new Date(ts); const p = (x: number) => String(x).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}`; };

/**
 * 差异清单（规范 3.0 · 行）：检查器的主体。行高 40、圆角 12；前置 22px 编号圆（审阅后变成 ✓ / ✕ / ?），
 * 文字单行，行尾只放“需要留意”的 ⚠。悬停时通知纸面描边（onHover），点击选中。
 */
export function ChangeList({ changes, all, sel, onSel, onHover, decisions, clauses, risks, grouped = true, cmBy }: {
  changes: Change[]; all: Change[]; sel: number | null; onSel: (id: number) => void; onHover?: (id: number | null) => void;
  decisions?: DecMap; clauses: Map<number, string | null>; risks: Map<number, Risk>; grouped?: boolean;
  /** 1.9.5：有批注的差异行尾多一个小批注标 */
  cmBy?: Map<number, CmThread[]>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // 1.7.4：换筛选时先画前 FIRST 条，之后每帧补一批到 PAGE 条。一次换掉 400 行（约 2000 个节点）要 150 ms 以上，
  // 分批后点筛选的反馈在一帧内出现，列表在随后几帧里补齐，内容和以前完全一样。
  const [limit, setLimit] = useState(FIRST);
  const [cap, setCap] = useState(PAGE);
  useEffect(() => { setLimit(FIRST); setCap(PAGE); }, [changes]);
  useEffect(() => {
    if (limit >= Math.min(cap, changes.length)) return;
    let t: any = 0;
    const id = requestAnimationFrame(() => { t = setTimeout(() => setLimit((l) => Math.min(cap, l + FIRST)), 0); });
    return () => { cancelAnimationFrame(id); clearTimeout(t); };
  }, [limit, cap, changes]);
  const order = useMemo(() => new Map(all.map((c, i) => [c.id, i + 1])), [all]);
  useEffect(() => {
    if (sel == null) return;
    const idx = changes.findIndex((c) => c.id === sel);
    if (idx >= limit) { const c = Math.max(cap, Math.ceil((idx + 1) / PAGE) * PAGE); setCap(c); setLimit(Math.min(c, idx + FIRST)); }
    // 只滚动列表自己，不要连带把整个右栏滚走
    requestAnimationFrame(() => {
      const list = ref.current;
      const el = list?.querySelector(`[data-chg="${sel}"]`) as HTMLElement | null;
      if (!list || !el) return;
      const lr = list.getBoundingClientRect(), er = el.getBoundingClientRect();
      const head = 32; // 吸顶的分组标题
      if (er.top < lr.top + head) list.scrollTop -= lr.top + head - er.top;
      else if (er.bottom > lr.bottom) list.scrollTop += er.bottom - lr.bottom + 4;
    });
  }, [sel]);
  // 大量重复的同一种改动（例如全文把“违约”换成“赔偿”）先列出来，免得在几千条里翻
  const patterns = useMemo(() => {
    if (changes.length < 300) return [];
    const m = new Map<string, { c: Change; n: number }>();
    for (const c of changes) {
      const k = `${c.kind}|${c.before}|${c.after}`;
      const e = m.get(k);
      if (e) e.n++; else m.set(k, { c, n: 1 });
    }
    return [...m.values()].filter((x) => x.n >= 10).sort((a, b) => b.n - a.n).slice(0, 6);
  }, [changes]);
  const groups = useMemo(() => (grouped ? groupChanges(changes.slice(0, limit), clauses) : [{ title: '', items: changes.slice(0, limit) }]), [changes, clauses, limit, grouped]);
  if (!changes.length) return <div className="dlist-empty">{t('没有符合筛选条件的差异')}</div>;
  const hovRef = useRef(onHover); hovRef.current = onHover;
  const hov = useCallback((id: number | null) => hovRef.current?.(id), []);
  return (
    <div className="dlist" ref={ref} onMouseLeave={() => hov(null)}>
      {patterns.length > 0 && (
        <div className="dgroup">
          <div className="grp">{t('重复出现的差异')}</div>
          {patterns.map(({ c, n }) => (
            <button key={c.id} type="button" className="drow" onClick={() => onSel(c.id)} onMouseEnter={() => hov(c.id)}>
              <span className={`nb k-${c.kind}`} aria-hidden="true">{n > 99 ? '99+' : n}</span>
              <span className="tx">{c.kind === 'mod' ? <><del>{short(c.before, 20)}</del><span className="arrow">→</span><ins>{short(c.after, 20)}</ins></> : c.kind === 'del' ? <del>{short(c.before, 30)}</del> : <ins>{short(c.after, 30)}</ins>}</span>
              <span className="meta">×{n}</span>
            </button>
          ))}
        </div>
      )}
      {groups.map((g, gi) => (
        <div className="dgroup" key={gi + g.title}>
          {g.title && <div className="grp" title={g.title}>{g.title}</div>}
          {g.items.map((c) => <DRow key={c.id} c={c} n={order.get(c.id) ?? 0} isSel={c.id === sel} d={decisions?.[c.id]} risk={risks.get(c.id)} onSel={onSel} hov={hov} cms={cmBy?.get(c.id)} />)}
        </div>
      ))}
      {changes.length > cap && limit >= cap && <button className="btn sm plain block" onClick={() => setCap((c) => c + PAGE)}>{t('再显示 {n} 处', { n: Math.min(PAGE, changes.length - cap) })}</button>}
    </div>
  );
}

export function short(s: string, n = 90) {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** 清单的一行（1.7.4 按值比较）：J / K 换选中时只有前后两行重新渲染 */
const DRow = React.memo(function DRow({ c, n, isSel, d, risk, onSel, hov, cms }: { c: Change; n: number; isSel: boolean; d?: Dec; risk?: Risk; onSel: (id: number) => void; hov: (id: number | null) => void; cms?: CmThread[] }) {
  const rec = d?.v ? `${t(VERDICT[d.v])}${d.by ? ' · ' + d.by : ''}${d.at ? ' · ' + hhmm(d.at) : ''}${d.note ? ' · ' + d.note : ''}` : '';
  return (
    <button type="button" data-chg={c.id} className={`drow k-${c.kind} ${isSel ? 'sel' : ''} ${d?.v ? 'done v-' + d.v : ''}`}
      onClick={() => onSel(c.id)} onMouseEnter={() => hov(c.id)} onFocus={() => hov(c.id)} aria-current={isSel}
      title={[`${t('第 {i} 处', { i: n })} · ${KIND_LABEL[c.kind]}`, rec, risk ? `${t('需要留意')}：${riskTag(risk)}` : ''].filter(Boolean).join('\n')}
      aria-label={`${KIND_LABEL[c.kind]}：${plain(c)}${rec ? '，' + rec : ''}`}>
      <span className={`nb k-${c.kind} ${d?.v ? 'v-' + d.v : ''}`} aria-hidden="true">{d?.v === 'a' ? '✓' : d?.v === 'r' ? '✕' : d?.v === 'h' ? '?' : n}</span>
      <span className="tx">
        {c.kind === 'fmt' ? (<><em>{noteText(c)}</em>{short(c.before, 60) || t('（段落）')}</>) :
         c.kind === 'move' ? (<><em>{t('整段换了位置')}</em>{short(c.before, 60)}</>) :
         c.desc?.k === 'rewrite' ? (<><em>{noteText(c)}</em><del>{short(c.before, 24)}</del><span className="arrow">→</span><ins>{short(c.after, 24)}</ins></>) :
         c.kind === 'mod' ? (<><del>{short(c.before, 40)}</del><span className="arrow">→</span><ins>{short(c.after, 40)}</ins></>) :
         c.kind === 'del' ? <del>{short(c.before, 80)}</del> : <ins>{short(c.after, 80)}</ins>}
      </span>
      {d?.note && <span className="meta note" aria-hidden="true">✎</span>}
      {risk && <span className="rk" aria-hidden="true">⚠<span>{riskTag(risk)}</span></span>}
      {cms && cms.length > 0 && (
        // 点行尾的批注标：打开批注卡片（不改变当前选中的差异）；按钮里不能再套按钮，用 span，由画布外层统一处理
        <span className={`cm-pin static ${cms.some((x) => x.owner === 'theirs') ? 'theirs' : 'ours'}`} data-cmk={cms.map((x) => x.key).join(' ')} data-cm-only="1" title={t('{n} 条批注', { n: cms.length })}>
          <I.IconComment size={14} /><span>{cms.length}</span>
        </span>
      )}
    </button>
  );
});
