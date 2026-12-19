import React from 'react';
const S = (p: { d: React.ReactNode; size?: number; vb?: string }) => (
  <svg width={p.size || 20} height={p.size || 20} viewBox={p.vb || '0 0 16 16'} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">{p.d}</svg>
);
export const IconUpload = () => <S d={<><path d="M8 10V2.5M5 5.5l3-3 3 3" /><path d="M2.5 10.5v2c0 .6.4 1 1 1h9c.6 0 1-.4 1-1v-2" /></>} />;
export const IconSwap = () => <S d={<><path d="M2.5 5.5h10M10 3l2.5 2.5L10 8" /><path d="M13.5 10.5h-10M6 8l-2.5 2.5L6 13" /></>} />;
export const IconSun = () => <S d={<><circle cx="8" cy="8" r="3" /><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1" /></>} />;
export const IconMoon = () => <S d={<path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" />} />;
export const IconSearch = () => <S d={<><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></>} />;
export const IconUp = () => <S d={<path d="M4 10l4-4 4 4" />} />;
export const IconDown = () => <S d={<path d="M4 6l4 4 4-4" />} />;
export const IconCheck = () => <S d={<path d="M3 8.5l3 3 7-7" />} />;
export const IconX = () => <S d={<path d="M4 4l8 8M12 4l-8 8" />} />;
export const IconExport = () => <S d={<><path d="M8 2.5V10M5 7l3 3 3-3" /><path d="M2.5 10.5v2c0 .6.4 1 1 1h9c.6 0 1-.4 1-1v-2" /></>} />;
export const IconPlusDoc = () => <S d={<path d="M8 3v10M3 8h10" />} />;
export const IconEdit = () => <S d={<path d="M10.5 2.5l3 3L6 13H3v-3z" />} />;

// ---------- 彩色模式图标（Duolingo 风格） ----------
const C = ({ children }: { children: React.ReactNode }) => <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden>{children}</svg>;
export const ModeRich = () => (
  <C><rect x="5" y="3" width="22" height="26" rx="5" fill="#1cb0f6" /><rect x="5" y="3" width="22" height="23" rx="5" fill="#49c0f8" />
    <rect x="9" y="8" width="14" height="3" rx="1.5" fill="#fff" /><rect x="9" y="13.5" width="9" height="3" rx="1.5" fill="#ffb1b1" /><rect x="9" y="19" width="12" height="3" rx="1.5" fill="#b8f28b" /></C>
);
export const ModePlain = () => (
  <C><rect x="4" y="4" width="24" height="24" rx="6" fill="#afafaf" /><rect x="4" y="4" width="24" height="21" rx="6" fill="#e5e5e5" />
    <rect x="8" y="9" width="3" height="3" rx="1" fill="#afafaf" /><rect x="13" y="9" width="11" height="3" rx="1.5" fill="#777" />
    <rect x="8" y="15" width="3" height="3" rx="1" fill="#afafaf" /><rect x="13" y="15" width="7" height="3" rx="1.5" fill="#777" /></C>
);
export const ModeRedline = () => (
  <C><rect x="4" y="4" width="24" height="24" rx="6" fill="#e5b400" /><rect x="4" y="4" width="24" height="21" rx="6" fill="#ffc800" />
    <rect x="8" y="9" width="16" height="3" rx="1.5" fill="#fff" /><path d="M8 17.5 h11" stroke="#ff4b4b" strokeWidth="3" strokeLinecap="round" />
    <path d="M18 21 l6 -9 2 1.4 -6 9 -2.6 1z" fill="#4b4b4b" /></C>
);
export const ModeImage = () => (
  <C><rect x="3" y="5" width="26" height="22" rx="5" fill="#1899d6" /><rect x="3" y="5" width="26" height="19" rx="5" fill="#84d8ff" />
    <circle cx="22" cy="11" r="3" fill="#ffc800" /><path d="M3 20 l8 -7 7 6 4 -3 7 6 v0 a5 5 0 0 1 -5 2 h-16 a5 5 0 0 1 -5 -4z" fill="#58cc02" /></C>
);
export const ModeOcr = () => (
  <C><path d="M5 11 V8 a3 3 0 0 1 3 -3 h3 M21 5 h3 a3 3 0 0 1 3 3 v3 M27 21 v3 a3 3 0 0 1 -3 3 h-3 M11 27 h-3 a3 3 0 0 1 -3 -3 v-3" stroke="#ce82ff" strokeWidth="3.5" fill="none" strokeLinecap="round" />
    <rect x="10" y="11" width="12" height="3" rx="1.5" fill="#a560e8" /><rect x="10" y="17" width="8" height="3" rx="1.5" fill="#a560e8" /></C>
);
export const ModeDetails = () => (
  <C><rect x="4" y="4" width="24" height="24" rx="12" fill="#e08600" /><rect x="4" y="4" width="24" height="22" rx="11" fill="#ff9600" />
    <circle cx="16" cy="10.5" r="2.2" fill="#fff" /><rect x="14" y="14" width="4" height="9" rx="2" fill="#fff" /></C>
);
export const FileGlyph = ({ type, size = 44 }: { type: string; size?: number }) => {
  const c = type === 'docx' ? ['#1cb0f6', '#1899d6'] : type === 'pdf' ? ['#ff4b4b', '#ea2b2b'] : ['#afafaf', '#8f8f8f'];
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" aria-hidden>
      <path d="M10 3 h17 l10 10 v25 a4 4 0 0 1 -4 4 h-23 a4 4 0 0 1 -4 -4 v-31 a4 4 0 0 1 4 -4z" fill={c[1]} />
      <path d="M10 3 h17 l10 10 v22 a4 4 0 0 1 -4 4 h-23 a4 4 0 0 1 -4 -4 v-28 a4 4 0 0 1 4 -4z" fill={c[0]} />
      <path d="M27 3 v7 a3 3 0 0 0 3 3 h7z" fill="#fff" opacity=".45" />
      <text x="21" y="31" textAnchor="middle" fontFamily="Nunito, sans-serif" fontWeight="900" fontSize="9" fill="#fff">{type.toUpperCase()}</text>
    </svg>
  );
};
/** 空放置区的通用文档图标（1.9.1）：折角 + 三条横线，没有类型字样 */
export const DocGeneric = ({ size = 56 }: { size?: number }) => (
  <svg className="doc-generic" width={size * 40 / 48} height={size} viewBox="0 0 40 48" fill="none" aria-hidden>
    <path d="M6 2h20l12 12v28a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4z" fill="var(--side)" stroke="var(--hare)" strokeWidth="2.5" strokeLinejoin="round" />
    <path d="M26 2v8a4 4 0 0 0 4 4h8" stroke="var(--hare)" strokeWidth="2.5" strokeLinejoin="round" />
    <path d="M10 24h18M10 31h18M10 38h11" stroke="var(--swan)" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);
export const IconPaste = () => <S d={<><rect x="3.5" y="2.8" width="9" height="11.4" rx="1.6" /><path d="M6 2.8h4v2H6z M6 8h4 M6 10.5h3" /></>} />;
export const IconCopy = () => <S d={<><rect x="5" y="5" width="8.5" height="9" rx="1.6" /><path d="M3 11V3.5c0-.8.7-1.5 1.5-1.5H10" /></>} />;
export const IconSliders = () => <S d={<><path d="M2.5 5h11M2.5 11h11" /><circle cx="10.5" cy="5" r="1.8" fill="var(--surface)" /><circle cx="5.5" cy="11" r="1.8" fill="var(--surface)" /></>} />;
export const IconGear = () => <S d={<><path d="M6.6 1.9h2.8l.35 1.72 1.25.72 1.64-.6 1.4 2.42-1.3 1.13v1.44l1.3 1.13-1.4 2.42-1.64-.6-1.25.72-.35 1.72H6.6l-.35-1.72-1.25-.72-1.64.6-1.4-2.42 1.3-1.13V7.28l-1.3-1.13 1.4-2.42 1.64.6 1.25-.72z" /><circle cx="8" cy="8" r="2.3" /></>} />;
export const IconClock = () => <S d={<><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></>} />;
export const IconRefresh = () => <S d={<><path d="M13 8a5 5 0 1 1-1.5-3.5" /><path d="M13 2.5v3h-3" /></>} />;
export const IconKeyboard = () => <S d={<><rect x="1.8" y="4" width="12.4" height="8" rx="1.6" /><path d="M4.5 7h.01M7 7h.01M9.5 7h.01M12 7h.01M5 9.5h6" /></>} />;
export const IconPanelLeft = () => <S d={<><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" /><path d="M6 2.8v10.4" /></>} />;
export const IconPanelRight = () => <S d={<><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" /><path d="M10 2.8v10.4" /></>} />;
export const IconWarn = () => <S d={<><path d="M8 2.2 1.4 13.8h13.2L8 2.2Z" /><path d="M8 6.4v3.1" /><path d="M8 11.6h.01" /></>} />;
/** 只看这一块 / 恢复（四角向外 / 向内） */
export const IconMore = () => <S d={<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth={2.6} />} />;
export const IconInfo = () => <S d={<><circle cx="8" cy="8" r="6.2" /><path d="M8 7.2v3.8M8 5h.01" /></>} />;
export const IconOk = () => <S d={<><circle cx="8" cy="8" r="6.2" /><path d="M5.4 8.2l1.8 1.8 3.4-3.6" /></>} />;
export const IconErr = () => <S d={<><circle cx="8" cy="8" r="6.2" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" /></>} />;

// ---------- 模式图标的白色线条（规范 3.0）：放在 24px 彩色圆角方块里，侧栏专用 ----------
const G = (d: React.ReactNode) => () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>;


// ---------- 1.9.3（Figma F9b）：首页三个模块的扁平插画 ----------
// 纸张用中性色（跟着深色变量），每个只有一个带底边的小圆章 / 印章用品牌色；只作插画，不代表含义。
// 28px 用在模块标题旁，72px 用在空卡片里（同一张图放大）。
type IlloP = { size?: number };
const Illo = ({ size = 28, children }: IlloP & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden className="illo">{children}</svg>
);
const paper = { fill: 'var(--surface)', stroke: 'var(--swan)', strokeWidth: 2 } as const;
const line = { stroke: 'var(--swan)', strokeWidth: 2, strokeLinecap: 'round' as const };
export const IlloNew = (p: IlloP) => (
  <Illo {...p}>
    <rect x="2" y="6" width="13" height="17" rx="3" fill="var(--swan)" />
    <rect x="8" y="2" width="15" height="20" rx="3" {...paper} />
    <path d="M12 8h7M12 12h7M12 16h3" {...line} />
    <circle cx="20.5" cy="21" r="6" fill="var(--feather-lip)" />
    <circle cx="20.5" cy="20" r="6" fill="var(--feather)" />
    <path d="M20.5 17v6M17.5 20h6" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
  </Illo>
);
export const IlloLib = (p: IlloP) => (
  <Illo {...p}>
    <rect x="2" y="3" width="12" height="16" rx="3" {...paper} />
    <rect x="14" y="9" width="12" height="16" rx="3" {...paper} />
    <path d="M5.5 8h5M18 21h4.5" {...line} />
    <circle cx="14" cy="15" r="6.5" fill="var(--macaw-lip)" />
    <circle cx="14" cy="14" r="6.5" fill="var(--macaw)" />
    <path d="M10.8 12.4h6.2l-1.7-1.7M17.2 15.6H11l1.7 1.7" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </Illo>
);
export const IlloTpl = (p: IlloP) => (
  <Illo {...p}>
    <rect x="3" y="2" width="16" height="21" rx="3" {...paper} />
    <path d="M7 8h8M7 12h8M7 16h4" {...line} />
    <circle cx="21" cy="12.5" r="3" fill="var(--fox)" />
    <rect x="19.5" y="14" width="3" height="5" fill="var(--fox-lip)" />
    <rect x="15" y="19.5" width="12" height="5.5" rx="2" fill="var(--fox-lip)" />
    <rect x="15" y="18" width="12" height="5" rx="2" fill="var(--fox)" />
  </Illo>
);
/** 演示入口的小播放图标 */
export const IconPlay = () => <S d={<><circle cx="8" cy="8" r="6.2" /><path d="M6.6 5.6v4.8L10.4 8z" fill="currentColor" stroke="none" /></>} />;
export const IconPause = () => <S d={<><path d="M5.5 3.5v9M10.5 3.5v9" strokeWidth={2.4} /></>} />;
export const IconReplay = () => <S d={<><path d="M3.2 8a4.8 4.8 0 1 0 1.6-3.6" /><path d="M2.8 2.6v2.9h2.9" /></>} />;
export const GlyphRich = G(<><path d="M4.5 2.5h5l2.5 2.5v8.5h-7.5z" /><path d="M6.5 7.5h3M6.5 10.5h3" /></>);
export const GlyphPlain = G(<path d="M3 4.5h10M3 8h7M3 11.5h9" />);
export const GlyphRedline = G(<><path d="M3 13.5h4" /><path d="M9.5 3.5l3 3-6 6H3.5v-3z" /></>);
export const GlyphImage = G(<><rect x="2.5" y="3.5" width="11" height="9" rx="2" /><path d="M2.5 11l3.5-3 3 2.5 2-1.5 2.5 2" /></>);
export const GlyphOcr = G(<><path d="M2.5 5.5v-1a2 2 0 0 1 2-2h1M10.5 2.5h1a2 2 0 0 1 2 2v1M13.5 10.5v1a2 2 0 0 1-2 2h-1M5.5 13.5h-1a2 2 0 0 1-2-2v-1" /><path d="M5.5 7h5M5.5 9.5h3" /></>);
export const GlyphDetails = G(<><circle cx="8" cy="8" r="5.5" /><path d="M8 7.5v3.5M8 5h.01" /></>);
/** 1.9.5：批注（纸边批注标、检查器、审阅栏提示） */
export const IconComment = ({ size }: { size?: number }) => <S size={size} d={<><path d="M2.5 3.6c0-.6.5-1.1 1.1-1.1h8.8c.6 0 1.1.5 1.1 1.1v6.3c0 .6-.5 1.1-1.1 1.1H7.2l-3 2.4V11h-.6c-.6 0-1.1-.5-1.1-1.1Z" /><path d="M5.3 5.9h5.4M5.3 8.2h3.3" /></>} />;
/** 2.0 F14：审阅稿与定稿 */
export const IconFileCheck = () => <S d={<><path d="M9.5 1.8H4.6c-.9 0-1.6.7-1.6 1.6v9.2c0 .9.7 1.6 1.6 1.6h6.8c.9 0 1.6-.7 1.6-1.6V5.3z" /><path d="M9.5 1.8v3.5H13" /><path d="M5.6 9.4l1.6 1.6 3.2-3.2" /></>} />;
/** 2.0 F14：存储 */
export const IconStorage = () => <S d={<><ellipse cx="8" cy="3.8" rx="5.2" ry="2" /><path d="M2.8 3.8v8.4c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2V3.8" /><path d="M2.8 8c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2" /></>} />;
/** 2.0 I2：收起 / 展开审阅栏 */
export const IconCollapse = () => <S d={<path d="M4 6.5l4 4 4-4" />} />;
export const IconExpand = () => <S d={<path d="M4 9.5l4-4 4 4" />} />;
