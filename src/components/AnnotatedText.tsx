/*
 * AnnotatedText — 全区域注疏锚定（DESIGN §3.2，ROADMAP P3）：
 * 对 title / preface / body 三类目标的词条做 occurrence 第 N 次匹配，
 * 命中词组绘制手绘朱砂虚线下划线（cundu-annot-underline recipe），
 * 悬停浮出深墨注疏气泡（AnnotationBubble）。
 *
 * 锚定契约（DATA.md §6 Zod + 校验断言）：occurrence 为 1-based，且
 * 词条在目标文本中真实出现次数 ≥ occurrence（ETL 已断言，前端不再校验）。
 * title 目标的锚定文本 = 「title + " " + subtitle」拼接（与 ETL 口径一致）；
 * 前端把 occurrence 按「先 title 后 subtitle」的拼接顺序分配到两个 span。
 *
 * 确定性：下划线 seed 由 workId/target/paragraph/term/occurrence 派生，
 * 同锚点跨渲染、跨档位重映射输出一致（零随机抖动，DESIGN §6.1 原则 2）。
 */
import { useMemo } from "react";
import { useInk } from "@/lib/ink/react";
import { annotUnderlineRecipe } from "@/lib/ink/recipes/cundu-ink";
import { Underline } from "@/components/ui/underline";
import { EMPHASIS_MARK } from "@/lib/text-marks";
import type { Annotation, AnnotationTarget, Emphasis, Work } from "../types/work";
import { AnnotationBubble } from "./AnnotationBubble";

interface Segment {
  text: string;
  /** 命中注疏时：携带完整 Annotation（气泡）与派生 seed（墨迹确定性） */
  anchor?: { ann: Annotation; seed: string };
  /** 命中强调时：墨色波浪下划线与派生 seed（可与 anchor 重叠） */
  emphasis?: { em: Emphasis; seed: string };
}

/** term 在 text 中的全部出现次数（非重叠） */
function countOccurrences(text: string, term: string): number {
  let n = 0;
  let from = -1;
  while ((from = text.indexOf(term, from + 1)) !== -1) n++;
  return n;
}

/** occurrence 第 N 次匹配（1-based）的起点；未命中返回 -1 */
function matchStart(text: string, term: string, occurrence: number): number {
  let from = -1;
  for (let n = 0; n < occurrence; n++) {
    from = text.indexOf(term, from + 1);
    if (from === -1) break;
  }
  return from;
}

interface Range<T> {
  item: T;
  start: number;
  end: number;
}

/** 切分单条文本为 [纯文本 | 锚点 | 强调] 段序列（注疏间重叠先到先得，
 *  强调可与注疏重叠，两端各自携带以错位叠加渲染） */
export function splitSegments(
  text: string,
  annotations: Annotation[],
  target: AnnotationTarget,
  paragraphIndex: number | null,
  seedBase: string,
  emphases: Emphasis[] = [],
): Segment[] {
  if (!text) return [];
  const candidates: Range<Annotation>[] = [];
  for (const a of annotations.filter(
    (a) => a.target === target && (a.paragraph_index ?? null) === (paragraphIndex ?? null),
  )) {
    const start = matchStart(text, a.term, a.occurrence);
    if (start === -1) continue;
    candidates.push({ item: a, start, end: start + a.term.length });
  }
  candidates.sort((x, y) => x.start - y.start || x.item.occurrence - y.item.occurrence);
  const anchors: Range<Annotation>[] = [];
  let cursor = 0;
  for (const r of candidates) {
    if (r.start < cursor) continue; // 注疏重叠先到先得，后者跳过
    anchors.push(r);
    cursor = r.end;
  }

  const marks: Range<Emphasis>[] = [];
  for (const em of emphases) {
    if ((em.paragraph_index ?? null) !== (paragraphIndex ?? null)) continue;
    const start = matchStart(text, em.term, em.occurrence);
    if (start === -1) continue;
    marks.push({ item: em, start, end: start + em.term.length });
  }

  // 按所有边界切段：每段同时携带命中的注疏与强调，相邻同组合并
  const cuts = new Set<number>([0, text.length]);
  for (const r of [...anchors, ...marks]) {
    cuts.add(r.start);
    cuts.add(r.end);
  }
  const points = [...cuts].sort((x, y) => x - y);
  const out: Segment[] = [];
  for (let k = 0; k < points.length - 1; k++) {
    const s = points[k];
    const e = points[k + 1];
    if (e <= s) continue;
    const ann = anchors.find((r) => r.start <= s && r.end >= e)?.item;
    const em = marks.find((r) => r.start <= s && r.end >= e)?.item;
    const prev = out[out.length - 1];
    if (prev && prev.anchor?.ann === ann && prev.emphasis?.em === em) {
      prev.text += text.slice(s, e);
      continue;
    }
    out.push({
      text: text.slice(s, e),
      ...(ann ? { anchor: { ann, seed: `${seedBase}|${ann.term}|${ann.occurrence}` } } : {}),
      ...(em ? { emphasis: { em, seed: `${seedBase}|em|${em.term}|${em.occurrence}` } } : {}),
    });
  }
  return out;
}

