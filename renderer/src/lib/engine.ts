import { diffArrays } from 'diff';
import type { Block, Run, Sec } from './model';
import { SEC_ORDER } from './model';
import { sameStyle } from './docx';

export interface DiffOptions {
  ignoreCase: boolean;
  ignoreWhitespace: boolean;
  precision: 'word' | 'char';
  formatting: boolean;
  detectMoves: boolean;
  keepEmpty?: boolean;
  normPunct?: boolean; // 全角/半角标点视为相同
  normQuotes?: boolean; // 1.9.1：直引号 / 弯引号视为相同（包括词中间的撇号 Company’s）
  mergeParas?: boolean; // 识别段落拆分/合并（一段 ↔ 多段）
}

export interface Tok { t: string; st: Run; c: number; key: string; ws: boolean; sep?: boolean; psep?: boolean; blk?: number }
/** 与语言无关的样式差异签名，形如 'b+;sz:10>12'，由 describe.ts 翻译成文案 */
export type FmtSig = string;
/** 与语言无关的块级差异描述 */
export type BlockDesc =
  | { k: 'split'; a: number; b: number }
  | { k: 'merge'; a: number; b: number }
  | { k: 'kind'; a: string; b: string }
  | { k: 'align'; a: string; b: string };
/** 变更条目的附注描述 */
export type NoteDesc = BlockDesc | { k: 'move'; n: number } | { k: 'fmt'; sig: FmtSig } | { k: 'rewrite' };
export interface MTok { op: 0 | -1 | 1; a?: Tok; b?: Tok; cid?: number; fmt?: FmtSig; move?: boolean }
export type RowKind = 'equal' | 'modified' | 'removed' | 'added' | 'format' | 'moved-from' | 'moved-to';
export interface Row { sec?: Sec; kind: RowKind; rewrite?: boolean; ai?: number; bi?: number; aList?: number[]; bList?: number[]; merged: MTok[]; cids: number[]; moveRow?: number; blockDesc?: BlockDesc; blockCid?: number }
export type ChangeKind = 'del' | 'ins' | 'mod' | 'fmt' | 'move';
export interface Change { sec?: Sec; id: number; kind: ChangeKind; row: number; before: string; after: string; desc?: NoteDesc; row2?: number }
export interface Degraded { pairFallback: boolean; mergeOff: boolean; maxRegion: number }
export interface DiffResult { rows: Row[]; changes: Change[]; stats: Record<ChangeKind, number>; degraded?: Degraded }

const CJK_CHAR = '[\\u2e80-\\u2fff\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af\\u3000-\\u303f\\uff00-\\uffef]';
const WORD_RE = new RegExp(`${CJK_CHAR}|[\\p{L}\\p{N}_]+(?:['’][\\p{L}]+)*|\\s+|[^\\s]`, 'gu');

const PUNCT: Record<string, string> = {
  '，': ',', '。': '.', '、': ',', '：': ':', '；': ';', '！': '!', '？': '?', '（': '(', '）': ')',
  '【': '[', '】': ']', '《': '<', '》': '>', '“': '"', '”': '"', '‘': "'", '’': "'", '「': '"', '」': '"',
  '『': '"', '』': '"', '～': '~', '—': '-', '–': '-', '－': '-', '…': '...', '　': ' ',
};
function normKey(t: string, o: DiffOptions): string {
  let k = t;
  if (o.normPunct) k = PUNCT[k] ?? (k.length === 1 && k >= '\uff01' && k <= '\uff5e' ? String.fromCharCode(k.charCodeAt(0) - 0xfee0) : k);
  if (o.normQuotes) k = k.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"');
  if (o.ignoreCase) k = k.toLowerCase();
  if (/^\s+$/.test(k)) k = o.ignoreWhitespace ? ' ' : k.replace(/ /g, ' ');
  return k;
}

