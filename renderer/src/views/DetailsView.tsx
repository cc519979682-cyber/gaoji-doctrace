import React from 'react';
import type { DocModel } from '../lib/model';
import { blockText, countWords, docPlainText, fmtBytes, fmtDate } from '../lib/model';
import { t, tMeta, isEn } from '../lib/i18n';
import { Notice } from '../components/Panel';

const TYPE_NAME = (k: string) => ({ docx: t('Word 文档 (.docx)'), pdf: t('PDF 文档'), txt: t('纯文本') } as Record<string, string>)[k];

function stats(d: DocModel) {
  const text = docPlainText(d);
  const w = countWords(text);
  const nonEmpty = d.blocks.filter((b) => blockText(b).trim()).length;
  return {
    段落数: String(nonEmpty),
    标题数: String(d.blocks.filter((b) => b.kind === 'h').length),
    表格行数: String(d.blocks.filter((b) => b.kind === 'tr').length),
    列表项数: String(d.blocks.filter((b) => b.kind === 'li').length),
    字数: w.words.toLocaleString(),
    '字符数（含空格）': w.chars.toLocaleString(),
    '字符数（不含空格）': w.charsNoSpace.toLocaleString(),
  };
}

/** 2.0 F10：Word / TXT 的页数用图像模式在本机排出的页数；还没排版时提示去图像看 */
function pagesText(d: DocModel, laid?: number): string {
  if (d.pageCount && d.type === 'pdf') return String(d.pageCount);
  if (d.type === 'docx' || d.type === 'txt') return laid ? t('约 {n} 页（本机排版）', { n: laid }) : t('打开图像后可见');
  return d.pageCount ? String(d.pageCount) : tMeta('未知');
}

export function DetailsView({ A, B, laidA, laidB }: { A: DocModel; B: DocModel; laidA?: number; laidB?: number }) {
  const location = (d: DocModel) => d.file.traceSnapshot ? (isEn() ? 'Read-only snapshot' : '稿迹只读快照') : d.file.path;
  const sections: [string, [string, string, string, boolean?][]][] = [];
  sections.push([t('文件'), [
    [tMeta('文件名'), A.file.name, B.file.name],
    [tMeta('格式'), TYPE_NAME(A.type) || A.type, TYPE_NAME(B.type) || B.type],
    [tMeta('文件大小'), `${fmtBytes(A.file.size)}${t('（{n} 字节）', { n: A.file.size.toLocaleString() })}`, `${fmtBytes(B.file.size)}${t('（{n} 字节）', { n: B.file.size.toLocaleString() })}`],
    [tMeta('位置'), location(A), location(B)],
    [tMeta('创建时间'), A.file.traceSnapshot ? '—' : fmtDate(A.file.birthtime), B.file.traceSnapshot ? '—' : fmtDate(B.file.birthtime)],
    [tMeta('修改时间'), fmtDate(A.file.mtime), fmtDate(B.file.mtime)],
    ['SHA-256', A.sha256 || '', B.sha256 || '', true],
  ]]);
  const sa = stats(A), sb = stats(B);
  sections.push([t('内容统计'), [
    [tMeta('页数'), pagesText(A, laidA), pagesText(B, laidB)],
    ...Object.keys(sa).map((k) => [tMeta(k), (sa as any)[k], (sb as any)[k]] as [string, string, string]),
  ]]);
  const keys = [...new Set([...Object.keys(A.meta), ...Object.keys(B.meta)])];
  const metaRows = keys.map((k) => {
    const f = (d: DocModel) => { const v = d.meta[k]; if (v === undefined) return '—'; return /时间$/.test(k) && v ? fmtDate(v) : tMeta(v) || tMeta('（空）'); };
    return [tMeta(k), f(A), f(B)] as [string, string, string];
  });
  if (metaRows.length) sections.push([t('文档属性'), metaRows]);
  const identical = A.sha256 === B.sha256;
  return (
    <div className="scroll">
      <div className="details selectable">
        {identical && <Notice tone="ok" className="stack" title={t('两个文件的 SHA-256 完全一致，是同一个文件。')} />}
        <table>
          <thead><tr><th>{t('属性')}</th><th><span className={`badge ${A.type}`}>{A.type.toUpperCase()}</span> {t('原始文档')}</th><th><span className={`badge ${B.type}`}>{B.type.toUpperCase()}</span> {t('修改后文档')}</th></tr></thead>
          <tbody>
            {sections.map(([title, rows]) => (
              <React.Fragment key={title}>
                <tr className="sect"><th colSpan={3}>{title}</th></tr>
                {rows.map(([k, a, b, mono]) => {
                  const diff = a !== b && k !== tMeta('位置') && k !== tMeta('文件名');
                  return (
                    <tr key={k} className={diff ? 'diff' : ''}>
                      <th>{k}</th>
                      <td className={`a ${mono ? 'mono' : ''}`}>{a}</td>
                      <td className={`b ${mono ? 'mono' : ''}`}>{b}</td>
                    </tr>
                  );
                })}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
