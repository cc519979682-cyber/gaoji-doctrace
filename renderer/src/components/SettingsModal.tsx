import React, { useEffect, useState } from 'react';
import { t, Lang, isEn, fmtShortDate } from '../lib/i18n';
import { isMac, kbd } from '../lib/platform';
import { initialsOf, refreshReviewIndex } from '../lib/review';
import { fmtBytes } from '../lib/model';
import { defaultKeywords } from '../lib/insight';
import { Modal } from './Modal';
import { Mascot } from './Mascot';
import { Dex, dexComplete } from './Dex';
import { resetMascot, mascotData } from '../lib/mascot/store';
import { Switch, Opt, Seg, Kbd, Info } from './ui';
import { TextInput } from './Form';
import { NameEditor } from './NameEditor';
import * as I from './icons';

declare const __APP_VERSION__: string;
export const APP_VERSION = 'v' + __APP_VERSION__;
const api = (window as any).api;

export interface SettingsValues {
  lang: Lang; theme: 'light' | 'dark'; paperFollowTheme: boolean; sound: boolean; celebrate: boolean; mascotWalk: boolean;
  reviewerName: string; reviewerInitials: string; authorName: string; commentAccepted: boolean;
  draftName: string; finalName: string;
  draftMissing: 'auto' | 'ask';
  riskMoney: boolean; riskDate: boolean; keywords: string[];
  /** 1.9.5：我方成员（批注作者是这些名字时算我方；审阅人自动算在内） */
  ourMembers: string[];
}
export type Tab = 'general' | 'review' | 'files' | 'risk' | 'keys' | 'storage' | 'about';

const SH = ({ id, children, info }: { id: string; children: React.ReactNode; info?: React.ReactNode }) => (
  <h3 className="set-sh" id={id}>{children}{info && <Info label={typeof children === 'string' ? children : ''}>{info}</Info>}</h3>
);

export function ShortcutRows() {
  const groups: [string, [string, string][]][] = [
    [t('通用'), [
      [t('打开原始文档'), kbd('mod+O')], [t('打开修改后文档'), kbd('mod+shift+O')],
      [t('新建比较'), kbd('mod+N')], [t('交换左右文档'), kbd('mod+shift+S')],
      [t('开始比较'), 'Enter'], [t('切换模式'), `${kbd('mod+1')} … ${kbd('mod+6')}`],
      [t('下一处 / 上一处差异'), 'J / K'], [t('查找'), kbd('mod+F')], [t('快捷键速查'), '?'],
      [t('收起 / 展开侧栏'), isMac ? '⌃⌘S' : 'Ctrl+Alt+S'], [t('收起 / 展开检查器'), isMac ? '⌥⌘I' : 'Ctrl+Alt+I'],
    ]],
    [t('修订审阅'), [
      [t('接受 / 拒绝'), 'A / R'], [t('标为待议'), 'H'], [t('写备注'), 'N'], [t('撤销上一次决定'), 'U'], [t('上一处 / 下一处'), '← / →'],
    ]],
  ];
  return (
    <div className="keys-table">
      {groups.map(([g, rows]) => (
        <React.Fragment key={g}>
          <div className="keys-group">{g}</div>
          {rows.map(([l, k]) => <div className="keys-row" key={l}><span className="kl">{l}</span><span className="kk"><Kbd>{k}</Kbd></span></div>)}
        </React.Fragment>
      ))}
    </div>
  );
}

function KeywordEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const parts = draft.split(/[,，、;；\s]+/).map((x) => x.trim()).filter(Boolean);
    if (parts.length) onChange([...new Set([...value, ...parts])]);
    setDraft('');
  };
  return (
    <div className="kw-editor">
      <div className="kws">
        {value.map((k) => (
          <span className="kw" key={k}>{k}<button className="kw-x" onClick={() => onChange(value.filter((x) => x !== k))} aria-label={t('删除关键词 {k}', { k })} title={t('删除')}><I.IconX /></button></span>
        ))}
        {!value.length && <span className="kw-empty">{t('还没有关键词')}</span>}
      </div>
      <div className="kw-add">
        <TextInput size="m" id="kw-input" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} placeholder={t('输入关键词，回车添加')} aria-label={t('添加关键词')} />
        <button className="btn" onClick={add} disabled={!draft.trim()}>{t('添加')}</button>
        <button className="btn plain" onClick={() => onChange(defaultKeywords(isEn()))}>{t('恢复默认')}</button>
      </div>
    </div>
  );
}