export function tokenize(b: Block, o: DiffOptions): Tok[] {
  const out: Tok[] = [];
  const cells: Run[][] = b.kind === 'tr' ? b.cells || [] : [b.runs];
  cells.forEach((runs, ci) => {
    if (ci > 0) out.push({ t: '', st: {} as Run, c: ci, key: '\u0001cell', ws: false, sep: true });
    for (const r of runs) {
      if (r.img) { out.push({ t: r.t, st: r, c: ci, key: '\u0002img:' + r.img, ws: false }); continue; }
      const parts = o.precision === 'char' ? mergeWs([...r.t]) : r.t.match(WORD_RE) || [];
      for (const p of parts) {
        const ws = /^\s+$/.test(p);
        out.push({ t: p, st: r, c: ci, key: normKey(p, o), ws });
      }
    }
  });
  return out;
}
function mergeWs(chars: string[]): string[] {
  const out: string[] = [];
  for (const c of chars) {
    if (/\s/.test(c) && out.length && /^\s+$/.test(out[out.length - 1])) out[out.length - 1] += c;
    else out.push(c);
  }
  return out;
}

function blockKey(toks: Tok[], b: Block, o: DiffOptions): string {
  let s = toks.map((t) => (o.ignoreWhitespace && t.ws ? '' : t.key)).join('');
  if (o.ignoreWhitespace) s = s.trim();
  return (b.kind === 'tr' ? 'T|' : '') + s;
}

function isEmptyBlock(toks: Tok[]) { return !toks.some((t) => !t.ws && !t.sep); }

/** part 的词有多少比例出现在 whole 里（多重集合） */
function containment(part: Tok[], whole: Tok[]): number {
  const m = new Map<string, number>();
  for (const t of whole) if (!t.ws && !t.sep) m.set(t.key, (m.get(t.key) || 0) + 1);
  let n = 0, hit = 0;
  for (const t of part) if (!t.ws && !t.sep) { n++; const c = m.get(t.key) || 0; if (c > 0) { hit++; m.set(t.key, c - 1); } }
  return n ? hit / n : 0;
}

function similarity(a: Tok[], b: Tok[]): number {
  const m = new Map<string, number>();
  let na = 0, nb = 0, common = 0;
  for (const t of a) if (!t.ws && !t.sep) { m.set(t.key, (m.get(t.key) || 0) + 1); na++; }
  for (const t of b) if (!t.ws && !t.sep) { nb++; const c = m.get(t.key) || 0; if (c > 0) { common++; m.set(t.key, c - 1); } }
  if (!na && !nb) return 1;
  return (2 * common) / (na + nb);
}


// ---------- 2.0 I1：同一条款改写很大时也配成一处修改 ----------
const CLAUSE_RE = /^\s*(第[一二三四五六七八九十百千零〇两\d]+[条章节款项]|\(?[（(]?[a-zA-Z一二三四五六七八九十][)）]|\d+(?:\.\d+)+\.?|\d+[.、．)）](?!\d)|[ivxlcdm]{1,5}[.)）](?=\s))/i;
/** 段首的条款号（1.1、第三条、(a)、10. 等；Word 自动编号取列表符号），归一化后返回；没有返回 '' */
export function clauseNo(b: Block | undefined, toks: Tok[]): string {
  // 2.0 QA：Word 自动编号（a. / A. / i. / 1.1 …）直接用解析出的编号，不靠正文正则
  // 2.0.0 QA 复测：和正文里手写的编号走同一套归一（保留多级编号的层级点：1.11 ≠ 11.1；自动 1.11 = 手写 1.11）
  if (b?.marker && b.list === 'ol') { const k = normNo(b.marker); if (k) return k; }
  const raw = (b?.marker && b.list === 'ol' ? b.marker + ' ' : '') + toks.slice(0, 24).map((t) => t.t).join('');
  const m = raw.match(CLAUSE_RE);
  if (!m) return '';
  return normNo(m[1]);
}
const normNo = (x: string) => x.replace(/[（(）)\s．.、]/g, (c) => (c === '．' || c === '.' ? '.' : '')).replace(/^\.+|\.+$/g, '').toLowerCase();
const wordCount = (t: Tok[]) => t.reduce((n, x) => n + (x.ws || x.sep ? 0 : 1), 0);
/**
 * 一段对一段的配对分数（< 0 表示不配）：
 * 条款号相同 → 一定配（不看相似度）；否则相似度 ≥ 0.3，或较短一段 ≥ 60% 落在较长一段里且至少 8 个词。
 */
