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

/**
 * 用户自存文字与合集（change add-collections）：collections.rs DTO 的前端镜像。
 * snake_case 透传，不做命名转换。
 */

/** get_user_doc / create_user_doc / import_user_doc 返回的完整 DTO
 *  导入扩展列（change add-user-doc-import）在旧粘贴行上为 null，渲染层回落默认。 */
export interface UserDocDto {
  id: string;
  title: string;
  subtitle: string | null;
  author: string;
  era_or_period: string | null;
  translator: string | null;
  category: Category | null;
  preface: string | null;
  paragraphs: string[];
  stanza_breaks: number[] | null;
  postscript: string | null;
  annotations: Annotation[];
  source_type: string | null;
  source_reference: string | null;
  char_count: number;
  layout_tier: LayoutTier;
  target_width_px: number;
  created_at: string;
}

/** list_user_docs 摘要（「我的」与添加自存文字选择器）；category 旧行回落 "prose" */
export interface UserDocSummaryDto {
  id: string;
  title: string;
  author: string;
  category: Category;
  char_count: number;
  layout_tier: LayoutTier;
  created_at: string;
}

/** list_collections：系统合集（计算视图）+ 用户自建合集 */
export interface CollectionDto {
  id: string;
  name: string;
  kind: "system" | "user";
  item_count: number;
  created_at: string | null;
}

/** list_collection_items：多态条目（work / user_doc） */
export interface CollectionItemDto {
  item_kind: "work" | "user_doc";
  item_id: string;
  title: string;
  subtitle: string | null;
  author: string;
  category: string;
  char_count: number;
  layout_tier: LayoutTier;
}

/** list_history：策展作品 + 自存文字，按 last_opened_at 倒序 */
export interface HistoryItemDto {
  item_kind: "work" | "user_doc";
  item_id: string;
  title: string;
  subtitle: string | null;
  author: string;
  era_or_period: string | null;
  category: string;
  char_count: number;
  layout_tier: LayoutTier;
  read_completed: boolean;
  last_opened_at: string;
}

/** 自存文字 id 前缀（collections.rs gen_id）：无 user_work_state，不进收藏/滚动进度库 */
export const isUserDocId = (id: string) => id.startsWith("ud_");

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
