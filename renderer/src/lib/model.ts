// 统一文档模型：所有格式都解析成 Block[]，每个 Block 由带样式的 Run 组成
export interface Run {
  t: string;
  b?: boolean; // 粗体
  i?: boolean; // 斜体
  u?: boolean; // 下划线
  s?: boolean; // 删除线
  sz?: number; // 字号 pt
  color?: string; // #RRGGBB
  hl?: string; // 高亮/底纹色
  font?: string;
  img?: string; // 图片指纹（内容哈希），用于检测图片变化
  /** 1.9.5：解析时的批注位置标记（+id 开始、-id 结束、*id 引用），合并 run 时去掉，不会留在结果里 */
  cm?: string;
}

/** 文档里的位置：正文第 b 个块（不含页眉）、第 c 个单元格（段落为 0）、第 o 个字符 */
export interface DocPos { b: number; c: number; o: number }
/**
 * 1.9.5：Word 文档里已有的批注。只读正文里的；回复用 parent 指向被回复的那条。
 * from / to 是被批注文字的范围（to 不含）；被批注的文字被修订删掉时 from == to，delText 记下被删的字。
 */
export interface DocComment {
  id: string;
  author: string;
  initials?: string;
  date?: string;
  text: string;
  parent?: string;
  done?: boolean;
  from?: DocPos;
  to?: DocPos;
  quote: string;
  delText?: string;
}

export type BlockKind = 'p' | 'h' | 'li' | 'tr';
/** 文档的区段：正文之外，页眉、页脚、脚注也参与比较（1.6） */
export type Sec = 'header' | 'body' | 'footnote' | 'footer';
export const SEC_ORDER: Sec[] = ['header', 'body', 'footnote', 'footer'];

export interface Block {
  kind: BlockKind;
  level?: number; // 标题级别 / 列表层级
  list?: 'ul' | 'ol';
  marker?: string; // 列表符号，如 "•" "1."
  align?: 'left' | 'center' | 'right' | 'justify';
  runs: Run[]; // p/h/li
  cells?: Run[][]; // tr
  page?: number; // PDF 页码（从 1 开始）
  sec?: Sec; // 不写就是正文
}

export interface FileInfo {
  /** 稿迹的快照只在内存中比较，path 始终为空。 */
  traceSnapshot?: boolean;
  path: string;
  name: string;
  ext: string;
  size: number;
  mtime: number;
  birthtime: number;
  data: Uint8Array;
}

/** 读取时发现的问题（1.7.4）：页面上有字，但没能读出来 */
export interface ReadIssue { page: number; kind: 'font' | 'nounicode'; detail: string }
export interface ReadIssues { pages: number[]; runs: number; kinds: ReadIssue['kind'][]; detail: string }

export interface DocModel {
  file: FileInfo;
  type: 'docx' | 'pdf' | 'txt';
  blocks: Block[];
  meta: Record<string, string>;
  pageCount?: number;
  sha256?: string;
  encoding?: string;
  pdfPassword?: string;
  /** 有些文字没能读出来（字体解析失败、没有字符映射）；这些内容不参与比较 */
  readIssues?: ReadIssues;
  /** 2.0.1：可填写 PDF 里读进正文的表单字段数（填了值的 + 勾选框） */
  formFields?: number;
  /** 正文以外的区段；blocks 仍然只有正文（图像 / OCR / 文件详情都按正文工作） */
  secBlocks?: { header: Block[]; footer: Block[]; footnote: Block[] };
  /** 区段识别情况，用来写“比较范围” */
  secInfo?: { header: 'found' | 'none' | 'unknown'; footer: 'found' | 'none' | 'unknown'; footnote: 'found' | 'none' | 'unknown'; pageNumbersDropped?: boolean };
  /** 1.9.5：Word 批注（只有 docx 有） */
  comments?: DocComment[];
}

/** 参与富文本比较的全部块：页眉 → 正文 → 脚注 → 页脚，每块带上区段标记 */
export function compareBlocks(d: DocModel): Block[] {
  const s = d.secBlocks;
  if (!s) return d.blocks;
  const tag = (bs: Block[], sec: Sec) => bs.map((b) => ({ ...b, sec }));
  return [...tag(s.header, 'header'), ...d.blocks, ...tag(s.footnote, 'footnote'), ...tag(s.footer, 'footer')];
}

/** 页码行：“第 3 页”“3 / 12”“Page 3 of 12”“- 3 -”，以及域代码没有缓存结果时剩下的“第  页” */
export function isPageNumberText(text: string): boolean {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return true;
  return /^[-–—]?\s*(第\s*)?\d*\s*页?\s*([\/／]|共|of)?\s*\d*\s*页?\s*[-–—]?$/i.test(s) || /^page\s*\d*\s*(of\s*\d*)?$/i.test(s);
}

export function blockText(b: Block): string {
  if (b.kind === 'tr') return (b.cells || []).map((c) => c.map((r) => r.t).join('')).join('\t');
  return b.runs.map((r) => r.t).join('');
}

export function docPlainText(d: DocModel): string {
  return d.blocks.map(blockText).join('\n');
}

export function countWords(text: string): { words: number; chars: number; charsNoSpace: number } {
  const cjk = (text.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g) || []).length;
  const latin = (text.replace(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
  return { words: cjk + latin, chars: [...text].length, charsNoSpace: [...text.replace(/\s/g, '')].length };
}

export async function sha256(data: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function fmtDate(ms: number | string | undefined): string {
  if (ms === undefined || ms === '' || ms === null) return '';
  const d = typeof ms === 'number' ? new Date(ms) : new Date(ms);
  if (isNaN(d.getTime())) return String(ms);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