function pairScore(ta: Tok[], tb: Tok[], ca: string, cb: string): number {
  const s = similarity(ta, tb);
  if (ca && ca === cb) return Math.max(s, 0.3) + 0.5;
  // 只是大小写 / 空白 / 全半角不同的同一段，仍然配对
  const fold = (t: Tok[]) => t.filter((x) => !x.ws && !x.sep).map((x) => x.t.toLowerCase()).join('');
  if (fold(ta) && fold(ta) === fold(tb)) return 1;
  if (s >= 0.3) return s;
  const na = wordCount(ta), nb = wordCount(tb);
  const [sh, lo, ns] = na <= nb ? [ta, tb, na] : [tb, ta, nb];
  if (ns >= 8 && containment(sh, lo) >= 0.6) return 0.3;
  return -1;
}

const kindId = (b: Block) => (b.kind === 'h' ? `h${b.level ?? 1}` : b.kind);

export function styleDiffSig(a: Run, b: Run): FmtSig {
  const d: string[] = [];
  if (!!a.b !== !!b.b) d.push(b.b ? 'b+' : 'b-');
  if (!!a.i !== !!b.i) d.push(b.i ? 'i+' : 'i-');
  if (!!a.u !== !!b.u) d.push(b.u ? 'u+' : 'u-');
  if (!!a.s !== !!b.s) d.push(b.s ? 's+' : 's-');
  if ((a.sz || 0) !== (b.sz || 0)) d.push(`sz:${a.sz ?? ''}>${b.sz ?? ''}`);
  if ((a.color || '') !== (b.color || '')) d.push(`color:${a.color || ''}>${b.color || ''}`);
  if ((a.hl || '') !== (b.hl || '')) d.push(b.hl ? `hl+${b.hl}` : 'hl-');
  if ((a.font || '') !== (b.font || '')) d.push(`font:${a.font || ''}>${b.font || ''}`);
  return d.join(';');
}

function tokDiff(A: Tok[], B: Tok[], o: DiffOptions): MTok[] {
  const parts = diffArrays(A.map((t) => t.key), B.map((t) => t.key));
  const out: MTok[] = [];
  let ia = 0, ib = 0;
  for (const p of parts) {
    const n = p.count ?? p.value.length;
    if (p.added) for (let k = 0; k < n; k++) out.push({ op: 1, b: B[ib++] });
    else if (p.removed) for (let k = 0; k < n; k++) out.push({ op: -1, a: A[ia++] });
    else for (let k = 0; k < n; k++) out.push({ op: 0, a: A[ia++], b: B[ib++] });
  }
  semanticCleanup(out);
  // 段落分隔（拆分/合并段落时插入的虚拟空白）不算差异
  for (const m of out) if (m.op !== 0 && ((m.a && m.a.psep) || (m.b && m.b.psep))) (m as any).wsOnly = true;
  // 忽略空白：纯空白的增删不算差异
  if (o.ignoreWhitespace) {
    for (let i = 0; i < out.length; i++) {
      const m = out[i];
      if (m.op !== 0 && ((m.a && m.a.ws) || (m.b && m.b.ws))) (m as any).wsOnly = true;
    }
  }
  return out;
}

/** 语义清理：两处差异之间只隔很短的相同内容（如 1 个汉字）时，合并成一处"整体替换"，更易读 */
function semanticCleanup(ms: MTok[]) {
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 5) {
    changed = false;
    let i = 0;
    while (i < ms.length) {
      if (ms[i].op !== 0) { i++; continue; }
      let j = i;
      while (j < ms.length && ms[j].op === 0) j++;
      // [i, j) 是一段相等；两侧都是差异
      if (i > 0 && j < ms.length) {
        const eq = ms.slice(i, j);
        const eqLen = eq.reduce((n, m) => n + (m.a!.ws ? 0 : [...m.a!.t].length), 0);
        const hasWs = eq.some((m) => m.a!.ws);
        let l = i - 1, lenL = 0; while (l >= 0 && ms[l].op !== 0) { lenL += [...((ms[l].a || ms[l].b)!.t)].length; l--; }
        let r = j, lenR = 0; while (r < ms.length && ms[r].op !== 0) { lenR += [...((ms[r].a || ms[r].b)!.t)].length; r++; }
        const allCjk = eq.every((m) => new RegExp(`^${CJK_CHAR}+$`, 'u').test(m.a!.t) && !/[\u3000-\u303f\uff00-\uffef]/.test(m.a!.t));
        if (!hasWs && allCjk && eqLen > 0 && eqLen <= 2 && eqLen <= Math.max(lenL, lenR) && !eq.some((m) => m.a!.sep)) {
          const dels = eq.map((m) => ({ op: -1 as const, a: m.a }));
          const ins = eq.map((m) => ({ op: 1 as const, b: m.b }));
          // 放到右侧差异段的删除部分之前，保持 “删在前、增在后”
          const right = ms.slice(j, r);
          const rd = right.filter((m) => m.op === -1), ri = right.filter((m) => m.op === 1);
          const left = ms.slice(l + 1, i);
          const ld = left.filter((m) => m.op === -1), li = left.filter((m) => m.op === 1);
          ms.splice(l + 1, r - (l + 1), ...ld, ...dels, ...rd, ...li, ...ins, ...ri);
          changed = true;
          i = l + 1;
          continue;
        }
      }
      i = j;
    }
  }
}

