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

/**
 * 行内强调锚定（change add-text-marks）：复用注疏的 term/occurrence 机制，
 * 锚定段落内第 N 次出现（1 基，非重叠匹配）。
 */
export interface Emphasis {
  paragraph_index: number | null;
  term: string;
  occurrence: number;
}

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
  /** 小标题段索引（change add-text-marks）；旧行 null = 无小标题 */
  headings: number[] | null;
  /** 行内强调锚定；旧行 null = 无强调 */
  emphases: Emphasis[] | null;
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
  /** 章内小标题段索引（自存文字才有；策展作品缺省不渲染） */
  headings?: number[] | null;
  /** 行内强调锚定（自存文字才有；策展作品缺省不渲染） */
  emphases?: Emphasis[] | null;
  source_reference: string;
  rights_status: "public_domain" | "licensed" | "original";
  _computed: {
    char_count: number;
    layout_tier: LayoutTier;
    target_width_px: number;
    content_hash: string;
  };
}

/**
 * 自存文字 → ReadingCard 认的 Work 形状（change add-collections D6 / add-user-doc-import D4）：
 * 导入的扩展字段（注疏/旁文/底本/体裁/小标题/强调）非 null 就透传，null（旧粘贴行）回落原先默认
 * （category="prose" 左对齐、annotations=[]、旁文 null），_computed 取预计算字段，
 * 阅读时长同 ETL 口径（350 字/分钟，封顶 15）。
 */
export function userDocToWork(doc: UserDocDto): Work {
  return {
    id: doc.id,
    title: doc.title,
    subtitle: doc.subtitle,
    author: doc.author,
    era_or_period: doc.era_or_period,
    translator: doc.translator,
    category: doc.category ?? "prose",
    preface: doc.preface,
    paragraphs: doc.paragraphs,
    stanza_breaks: doc.stanza_breaks,
    postscript: doc.postscript,
    estimated_read_minutes: Math.max(1, Math.min(15, Math.ceil(doc.char_count / 350))),
    annotations: doc.annotations ?? [],
    headings: doc.headings ?? null,
    emphases: doc.emphases ?? null,
    source_reference: doc.source_reference ?? "",
    rights_status: "original",
    _computed: {
      char_count: doc.char_count,
      layout_tier: doc.layout_tier,
      target_width_px: doc.target_width_px,
      content_hash: `ud:${doc.id}`,
    },
  };
}