/**
 * title 目标注疏分发（DATA.md 口径：锚定文本 = title + " " + subtitle）。
 * occurrence ≤ title 内出现次数 → 锚在标题；否则扣除标题内次数后锚在副标。
 */
export function splitTitleAnnotations(work: Work): { titleSegs: Segment[]; subSegs: Segment[] } {
  const titleAnns: Annotation[] = [];
  const subAnns: Annotation[] = [];
  for (const a of work.annotations) {
    if (a.target !== "title") continue;
    const inTitle = countOccurrences(work.title, a.term);
    if (a.occurrence <= inTitle) {
      titleAnns.push(a);
    } else if (work.subtitle && a.occurrence - inTitle <= countOccurrences(work.subtitle, a.term)) {
      subAnns.push({ ...a, occurrence: a.occurrence - inTitle });
    }
    // 拼接文本中都找不到（含跨界词条）→ ETL 断言已拦，前端跳过
  }
  return {
    titleSegs: splitSegments(work.title, titleAnns, "title", null, `title|${work.id}|t`),
    subSegs: work.subtitle
      ? splitSegments(work.subtitle, subAnns, "title", null, `title|${work.id}|s`)
      : [],
  };
}

/** 注疏文本段（preface / body 段落 / 已分发 title 段） */
export function AnnotatedText({
  text,
  single,
  annotations,
  emphases,
  target,
  paragraphIndex = null,
  seedBase,
}: {
  text?: string;
  /** 已切分的单段（title 元信息行内直接渲染） */
  single?: Segment;
  annotations?: Annotation[];
  emphases?: Emphasis[];
  target?: AnnotationTarget;
  paragraphIndex?: number | null;
  seedBase?: string;
}) {
  const segments = useMemo(
    () =>
      single
        ? [single]
        : splitSegments(
            text ?? "",
            annotations ?? [],
            target ?? "body",
            paragraphIndex ?? null,
            seedBase ?? "",
            emphases ?? [],
          ),
    [single, text, annotations, emphases, target, paragraphIndex, seedBase],
  );
  return (
    <>
      {segments.map((seg, i) =>
        seg.anchor ? (
          <AnchoredTerm key={i} segment={seg} />
        ) : seg.emphasis ? (
          <EmphasizedTerm key={i} segment={seg} />
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

/** 强调词条 span：墨色手绘波浪下划线（语义常量 EMPHASIS_MARK，DESIGN §6.2） */
function EmphasizedTerm({ segment }: { segment: Segment }) {
  return (
    <Underline
      kind={EMPHASIS_MARK.kind}
      tone={EMPHASIS_MARK.tone}
      weight={EMPHASIS_MARK.weight}
      seed={segment.emphasis!.seed}
    >
      {segment.text}
    </Underline>
  );
}

/** 注疏词条 span：手绘朱砂虚线 + 悬停气泡；文本选区不受影响（user-select 继承正文）。
 *  下划线宿主用 inline-block + lineHeight:1 让画布只包住字面（em box），
 *  否则内联 span 的 offsetHeight = 整行行盒高（含上下半行距），
 *  recipe 里 `y = h - …` 会顺着行盒底部越沉越下——这正是「波浪线过度下移」的根因。 */
function AnchoredTerm({ segment }: { segment: Segment }) {
  const { ann, seed } = segment.anchor!;
  const { hostRef, hostProps, node } = useInk({
    recipe: annotUnderlineRecipe,
    params: {},
    seed,
    pad: 3,
  });
  return (
    <AnnotationBubble ann={ann}>
      <span
        ref={hostRef}
        {...hostProps}
        className="isolate inline-block cursor-help"
        style={{ position: "relative", lineHeight: 1 }}
      >
        {node}
        {segment.emphasis ? (
          // 强调与注疏重叠：波浪线整体上移 2.5px，压在朱砂虚线上方错位叠加（design D6）
          <Underline
            kind={EMPHASIS_MARK.kind}
            tone={EMPHASIS_MARK.tone}
            weight={EMPHASIS_MARK.weight}
            seed={segment.emphasis.seed}
            className="[&>svg]:-translate-y-[2.5px]"
          >
            {segment.text}
          </Underline>
        ) : (
          segment.text
        )}
      </span>
    </AnnotationBubble>
  );
}