/** 1.9.5：我方成员（H4）。和“需要留意 · 关键词”同一套写法：胶囊 + 输入框 + 添加；审阅人固定在第一个、不能删 */
function MemberEditor({ value, onChange, reviewer, authors }: { value: string[]; onChange: (v: string[]) => void; reviewer: string; authors: string[] }) {
  const [draft, setDraft] = useState('');
  const norm = (x: string) => x.replace(/\s+/g, '').toLowerCase();
  const has = (x: string) => norm(x) === norm(reviewer) || value.some((y) => norm(y) === norm(x));
  const add = (names: string[]) => { const n = names.map((x) => x.trim()).filter((x) => x && !has(x)); if (n.length) onChange([...value, ...n]); };
  const sugg = authors.filter((x) => !has(x));
  return (
    <div className="kw-editor">
      <div className="kws">
        <span className="kw fixed">{t('{n}（审阅人）', { n: reviewer })}</span>
        {value.map((k) => (
          <span className="kw" key={k}>{k}<button className="kw-x" onClick={() => onChange(value.filter((x) => x !== k))} aria-label={t('从我方成员里去掉 {k}', { k })} title={t('删除')}><I.IconX /></button></span>
        ))}
      </div>
      <div className="kw-add">
        <TextInput size="m" id="our-input" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(draft.split(/[,，、;；]+/)); setDraft(''); } }} placeholder={t('输入姓名，回车添加')} aria-label={t('添加我方成员')} />
        <button className="btn" onClick={() => { add(draft.split(/[,，、;；]+/)); setDraft(''); }} disabled={!draft.trim()}>{t('添加')}</button>
      </div>
      {sugg.length > 0 && (
        <p className="set-hint">{t('从文件里读到的作者：')}{sugg.map((x, i) => <React.Fragment key={x}>{i > 0 && t('、')}<button type="button" className="link-btn" onClick={() => add([x])} title={t('加进我方成员')}>{x}</button></React.Fragment>)}{t('。点名字直接加进名单。')}</p>
      )}
    </div>
  );
}

/** 审阅记录的占用与手动清理（1.7.3）：不再自动删除，由用户决定 */
const DAY = 86400000;
function ReviewStorage() {
  const [u, setU] = useState<{ count: number; bytes: number; oldest: number } | null>(null);
  const [ask, setAsk] = useState<null | 'old' | 'all'>(null);
  const [msg, setMsg] = useState('');
  const load = () => api.reviewUsage?.().then(setU).catch(() => setU(null));
  const [lib, setLibU] = useState<{ files: number; bytes: number } | null>(null);
  useEffect(() => { load(); api.libUsage?.().then(setLibU).catch(() => {}); }, []);
  if (!api.reviewUsage) return null;
  const ix: Record<string, { updated: number }> = (() => { try { return api.reviewIndex() || {}; } catch { return {}; } })();
  const cutoff = Date.now() - 90 * DAY;
  const oldN = Object.values(ix).filter((x) => (x.updated || 0) < cutoff).length;
  const run = async (kind: 'old' | 'all') => {
    const r = await api.reviewClean(kind === 'all' ? { all: true } : { olderThan: cutoff });
    setAsk(null);
    refreshReviewIndex();
    if (r?.ok) { setU(r.usage); setMsg(t('已删除 {n} 组审阅记录', { n: r.n })); } else setMsg(t('没能删除：{e}', { e: r?.error || '' }));
  };
  const md = (ms: number) => { const d = new Date(ms); return isEn() ? fmtShortDate(ms) : t('{m}月{d}日', { m: d.getMonth() + 1, d: d.getDate() }); };
  return (
    <section className="set-sec review-storage" aria-labelledby="rv-s3">
      <SH id="rv-s3" info={t('都存在这台电脑的应用数据目录里，不会自动删除。删除模板或往来稿时，它的拷贝会一起清掉。')}>{t('本机保存的数据')}</SH>
      <div className="rs-list">
        <div className="rs-row"><span className="l">{t('审阅结论')}</span><span className="m">{u ? (u.count ? t('{n} 组 · {s} · 最早 {d}', { n: u.count, s: fmtBytes(u.bytes), d: md(u.oldest) }) : t('还没有')) : t('正在读取…')}</span></div>
        {lib && lib.files > 0 && <div className="rs-row"><span className="l">{t('模板和往来稿的文件拷贝')}</span><span className="m">{t('{n} 个 · {s}', { n: lib.files, s: fmtBytes(lib.bytes) })}</span></div>}
      </div>
      <small className="set-cap">{t('都在这台电脑上，不会自动删除。')}</small>
      {u && u.count > 0 && (ask ? (
        <div className="rs-ask" role="alert">
          <span>{ask === 'all' ? t('删除全部 {n} 组审阅记录？删除后不能恢复。', { n: u.count }) : t('删除 90 天前的 {n} 组审阅记录？删除后不能恢复。', { n: oldN })}</span>
          <span className="grow" />
          <button className="btn" onClick={() => setAsk(null)}>{t('取消')}</button>
          <button className="btn red" onClick={() => run(ask)}>{t('删除')}</button>
        </div>
      ) : (
        <div className="rs-acts">
          <button className="btn" disabled={!oldN} onClick={() => { setMsg(''); setAsk('old'); }}>{t('清理 90 天前的记录（{n} 组）', { n: oldN })}</button>
          <button className="btn danger-outline" onClick={() => { setMsg(''); setAsk('all'); }}>{t('全部清空…')}</button>
        </div>
      ))}
      {msg && <small role="status" className="set-cap">{msg}</small>}
    </section>
  );
}

