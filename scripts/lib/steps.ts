/*
 * scripts/lib/steps.ts — 开源语料入库 6 道清洗与校验工序（DATA.md §4）
 * 全部为纯函数；OpenCC 转换器为模块级单例。
 */
import * as OpenCC from "opencc-js";

/* ---------------- 工序 1：诗词断行粒度重切 ---------------- */

/** 一联一行 → 一句一行：按句内逗号/句号/问号/叹号/分号切分，保留标点 */
export function splitCouplet(line: string): string[] {
  return line
    .split(/(?<=[，。？！；、])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function splitCoupletParagraphs(paragraphs: string[]): string[] {
  return paragraphs.flatMap(splitCouplet);
}

/* ---------------- 工序 2：繁简转换（古汉语消歧） ---------------- */

const t2s = OpenCC.Converter({ from: "t", to: "cn" });

/** 保护词表：转换前后保持原形（当前语料中需防误改的词形） */
export const PROTECTED_TERMS: string[] = ["返景", "珮環", "珮环"];

/** OpenCC 未收录的异体字 → 规范字（策展复核沉淀） */
export const VARIANT_FIX: Record<string, string> = {
  偸: "偷",
  螘: "蚁",
  // 本语料中「著」均为「着」之繁体（守著窗兒/更著風和雨/天著了火）；
  // 若将来语料出现「著名」「著作」义需改用语境级保护
  著: "着",
  囘: "回",
  吿: "告",
  眞: "真",
  羣: "群",
  竚: "伫",
  淸: "清",
  懮: "忧",
  逕: "径",
  徑: "径",
  篛: "箬",
  艣: "橹",
  顚: "颠",
  顛: "颠",
  歎: "叹",
  嘆: "叹",
  恥: "耻",
  睠: "眷",
  婣: "姻",
  畧: "略",
  儬: "净",
  凔: "沧",
  潠: "巽",
};

function applyVariantFix(text: string): string {
  return [...text].map((ch) => VARIANT_FIX[ch] ?? ch).join("");
}

/** 保护词表占位替换 → OpenCC 繁转简 → 异体字修正 → 还原保护词 */
export function convertScript(text: string): string {
  const STASH = "\uE000"; // PUA 占位起始
  let out = text;
  const stash: string[] = [];
  PROTECTED_TERMS.forEach((term, i) => {
    const token = `${STASH}${i}\uE001`;
    while (out.includes(term)) {
      out = out.replace(term, token);
      stash.push(term);
    }
  });
  out = t2s(out);
  out = applyVariantFix(out);
  // 还原保护词（按 token 编号逆序）
  PROTECTED_TERMS.forEach((_, i) => {
    out = out.replaceAll(`${STASH}${i}\uE001`, PROTECTED_TERMS[i]);
  });
  return out;
}

/**
 * 通假字/古音字待审标记（工序2 半自动）：文本命中已知通假条目而作品未注疏时，
 * 生成待审词条（仅进入人工复核清单，不自动写入 annotations）。
 */
const LOAN_CANDIDATES: { term: string; note: string }[] = [
  { term: "返景", note: "景通「影」，日光回射。古本作景，通行本多改影，需人工裁决" },
  { term: "鹿柴", note: "柴读 zhài，同「寨」，栅篱义" },
];

export function collectLoanCandidates(
  text: string,
  existingTerms: string[],
): { term: string; note: string }[] {
  return LOAN_CANDIDATES.filter(
    (c) => text.includes(c.term) && !existingTerms.includes(c.term),
  );
}

/* ---------------- 工序 3：残卷过滤、角标剥离与眉批分离 ---------------- */

/** 命中残卷缺字 □ 或常见乱码 → 整篇剔除（阻断） */
export function isFragment(paragraphs: string[]): boolean {
  return paragraphs.some((p) => /[\u25A1\uFFFD]/.test(p));
}

/** 剥离 ①②③ 角标与「（一作「某」）」校勘夹注 */
export function stripInlineMarks(text: string): string {
  return text
    .replace(/[\u2460-\u2473\u3251-\u325F\u32B1-\u32BF]/g, "") // ①-⑳ 等
    .replace(/（一作[「"][^」"]*[」"]）/g, "")
    .replace(/（一作[^）]{1,6}）/g, "")
    .replace(/\(一作[^)]{1,6}\)/g, "");
}

/** 古人眉批（「某曰：…」独立段落）从正文分离 → 交由调用方并入 postscript */
export function isCommentParagraph(p: string): boolean {
  return /^[\u4e00-\u9fff]{1,4}曰[：:]/.test(p);
}

export function separatePostscript(paragraphs: string[], existing: string | null) {
  const comments = paragraphs.filter(isCommentParagraph);
  const body = paragraphs.filter((p) => !isCommentParagraph(p));
  const postscript = comments.length
    ? comments.join("")
    : existing;
  return { body, postscript };
}

/* ---------------- 工序 4：词牌/词题/小序归一化 ---------------- */

/**
 * 词牌（rhythmic）→ title、词题 → subtitle、题记小序 → preface。
 * 本批策展语料已在 raw 层归一化（无 rhythmic 字段），此步保留校验语义：
 * 携带 rhythmic 的未来语料同样能走通。
 */
export function normalizeTitleFields(raw: Record<string, unknown>): {
  title: string;
  subtitle: string | null;
  preface: string | null;
} {
  let title = raw.title as string;
  let subtitle = (raw.subtitle as string | null) ?? null;
  let preface = (raw.preface as string | null) ?? null;
  const rhythmic = raw.rhythmic as string | undefined;
  if (rhythmic) {
    subtitle = subtitle ?? title;
    title = rhythmic;
  }
  return { title, subtitle, preface };
}

/* ---------------- 工序 5：注疏浓缩门禁 ---------------- */

/* 15–48 字门禁由 Zod AnnotationSchema 强制（schema.ts）；此处仅导出复核清单用例 */

/* ---------------- 工序 6：字数门禁与排印规整 ---------------- */

export const MAX_CHAR_COUNT = 3500;

/** 直引号/「」/『』 → 弯引号（嵌套深度自动分层：外层“”内层‘’） */
export function normalizeQuotes(text: string): string {
  let out = "";
  const stack: string[] = [];
  for (const ch of text) {
    const isOpen = ch === "「" || ch === "『" || ch === "“";
    const isClose = ch === "」" || ch === "』" || ch === "”";
    if (isOpen) {
      out += stack.length === 0 ? "“" : "‘";
      stack.push(ch);
    } else if (isClose) {
      stack.pop();
      out += stack.length === 0 ? "”" : "’";
    } else {
      out += ch;
    }
  }
  return out;
}

/** 段首全角空格移除、省略号/破折号规整 */
export function normalizeTypography(text: string): string {
  return text
    .replace(/^[　\s]+/, "")
    .replace(/…+/g, "……")
    .replace(/—+/g, "——")
    .replace(/''|‘’+/g, "‘’");
}

export function normalizeParagraphs(paragraphs: string[]): string[] {
  return paragraphs
    .map((p) => normalizeQuotes(stripInlineMarks(normalizeTypography(p))))
    .filter((p) => p.length > 0);
}
