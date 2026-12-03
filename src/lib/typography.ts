/*
 * 排印决策纯函数（无 React 依赖，可单测）。
 *
 * 联句同行（A-min 决议，2026-11-09）：
 *  - 背景：DATA §4 工序 1 在 ETL 层把源数据「一联一行」拆成「一句一段」，
 *    动机是 S 档七言联（16 全角字 = 240px）超出净宽 200px 会句尾单字折行。
 *    拆分解决了折行，但 M 档七律每行仅 ~120px / 可用 ~290px，填充率 39%。
 *  - 本函数在渲染层把「两句同行也不折行」的等长偶数段五言/七言诗配对成
 *    联句行（出句＋对句），全档位适用（2026-11-09 调参后 S 310/可用 264
 *    能容纳七绝联句 256px，S 档随宽度自然解锁）；数据层与注疏锚定
 *    （paragraph_index）保持一句一段不动。
 *  - 守卫（任一不满足即返回 null，维持一句一行）：
 *      ① category === "poem"
 *      ② 段数为偶数且 ≥ 2
 *      ③ 各段等长，且含标点长度 ∈ {6, 8}（五言/七言）
 *      ④ 联句行宽（段数×2×字号，全角字宽=字号）≤ 可用宽 − 4px 安全余量
 *      ⑤ stanza_breaks 不落在偶数索引（那会切在一联内部，星标无处安放）
 *      ⑥ 无小标题段（change add-text-marks：分章小标题独占一行 + 分隔线）
 */

export type PairRow = [number, number];

/* 阅读面板阈值（change reading-experience-polish D9：具名常量集中，不散落魔法数字） */

/** 边缘淡出带宽（16–20px 区间中值，change reading-experience-polish R1.1） */
export const MASK_FADE_PX = 18;

export function computePairedRows(opts: {
  category: string;
  paragraphs: string[];
  stanzaBreaks: number[];
  fontPx: number;
  usableW: number;
  headings?: number[];
}): PairRow[] | null {
  const { category, paragraphs, stanzaBreaks, fontPx, usableW, headings = [] } = opts;
  if (category !== "poem") return null;
  if (headings.length > 0) return null;
  const n = paragraphs.length;
  if (n < 2 || n % 2 !== 0) return null;
  const len = paragraphs[0].length;
  if (len !== 6 && len !== 8) return null;
  if (!paragraphs.every((p) => p.length === len)) return null;
  if (len * 2 * fontPx > usableW - 4) return null;
  if (stanzaBreaks.some((b) => b % 2 === 0)) return null;
  const rows: PairRow[] = [];
  for (let i = 0; i < n; i += 2) rows.push([i, i + 1]);
  return rows;
}