export function SettingsModal({ v, set, onClose, initialTab = 'general', sample, authors = [] }: {
  sample?: string;
  /** 1.9.5：当前两份文件里读到的批注作者 */
  authors?: string[];
  v: SettingsValues; set: <K extends keyof SettingsValues>(k: K, val: SettingsValues[K]) => void; onClose: () => void;
  initialTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [resetDone, setResetDone] = useState(false);
  const tabs: [Tab, string, React.ReactNode][] = [
    ['general', t('通用'), <I.IconGear key="g" />], ['review', t('审阅'), <I.IconOk key="r" />], ['files', isEn() ? 'Redlines' : t('审阅稿与定稿'), <I.IconFileCheck key="f" />], ['risk', t('需要留意'), <I.IconWarn key="w" />],
    ['keys', t('快捷键'), <I.IconKeyboard key="k" />], ['storage', t('存储'), <I.IconStorage key="s" />], ['about', isEn() ? 'About' : '关于', <I.IconRefresh key="a" />],
  ];
  return (
    <Modal title={t('设置')} onClose={onClose} className="settings-modal">
      <div className="set-grid">
        <div className="set-tabs" role="tablist" aria-orientation="vertical">
          {tabs.map(([k, label, icon]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} autoFocus={k === initialTab} tabIndex={tab === k ? 0 : -1} onClick={(e) => { setTab(k); e.currentTarget.focus(); }}>{icon}<span>{label}</span></button>
          ))}
        </div>
        <div className="set-pane" role="tabpanel">
          {tab === 'general' && (
            <>
              <SH id="gn-s1">{t('界面')}</SH>
              <Opt label={t('语言 / Language')}><Seg value={v.lang} options={[['zh', '中文'], ['en', 'English']]} onChange={(x) => set('lang', x as Lang)} /></Opt>
              <Opt label={t('外观')}><Seg value={v.theme} options={[['light', t('浅色')], ['dark', t('深色')]]} onChange={(x) => set('theme', x as 'light' | 'dark')} /></Opt>
              <Opt label={t('深色模式下的文档纸张')} hint={t('保持浅色时，和打印出来的合同一致，Word 与 PDF 两侧也一致')}>
                <Seg value={v.paperFollowTheme ? 'dark' : 'light'} options={[['light', t('保持浅色')], ['dark', t('跟随主题')]]} onChange={(x) => set('paperFollowTheme', x === 'dark')} />
              </Opt>
              <SH id="gn-s2">{t('提示与陪伴')}</SH>
              <Opt label={t('音效')} hint={t('审阅修订时的轻提示音')}><Switch on={v.sound} onChange={(x) => set('sound', x)} label={t('音效')} /></Opt>
              <Opt label={t('审阅完成时放彩纸')}><Switch on={v.celebrate} onChange={(x) => set('celebrate', x)} label={t('审阅完成时放彩纸')} /></Opt>
              {/* 1.9：说明只写一行，细节放进 ⓘ */}
              <Opt label={t('让对对出来走走')} hint={<>{t('首页、审阅过半和完成时出来打个招呼')}<Info label={t('让对对出来走走')}>{t('节日装扮和彩蛋也跟着这个开关。关掉后只在第一次用的首页、比较中、出错和完成时出现，不带新动作和道具。系统开启“减少动态效果”时只显示静态图。')}</Info></>}>
                <Switch on={v.mascotWalk} onChange={(x) => set('mascotWalk', x)} label={t('让对对出来走走')} />
              </Opt>
            </>
          )}
          {tab === 'review' && (
            <div className="set-review">
              <section className="set-sec" aria-labelledby="rv-s1">
                <SH id="rv-s1">{t('审阅人')}</SH>
                <div className="field-row">
                  <div className="field grow"><label htmlFor="rv-name">{t('姓名')}<Info label={t('姓名')}>{t('审阅稿里的修订和批注、导出的报告都署这个名字。改名后，已经做过的决定也会改用新名字。')}</Info></label><TextInput size="l" id="rv-name" value={v.reviewerName} onChange={(e) => { set('reviewerName', e.target.value); if (!v.reviewerInitials || v.reviewerInitials === initialsOf(v.reviewerName)) set('reviewerInitials', initialsOf(e.target.value)); }} /></div>
                  <div className="field narrow"><label htmlFor="rv-ini">{t('缩写')}</label><TextInput size="l" id="rv-ini" value={v.reviewerInitials} maxLength={4} onChange={(e) => set('reviewerInitials', e.target.value)} /></div>
                </div>
                <div className="field">
                  <label htmlFor="rv-author">{t('修订作者的默认名称')}<Info label={t('修订作者的默认名称')}>{t('Word 里的修订记的是“谁改了文字”，也就是对方。导出时还可以按文件单独改。')}</Info></label>
                  <TextInput size="l" id="rv-author" value={v.authorName} placeholder={t('从对方文件读取，读不到时用“修改方”')} onChange={(e) => set('authorName', e.target.value)} />
                </div>
                <Opt label={t('接受的修订也加批注')} hint={t('关掉后，只有拒绝和待议带批注')}><Switch on={v.commentAccepted} onChange={(x) => set('commentAccepted', x)} label={t('接受的修订也加批注')} /></Opt>
              </section>
              <section className="set-sec" aria-labelledby="rv-s3">
                <SH id="rv-s3" info={t('Word 批注的作者是这些名字时算我方（审阅人自动算在内），其他人算对方。个别批注可以在批注卡片里改归属，只影响那一对文件。名单只在本机保存。')}>{t('我方成员')}</SH>
                <p className="set-desc">{t('Word 批注的作者是这些名字时算我方（审阅人自动算在内）。只在本机保存。')}</p>
                <MemberEditor value={v.ourMembers} onChange={(x) => set('ourMembers', x)} reviewer={v.reviewerName.trim() || t('审阅人')} authors={authors} />
              </section>
            </div>
          )}
          {tab === 'files' && (
            <div className="set-review">
              <section className="set-sec" aria-labelledby="rv-s2">
                <SH id="rv-s2" info={<>{t('“对方文件名”会去掉 DocDiff 加过的后缀（-我方意见、-定稿）。')}<br />{t('“版本号”只在往来稿里有值；没有值时，连同旁边的“-”一起省掉。')}<br />{t('审阅稿要发回给对方，名字里别写只给自己看的内容。')}</>}>{t('文件名')}</SH>
                <NameEditor id="rv-draft" label={t('审阅稿文件名')} value={v.draftName} fallback={t('{name}-我方意见')} sample={sample || t('对方的文件.docx')} vars={{ ver: 'V4', who: v.reviewerName }} onChange={(x) => set('draftName', x)} />
                <NameEditor id="rv-final" label={t('定稿文件名')} value={v.finalName} fallback={t('{name}-定稿')} sample={sample || t('对方的文件.docx')} vars={{ ver: 'V4', who: v.reviewerName }} onChange={(x) => set('finalName', x)} />
              </section>
              <section className="set-sec" aria-labelledby="rv-s4">
                <SH id="rv-s4" info={<>{t('在修订审阅里点“生成审阅稿”才会生成；同一对文件开始后，每个决定自动同步。往来稿的新一轮要再点一次。')}<br />{t('下面的选择只对已经开始过审阅稿的那一对文件生效。')}</>}>{t('审阅稿')}</SH>
                <div className="field">
                  <label>{t('以前的审阅稿被删了或挪走了')}</label>
                  <Seg full value={v.draftMissing || 'auto'} onChange={(x) => set('draftMissing', x)} label={t('以前的审阅稿被删了或挪走了')} options={[['auto', t('自动重新生成')], ['ask', t('先问我')]]} />
                  <small>{v.draftMissing === 'ask' ? t('工具栏的“审阅稿”会显示“不见了”，你点“重新生成”才生成。') : t('按 DocDiff 里的决定重建，在 Word 里直接改的内容不会保留。')}</small>
                </div>
              </section>
            </div>
          )}
          {tab === 'storage' && <div className="set-review"><ReviewStorage />
            <Opt label={t('重置对对图鉴')} hint={t('清空见过的对对和比较次数，只影响这台电脑')}>
              <button type="button" className="btn sm" onClick={() => { resetMascot(); setResetDone(true); }} disabled={resetDone}>{resetDone ? t('已重置') : t('重置')}</button>
            </Opt>
          </div>}
          {tab === 'risk' && (
            <>
              <SH id="rk-s1" info={t('比较完成后，命中下面规则的变化会放在右栏最上方的「需要留意」里。判断完全靠规则，离线完成。')}>{t('置顶到「需要留意」的变化')}</SH>
              <Opt label={t('金额与付款')} hint={t('价款、比例、付款节点的变化，并算出变化幅度')}><Switch on={v.riskMoney} onChange={(x) => set('riskMoney', x)} label={t('金额与付款')} /></Opt>
              <Opt label={t('日期与期限')} hint={t('签订日期、服务期限、付款天数等')}><Switch on={v.riskDate} onChange={(x) => set('riskDate', x)} label={t('日期与期限')} /></Opt>
              <div className="field">
                <label htmlFor="kw-input">{t('自定义关键词')}</label>
                <KeywordEditor value={v.keywords} onChange={(x) => set('keywords', x)} />
                <small>{t('变化本身或所在条款的标题包含这些词，就会被置顶。')}</small>
              </div>
            </>
          )}
          {tab === 'keys' && <><p className="keys-note top">{t('随时按 ? 打开这张表。')}</p><ShortcutRows /></>}
          {tab === 'about' && (
            <>
              <b>稿迹 {APP_VERSION}</b>
              <div className="set-about">{isEn() ? 'Local comparison powered by DocDiff. Network update checks are disabled.' : '采用 DocDiff 本地对比引擎，已关闭联网检查更新。'}</div>
              <DiffyBirthday />
              {/* 1.9 · M13：关掉“让对对出来走走”时图鉴仍可查看 */}
              <Dex />
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** 1.9.3（F12）：按 ? 弹出的快捷键速查，和 设置 · 快捷键 同一张表 */
export function KeysModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={t('快捷键')} onClose={onClose} className="keys-dlg" footer={<button className="btn primary" autoFocus onClick={onClose}>{t('知道了')}</button>}>
      <ShortcutRows />
      <p className="keys-note">{t('在 设置 · 快捷键 里也能看到这张表。')}</p>
    </Modal>
  );
}

/** 1.9.1：对对的生日（本机第一次打开的日期）；52 个都见过以后，旁边是金色描边的对对 */
function DiffyBirthday() {
  const d = new Date(mascotData().since);
  const date = isEn() ? new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }).format(d) : t('{y} 年 {m} 月 {d} 日', { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
  const gold = dexComplete();
  return (
    <div className={`about-diffy${gold ? ' gold' : ''}`}>
      {gold && <Mascot size={64} pose={{ gold: true, mood: 'cheer', props: ['stars'] }} />}
      <span>{t('对对从 {d} 开始陪你', { d: date })}</span>
    </div>
  );
}
