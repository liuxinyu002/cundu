/*
 * Work 类型契约 —— DATA.md §3 v1.3 Schema / §6 Zod 契约的前端镜像。
 * Phase 1 位于 data/seed.ts，Phase 2 起数据经 IPC（db.rs DTO）接入。
 */

export type Category = "poem" | "prose" | "story";
export type AnnotationTarget = "body" | "title" | "preface";
export type LayoutTier = "S" | "M" | "L";

export interface Annotation {
  target: AnnotationTarget;
  /** target 为 body 时为段落索引；title / preface 时为 null */
  paragraph_index: number | null;
  term: string;
  occurrence: number;
  phonetic: string | null;
  explanation: string;
}

export interface Work {
  id: string;
  title: string;
  subtitle: string | null;
  author: string;
  era_or_period: string | null;
  translator: string | null;
  category: Category;
  preface: string | null;
  paragraphs: string[];
  /** 在哪些 paragraph_index 下方插入分阕留白 */
  stanza_breaks: number[] | null;
  postscript: string | null;
  estimated_read_minutes: number;
  annotations: Annotation[];
  source_reference: string;
  rights_status: "public_domain" | "licensed" | "original";
  _computed: {
    char_count: number;
    layout_tier: LayoutTier;
    target_width_px: number;
    content_hash: string;
  };
}