function fmtEqual(m: MTok[], o: DiffOptions) {
  if (!o.formatting) return;
  for (const x of m) {
    if (x.op === 0 && x.a && x.b && !x.a.sep && !x.a.ws && !sameStyle(x.a.st, x.b.st)) {
      const d = styleDiffSig(x.a.st, x.b.st);
      if (d) x.fmt = d;
    }
  }
}

/** 把多个段落的 token 拼成一个序列，段落之间插入一个“虚拟空白”，并记录每个 token 属于第几段 */
export function joinToks(list: number[], toks: Tok[][]): Tok[] {
  if (list.length === 1) return toks[list[0]];
  const out: Tok[] = [];
  list.forEach((bi, k) => {
    if (k > 0) out.push({ t: '', st: {} as Run, c: 0, key: ' ', ws: true, psep: true, blk: k });
    for (const t of toks[bi]) out.push({ ...t, blk: k });
  });
  return out;
}

interface Group { a: number[]; b: number[] }

/**
 * 在一组连续的删除块与新增块之间做保序配对（序列比对 DP）。
 * 除了一段对一段，还允许“一段 ↔ 连续 2~4 段”（段落被拆分或合并，PDF 与 Word 互比时很常见）。
 */
function pairBlocks(R: number[], Aa: number[], tokA: Tok[][], tokB: Tok[][], merge: boolean, diag?: Degraded, clA?: string[], clB?: string[]): Group[] {
  const cA = (i: number) => clA?.[i] || '', cB = (i: number) => clB?.[i] || '';
  const n = R.length, m = Aa.length;
  const res: Group[] = [];
  if (diag && n * m > diag.maxRegion) diag.maxRegion = n * m;
  // 一段换一段：无条件配对，哪怕相似度很低。整段重写、整段改大小写都该左右对照着看，
  // 而不是拆成"整段删除 + 整段新增"两行。
  // 2.0 I1（QA）：一删一增也要满足配对条件（同条款号 / 相似度 / 包含度），无号且无关的两段按一删一增显示
  if (n === 1 && m === 1) return pairScore(tokA[R[0]], tokB[Aa[0]], cA(R[0]), cB(Aa[0])) >= 0 ? [{ a: [R[0]], b: [Aa[0]] }] : [{ a: [R[0]], b: [] }, { a: [], b: [Aa[0]] }];
  if (n * m > 40000) {
    if (diag) diag.pairFallback = true;
    for (let i = 0; i < Math.max(n, m); i++) {
      const a = R[i], b = Aa[i];
      if (a !== undefined && b !== undefined && pairScore(tokA[a], tokB[b], cA(a), cB(b)) >= 0) res.push({ a: [a], b: [b] });
      else { if (a !== undefined) res.push({ a: [a], b: [] }); if (b !== undefined) res.push({ a: [], b: [b] }); }
    }
    return res;
  }
  const allowMerge = merge && n * m <= 12000;
  if (diag && merge && !allowMerge) diag.mergeOff = true;
  const K = 4;
  const S: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  const C: (null | [number, number])[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  const simCache = new Map<string, number>();
  const sim = (i0: number, p: number, j0: number, q: number) => {
    const key = `${i0},${p},${j0},${q}`;
    let v = simCache.get(key);
    if (v === undefined) {
      const ta = p === 1 ? tokA[R[i0]] : joinToks(R.slice(i0, i0 + p), tokA);
      const tb = q === 1 ? tokB[Aa[j0]] : joinToks(Aa.slice(j0, j0 + q), tokB);
      v = similarity(ta, tb);
      simCache.set(key, v);
    }
    return v;
  };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (i === 0 && j === 0) continue;
    let best = -1, choice: [number, number] | null = null;
    if (i > 0 && S[i - 1][j] > best) { best = S[i - 1][j]; choice = [1, 0]; }
    if (j > 0 && S[i][j - 1] > best) { best = S[i][j - 1]; choice = [0, 1]; }
    if (i > 0 && j > 0) {
      const s = pairScore(tokA[R[i - 1]], tokB[Aa[j - 1]], cA(R[i - 1]), cB(Aa[j - 1]));
      if (s >= 0 && S[i - 1][j - 1] + s > best) { best = S[i - 1][j - 1] + s; choice = [1, 1]; }
      if (allowMerge) {
        for (let k = 2; k <= K; k++) {
          if (j - k >= 0) { // 左 1 段 ↔ 右 k 段
            const s2 = sim(i - 1, 1, j - k, k);
            // 段落拆分：合起来高度相似，且每一小段都几乎完整地出现在另一侧那一段里
            const g = s2 * (1 + k) / 2;
            if (s2 >= 0.8 && S[i - 1][j - k] + g > best + 1e-9 && Aa.slice(j - k, j).every((b) => containment(tokB[b], tokA[R[i - 1]]) >= 0.8)) { best = S[i - 1][j - k] + g; choice = [1, k]; }
          }
          if (i - k >= 0) { // 左 k 段 ↔ 右 1 段
            const s2 = sim(i - k, k, j - 1, 1);
            const g = s2 * (1 + k) / 2;
            if (s2 >= 0.8 && S[i - k][j - 1] + g > best + 1e-9 && R.slice(i - k, i).every((a) => containment(tokA[a], tokB[Aa[j - 1]]) >= 0.8)) { best = S[i - k][j - 1] + g; choice = [k, 1]; }
          }
        }
      }
    }
    S[i][j] = best; C[i][j] = choice;
  }
  const out: Group[] = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const [p, q] = C[i][j]!;
    const a = R.slice(i - p, i), b = Aa.slice(j - q, j);
    out.push({ a, b });
    i -= p; j -= q;
  }
  out.reverse();
  // 未配对的单独块按“先删后增”输出，便于阅读：把连续的未配对段落里，
  // 只有左侧的排在只有右侧的前面（原先这里的循环两个分支相同，等于没做排序）
  const merged: Group[] = [];
  let run: Group[] = [];
  const flushRun = () => {
    if (!run.length) return;
    for (const g of run) if (g.a.length) merged.push(g);
    for (const g of run) if (!g.a.length) merged.push(g);
    run = [];
  };
  for (const g of out) {
    if (g.a.length && g.b.length) { flushRun(); merged.push(g); }
    else run.push(g);
  }
  flushRun();
  return merged;
}

