/*
 * scripts/lib/schema.ts — 入库静态校验契约（DATA.md §6 原样移植，适配 zod v4）
 * 任何一项断言失败即阻断构建（process.exit(1)）。
 */
import { z } from "zod";

export const AnnotationSchema = z.object({
  target: z.enum(["body", "title", "preface"]).default("body"),
  paragraph_index: z.number().int().nonnegative().nullable().default(null),
  term: z.string().min(1),
  occurrence: z.number().int().positive().default(1),
  phonetic: z.string().nullable().default(null),
  explanation: z.string().min(2).max(48, "注释气泡释义严禁超过 48 字，以适配 180px 宽度"),
});

export const WorkCorpusSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_]+$/),
    title: z.string().min(1),
    subtitle: z.string().nullable().default(null),
    author: z.string().min(1),
    era_or_period: z.string().nullable().default(null),
    translator: z.string().nullable().default(null),
    category: z.enum(["poem", "prose", "story"]),
    preface: z.string().nullable().default(null),
    paragraphs: z.array(z.string().min(1)).min(1),
    stanza_breaks: z.array(z.number().int().nonnegative()).nullable().default(null),
    postscript: z.string().nullable().default(null),
    estimated_read_minutes: z.number().int().min(1).max(15),
    annotations: z.array(AnnotationSchema).default([]),
    source_reference: z.string().min(2),
    rights_status: z.enum(["public_domain", "licensed", "original"]),
  })
  .superRefine((work, ctx) => {
    // 1. 校验分阕索引合法性
    if (work.stanza_breaks) {
      for (const brk of work.stanza_breaks) {
        if (brk >= work.paragraphs.length - 1) {
          ctx.addIssue({
            code: "custom",
            message: `[${work.id}] stanza_breaks 索引 (${brk}) 超出有效段落边界`,
          });
        }
      }
    }

    // 2. 校验每个注疏词条在目标文本中的真实出现次数 >= occurrence
    for (const ann of work.annotations) {
      let sourceText = "";
      if (ann.target === "title") {
        sourceText = `${work.title} ${work.subtitle ?? ""}`;
      } else if (ann.target === "preface") {
        sourceText = work.preface ?? "";
      } else {
        if (ann.paragraph_index === null || ann.paragraph_index >= work.paragraphs.length) {
          ctx.addIssue({
            code: "custom",
            message: `[${work.id}] 词条「${ann.term}」的 paragraph_index (${ann.paragraph_index}) 越界`,
          });
          continue;
        }
        sourceText = work.paragraphs[ann.paragraph_index];
      }

      const matches = sourceText.split(ann.term).length - 1;
      if (matches < ann.occurrence) {
        ctx.addIssue({
          code: "custom",
          message: `[${work.id}] 词条「${ann.term}」在 ${ann.target} 中仅出现 ${matches} 次，无法锚定第 ${ann.occurrence} 次`,
        });
      }
    }
  });

export type WorkCorpus = z.infer<typeof WorkCorpusSchema>;
export type Annotation = z.infer<typeof AnnotationSchema>;

/** 编译期预计算字段（DATA.md §3.1 `_computed`） */
export const ComputedSchema = z.object({
  char_count: z.number().int().positive(),
  layout_tier: z.enum(["S", "M", "L"]),
  target_width_px: z.union([z.literal(240), z.literal(340), z.literal(380)]),
  content_hash: z.string().regex(/^[0-9a-f]{8}$/),
});

export type Computed = z.infer<typeof ComputedSchema>;
