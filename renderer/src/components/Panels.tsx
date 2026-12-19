import * as I from './icons';
import React from 'react';
import type { ChangeKind } from '../lib/engine';
import type { ScopeInfo } from '../lib/scope';
import { t } from '../lib/i18n';

export const KIND_ORDER: ChangeKind[] = ['del', 'ins', 'mod', 'fmt', 'move'];
const KIND_NAME: Record<ChangeKind, string> = { del: '删除', ins: '新增', mod: '修改', fmt: '格式', move: '移动' };
const KIND_HINT: Record<ChangeKind, string> = { del: '删除线', ins: '下划线', mod: '删除线 + 下划线', fmt: '虚线下划线', move: '双线' };

export type Filter = 'all' | ChangeKind | 'risk' | 'cm';

/**
 * 筛选片（规范 3.0）：检查器里唯一的筛选入口，同时就是“差异概览”的计数。
 * 一次只选一个；再点一次已选的回到“全部”。数量为 0 的类别不出现。
 */
export function FilterChips({ stats, risks, comments = 0, value, onChange, riskOn = false, onRisk }: { stats: Record<ChangeKind, number>; risks: number; /** 1.9.5：「批注 N」，0 不显示 */ comments?: number; value: Filter; onChange: (f: Filter) => void; riskOn?: boolean; onRisk?: (v: boolean) => void }) {
  // 2.0.0 打磨 L2：第 1 行「全部 + 类型」（色点 + 数字，悬停写名称），第 2 行标记（需要留意、批注）；「需要留意」可以和类型叠加
  const total = KIND_ORDER.reduce((n, k) => n + (stats[k] || 0), 0);
  const pick = (f: Filter) => onChange(value === f ? 'all' : f);
  const allOn = (value === 'all' || value === 'risk') && !riskOn;
  return (
    <div className="chips two-row">
      <div className="chips-row" role="group" aria-label={t('按类型筛选')}>
        <button type="button" className={`fchip ${allOn ? 'on' : ''}`} aria-pressed={allOn} onClick={() => { onChange('all'); onRisk?.(false); }}>{t('全部')}<span className="c">{total}</span></button>
        {KIND_ORDER.filter((k) => stats[k]).map((k) => (
          <button key={k} type="button" className={`fchip kind ${value === k ? 'on' : ''}`} aria-pressed={value === k} onClick={() => pick(k)}
            aria-label={t('{k} {n} 处', { k: t(KIND_NAME[k]), n: stats[k] })}
            title={t('{k}：{h}。点一下只看这一类', { k: t(KIND_NAME[k]), h: t(KIND_HINT[k]) })}>
            <span className={`fdot k-${k}`} aria-hidden="true" /><span className="c">{stats[k]}</span>
          </button>
        ))}
      </div>
      {(risks > 0 || comments > 0) && (
        <div className="chips-row" role="group" aria-label={t('按标记筛选')}>
          {risks > 0 && (
            <button type="button" className={`fchip warn ${riskOn ? 'on' : ''}`} aria-pressed={riskOn} onClick={() => onRisk?.(!riskOn)}
              title={t('命中金额、期限、关键词规则的差异；可以和上面的类型一起用')}>
              <span className="fwarn" aria-hidden="true">⚠</span>{t('需要留意')}<span className="c">{risks}</span>
            </button>
          )}
          {comments > 0 && (
            <button type="button" className={`fchip cm ${value === 'cm' ? 'on' : ''}`} aria-pressed={value === 'cm'} onClick={() => { if (value !== 'cm') onRisk?.(false); pick('cm'); }}
              title={t('文档里已有的批注：对方没解决的和我方的。点一下只看批注')}>
              <I.IconComment size={14} />{t('批注')}<span className="c">{comments}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 一行话说清这次比较了什么（检查器底部的“比较范围”摘要） */
export function scopeLine(scope: ScopeInfo): string {
  const base = `${scope.compared.join(t('、'))} · ${scope.conditions[0]}`;
  return scope.notCompared.length ? t('{c} · {n} 项未比较', { c: base, n: scope.notCompared.length }) : base;
}

/** 比较范围（比对凭证）：弹出层里的完整内容 */
export function ScopeBody({ scope }: { scope: ScopeInfo }) {
  return (
      <dl className="scope">
        <dt>{t('已比较')}</dt><dd>{scope.compared.join(t('、'))}</dd>
        {scope.notCompared.length > 0 && <><dt>{t('未比较')}</dt><dd>{scope.notCompared.map((x) => <span key={x} className="scope-item">{x}</span>)}</dd></>}
        <dt>{t('条件')}</dt><dd>{scope.conditions.join(t('；'))}</dd>
        <dt>{t('对齐')}</dt><dd>{scope.alignment}</dd>
        {scope.files.map((f) => <React.Fragment key={f.side}><dt>{f.side}</dt><dd><span className="mono" title={f.sha}>SHA-256 {f.sha.slice(0, 12)}…</span><br />{f.source}</dd></React.Fragment>)}
      </dl>
  );
}