export function diffDocs(blocksA: Block[], blocksB: Block[], o: DiffOptions): DiffResult {
  const diag: Degraded = { pairFallback: false, mergeOff: false, maxRegion: 0 };
  const tokA = blocksA.map((b) => tokenize(b, o));
  const tokB = blocksB.map((b) => tokenize(b, o));
  const idxA = blocksA.map((_, i) => i).filter((i) => o.keepEmpty || !isEmptyBlock(tokA[i]));
  const idxB = blocksB.map((_, i) => i).filter((i) => o.keepEmpty || !isEmptyBlock(tokB[i]));
  const keyA = idxA.map((i) => blockKey(tokA[i], blocksA[i], o));
  const keyB = idxB.map((i) => blockKey(tokB[i], blocksB[i], o));
  const parts = diffArrays(keyA, keyB);
  const clA = blocksA.map((b, i) => (b.kind === 'tr' ? '' : clauseNo(b, tokA[i])));
  const clB = blocksB.map((b, i) => (b.kind === 'tr' ? '' : clauseNo(b, tokB[i])));

  const rows: Row[] = [];
  let pa = 0, pb = 0;
  let pendR: number[] = [], pendA: number[] = [];
  const flush = () => {
    if (!pendR.length && !pendA.length) return;
    for (const g of pairBlocks(pendR, pendA, tokA, tokB, !!o.mergeParas, diag, clA, clB)) {
      if (g.a.length && g.b.length) {
        const ja = joinToks(g.a, tokA), jb = joinToks(g.b, tokB);
        let merged = tokDiff(ja, jb, o);
        // 2.0 I1：相同部分不到 2 成时不逐字穿插——左侧整段删除、右侧整段新增，算一处「整段改写」
        const na = wordCount(ja), nb = wordCount(jb);
        // 相同部分按较长一段算（一句扩写成长段时，相同的字被稀释，逐字穿插只剩满屏碎片）
        const sameNo = g.a.length === 1 && g.b.length === 1 && !!clA[g.a[0]] && clA[g.a[0]] === clB[g.b[0]];
        const rewrite = g.a.length === 1 && g.b.length === 1 && na > 0 && nb > 0 && (sameNo || Math.max(na, nb) >= 8) && merged.filter((m) => m.op === 0 && !m.a?.ws && !m.a?.sep).length / Math.max(na, nb) < 0.2;
        if (rewrite) merged = [...ja.map((t) => ({ op: -1 as const, a: t })), ...jb.map((t) => ({ op: 1 as const, b: t }))];
        fmtEqual(merged, o);
        const row: Row = { kind: 'modified', ai: g.a[0], bi: g.b[0], merged, cids: [] };
        if (rewrite) row.rewrite = true;
        if (g.a.length > 1) row.aList = g.a;
        if (g.b.length > 1) row.bList = g.b;
        if ((g.a.length > 1 || g.b.length > 1) && o.formatting) row.blockDesc = { k: g.a.length > 1 ? 'merge' : 'split', a: g.a.length, b: g.b.length };
        rows.push(row);
      } else if (g.a.length) rows.push({ kind: 'removed', ai: g.a[0], merged: tokA[g.a[0]].map((t) => ({ op: -1, a: t })), cids: [] });
      else if (g.b.length) rows.push({ kind: 'added', bi: g.b[0], merged: tokB[g.b[0]].map((t) => ({ op: 1, b: t })), cids: [] });
    }
    pendR = []; pendA = [];
  };
  for (const p of parts) {
    const n = p.count ?? p.value.length;
    if (p.removed) { for (let k = 0; k < n; k++) pendR.push(idxA[pa++]); }
    else if (p.added) { for (let k = 0; k < n; k++) pendA.push(idxB[pb++]); }
    else {
      flush();
      for (let k = 0; k < n; k++) {
        const a = idxA[pa++], b = idxB[pb++];
        let merged: MTok[];
        if (tokA[a].length === tokB[b].length && tokA[a].every((t, i) => t.key === tokB[b][i].key)) merged = tokA[a].map((t, i) => ({ op: 0, a: t, b: tokB[b][i] }));
        else merged = tokDiff(tokA[a], tokB[b], o).map((m) => (m.op !== 0 ? { ...m, op: 0 as const, wsOnly: true } as any : m));
        // 空白差异（ignoreWhitespace 下同 key）在 equal 中保持两边原样
        fmtEqual(merged, o);
        const row: Row = { kind: 'equal', ai: a, bi: b, merged, cids: [] };
        if (o.formatting) {
          const ba = blocksA[a], bb = blocksB[b];
          if (ba.kind !== bb.kind || (ba.kind === 'h' && ba.level !== bb.level)) row.blockDesc = { k: 'kind', a: kindId(ba), b: kindId(bb) };
          else if ((ba.align || 'left') !== (bb.align || 'left') && ba.kind !== 'tr') row.blockDesc = { k: 'align', a: ba.align || 'left', b: bb.align || 'left' };
        }
        if (row.blockDesc || merged.some((m) => m.fmt)) row.kind = 'format';
        rows.push(row);
      }
    }
  }
  flush();

  // 移动检测
  if (o.detectMoves) {
    const addedByKey = new Map<string, number[]>();
    rows.forEach((r, i) => {
      if (r.kind === 'added') {
        const k = blockKey(tokB[r.bi!], blocksB[r.bi!], o);
        if (k.replace(/\s/g, '').length >= 6) { const l = addedByKey.get(k) || []; l.push(i); addedByKey.set(k, l); }
      }
    });
    rows.forEach((r, i) => {
      if (r.kind !== 'removed') return;
      const k = blockKey(tokA[r.ai!], blocksA[r.ai!], o);
      const l = addedByKey.get(k);
      if (l && l.length) {
        const j = l.shift()!;
        r.kind = 'moved-from'; r.moveRow = j;
        rows[j].kind = 'moved-to'; rows[j].moveRow = i;
        r.merged.forEach((m) => (m.move = true));
        rows[j].merged.forEach((m) => (m.move = true));
      }
    });
  }

  // 生成变更（change）编号
  const changes: Change[] = [];
  const stats: Record<ChangeKind, number> = { del: 0, ins: 0, mod: 0, fmt: 0, move: 0 };
  let nextId = 1;
  const add = (c: Omit<Change, 'id'>) => { const id = nextId++; changes.push({ ...c, id }); stats[c.kind]++; return id; };
  const txt = (ms: MTok[], side: 'a' | 'b') => ms.map((m) => (m[side] ? m[side]!.t || (m[side]!.sep ? ' | ' : '') : '')).join('');
  rows.forEach((r, ri) => {
    if (r.kind === 'equal') return;
    if (r.kind === 'moved-to') return; // 与 moved-from 共用编号
    if (r.kind === 'moved-from') {
      const id = add({ kind: 'move', row: ri, row2: r.moveRow, before: txt(r.merged, 'a'), after: '', desc: { k: 'move', n: rows[r.moveRow!].bi! + 1 } });
      r.merged.forEach((m) => (m.cid = id)); r.cids.push(id);
      const dst = rows[r.moveRow!]; dst.merged.forEach((m) => (m.cid = id)); dst.cids.push(id);
      return;
    }
    if (r.kind === 'removed' || r.kind === 'added') {
      const id = add({ kind: r.kind === 'removed' ? 'del' : 'ins', row: ri, before: txt(r.merged, 'a'), after: txt(r.merged, 'b') });
      r.merged.forEach((m) => (m.cid = id)); r.cids.push(id);
      return;
    }
    if (r.blockDesc) {
      const id = add({ kind: 'fmt', row: ri, before: txt(r.merged, 'a').slice(0, 80), after: '', desc: r.blockDesc });
      r.blockCid = id; r.cids.push(id);
    }
    if (r.rewrite) {
      const id = add({ kind: 'mod', row: ri, before: txt(r.merged.filter((m) => m.op === -1), 'a'), after: txt(r.merged.filter((m) => m.op === 1), 'b'), desc: { k: 'rewrite' } });
      r.merged.forEach((m) => (m.cid = id)); r.cids.push(id);
      return;
    }
    // modified / format：把相邻的非相等 token 聚成一处变更（中间只隔空白也算同一处）
    const ms = r.merged;
    let i = 0;
    while (i < ms.length) {
      const isDiff = (m: MTok) => m.op !== 0 && !(m as any).wsOnly;
      if (isDiff(ms[i])) {
        let j = i;
        let last = i;
        // 2.0 F1：只隔空白（相同的空格，或被忽略的空白增删）的相邻差异合成一处；
        // 被忽略的空白增删只连接同类差异（都是新增 / 都是删除），「与 Q4 规划」算一处
        const isGap = (m: MTok) => (m.op === 0 && !!(m.a?.ws || m.b?.ws)) || (m.op !== 0 && !!(m as any).wsOnly && !m.a?.psep && !m.b?.psep);
        while (j < ms.length) {
          if (isDiff(ms[j])) { last = j; j++; continue; }
          let k = j; while (k < ms.length && isGap(ms[k])) k++;
          if (k === j || k >= ms.length || !isDiff(ms[k])) break;
          // 2.0 F1（QA）：只隔空白时只合并同类差异（新增 + 新增、删除 + 删除、修改 + 修改）
          const kindAt = (from: number, step: number) => { let d = false, i2 = false; for (let q = from; q >= 0 && q < ms.length && (isDiff(ms[q]) || isGap(ms[q])); q += step) { if (!isDiff(ms[q])) break; if (ms[q].op === -1) d = true; else i2 = true; } return d && i2 ? 0 : d ? -1 : 1; };
          if (kindAt(last, -1) !== kindAt(k, 1)) break;
          j = k;
        }
        const seg = ms.slice(i, last + 1);
        const hasDel = seg.some((m) => m.op === -1), hasIns = seg.some((m) => m.op === 1);
        const id = add({ kind: hasDel && hasIns ? 'mod' : hasDel ? 'del' : 'ins', row: ri, before: txt(seg.filter((m) => m.op !== 1), 'a'), after: txt(seg.filter((m) => m.op !== -1), 'b') });
        seg.forEach((m) => (m.cid = id)); r.cids.push(id);
        i = last + 1;
      } else if (ms[i].fmt) {
        const sig = ms[i].fmt!;
        let j = i;
        while (j < ms.length && ms[j].op === 0 && (ms[j].fmt === sig || ((ms[j].a?.ws) && ms[j + 1]?.fmt === sig))) j++;
        const seg = ms.slice(i, j);
        const id = add({ kind: 'fmt', row: ri, before: txt(seg, 'b'), after: '', desc: { k: 'fmt', sig } });
        seg.forEach((m) => { if (m.fmt || m.a?.ws) m.cid = id; });
        r.cids.push(id);
        i = j;
      } else i++;
    }
    if (r.kind === 'format' && !r.cids.length) r.kind = 'equal';
    if (r.kind === 'modified' && !r.cids.length) r.kind = 'equal';
    if (r.kind === 'modified' && r.blockDesc && r.cids.length === 1 && r.blockCid === r.cids[0]) r.kind = 'format';
  });
  const res: DiffResult = { rows, changes, stats };
  if (diag.pairFallback || diag.mergeOff) res.degraded = diag;
  return res;
}

/**
 * 分区段比较：页眉、正文、脚注、页脚各自比较，再按这个顺序拼起来。
 * 不同区段之间不配对、不检测移动（页眉里的字“移动”到正文里没有意义）。
 * 输入的块需要按区段连续排列（model.compareBlocks 就是这么排的），行里的 ai / bi 仍是全局下标。
 */
export function diffDocsSec(blocksA: Block[], blocksB: Block[], o: DiffOptions): DiffResult {
  const secOf = (b: Block): Sec => b.sec || 'body';
  const hasSec = blocksA.some((b) => b.sec && b.sec !== 'body') || blocksB.some((b) => b.sec && b.sec !== 'body');
  if (!hasSec) return diffDocs(blocksA, blocksB, o);
  const range = (bs: Block[], sec: Sec) => {
    let lo = -1, hi = -1;
    bs.forEach((b, i) => { if (secOf(b) === sec) { if (lo < 0) lo = i; hi = i + 1; } });
    return lo < 0 ? [0, 0] : [lo, hi];
  };
  const rows: Row[] = [];
  const changes: Change[] = [];
  const stats: Record<ChangeKind, number> = { del: 0, ins: 0, mod: 0, fmt: 0, move: 0 };
  let degraded: Degraded | undefined;
  for (const sec of SEC_ORDER) {
    const [a0, a1] = range(blocksA, sec), [b0, b1] = range(blocksB, sec);
    if (a1 - a0 === 0 && b1 - b0 === 0) continue;
    const r = diffDocs(blocksA.slice(a0, a1), blocksB.slice(b0, b1), sec === 'body' ? o : { ...o, detectMoves: false });
    const rowOff = rows.length, idOff = changes.length;
    for (const row of r.rows) {
      const x: Row = { ...row, sec };
      if (x.ai !== undefined) x.ai += a0;
      if (x.bi !== undefined) x.bi += b0;
      if (x.aList) x.aList = x.aList.map((i) => i + a0);
      if (x.bList) x.bList = x.bList.map((i) => i + b0);
      if (x.moveRow !== undefined) x.moveRow += rowOff;
      x.cids = x.cids.map((c) => c + idOff);
      if (x.blockCid !== undefined) x.blockCid += idOff;
      x.merged = x.merged.map((m) => (m.cid !== undefined ? { ...m, cid: m.cid + idOff } : m));
      rows.push(x);
    }
    for (const c of r.changes) {
      changes.push({ ...c, sec, id: c.id + idOff, row: c.row + rowOff, row2: c.row2 !== undefined ? c.row2 + rowOff : undefined });
      stats[c.kind]++;
    }
    if (r.degraded) degraded = degraded ? { pairFallback: degraded.pairFallback || r.degraded.pairFallback, mergeOff: degraded.mergeOff || r.degraded.mergeOff, maxRegion: Math.max(degraded.maxRegion, r.degraded.maxRegion) } : r.degraded;
  }
  const res: DiffResult = { rows, changes, stats };
  if (degraded) res.degraded = degraded;
  return res;
}

/** 纯文本模式：每行一个块，不带样式 */
export function linesToBlocks(text: string): Block[] {
  return text.split('\n').map((l) => ({ kind: 'p' as const, runs: [{ t: l }] }));
}
