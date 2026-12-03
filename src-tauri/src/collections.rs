/*
 * collections.rs — 合集与用户自存文字（change add-collections）
 *
 * - 三张用户侧表：user_docs / collections / collection_items（DATA.md §5 契约），
 *   仅存于本地 app_data_dir，不进随包 db、不进 daily_queue
 * - 系统合集（诗/文/故事/收藏/我的）为计算视图，不落表；collections 只存用户自建合集
 * - collection_items 为多态引用（item_kind + item_id），无外键，完整性在事务内校验
 * - 档位/字数口径与 ETL（scripts/lib/compute.ts）同源：<60 S、60–300 M、>300 L
 */
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::db::{db_set_favorite, Library};

/* ---------------- DDL（幂等；首启与升级路径共用） ---------------- */

const USER_DOCS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS user_docs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    paragraphs_json TEXT NOT NULL,
    char_count INTEGER NOT NULL,
    layout_tier TEXT NOT NULL CHECK(layout_tier IN ('S','M','L')),
    target_width_px INTEGER NOT NULL,
    scroll_top_px REAL NOT NULL DEFAULT 0,
    read_completed INTEGER NOT NULL DEFAULT 0,
    series TEXT,
    sort_key INTEGER,
    headings_json TEXT,
    emphases_json TEXT,
    created_at TEXT NOT NULL
)"#;

const COLLECTIONS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
)"#;

const COLLECTION_ITEMS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS collection_items (
    collection_id TEXT NOT NULL,
    item_kind TEXT NOT NULL CHECK(item_kind IN ('work','user_doc')),
    item_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (collection_id, item_kind, item_id)
)"#;

/// 在 init() 的 copy/attach+migrate 之后调用：首启搬运的 bundled db 不含用户表，
/// 既有安装升级也不含，统一在此幂等补建。
pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(USER_DOCS_DDL)
        .map_err(|e| format!("create user_docs: {e}"))?;
    conn.execute_batch(COLLECTIONS_DDL)
        .map_err(|e| format!("create collections: {e}"))?;
    conn.execute_batch(COLLECTION_ITEMS_DDL)
        .map_err(|e| format!("create collection_items: {e}"))?;
    // 已在用的 user_docs 无 last_opened_at（CREATE IF NOT EXISTS 不补列）
    ensure_column(conn, "user_docs", "last_opened_at", "TEXT")?;
    // 自存文字完成态 + 滚动位置（change add-user-doc-read）：旧行默认 0
    ensure_column(conn, "user_docs", "read_completed", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "user_docs", "scroll_top_px", "REAL NOT NULL DEFAULT 0")?;
    // change add-user-doc-import：注疏/旁文/底本扩展列，旧行 NULL（渲染层回落默认）
    for (column, decl) in [
        ("subtitle", "TEXT"),
        ("era_or_period", "TEXT"),
        ("translator", "TEXT"),
        ("category", "TEXT"),
        ("preface", "TEXT"),
        ("postscript", "TEXT"),
        ("stanza_breaks_json", "TEXT"),
        ("annotations_json", "TEXT"),
        ("source_type", "TEXT"),
        ("source_reference", "TEXT"),
    ] {
        ensure_column(conn, "user_docs", column, decl)?;
    }
    // change add-user-doc-ordering：系列名 + 组内序号，旧行 NULL（不参与系列排序）
    ensure_column(conn, "user_docs", "series", "TEXT")?;
    ensure_column(conn, "user_docs", "sort_key", "INTEGER")?;
    // change add-text-marks：小标题段索引 + 行内强调锚定，旧行 NULL（无结构标记）
    ensure_column(conn, "user_docs", "headings_json", "TEXT")?;
    ensure_column(conn, "user_docs", "emphases_json", "TEXT")?;
    Ok(())
}

/// 幂等补列：PRAGMA table_info 缺列时才 ALTER
fn ensure_column(conn: &Connection, table: &str, column: &str, decl: &str) -> Result<(), String> {
    let exists = {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .map_err(|e| e.to_string())?;
        let cols = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect::<Vec<_>>();
        cols.iter().any(|c| c == column)
    };
    if exists {
        return Ok(());
    }
    conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"), [])
        .map_err(|e| format!("add column {table}.{column}: {e}"))?;
    Ok(())
}

/* ---------------- 系统合集标识 ---------------- */

const SYS_POEM: &str = "sys_poem";
const SYS_PROSE: &str = "sys_prose";
const SYS_STORY: &str = "sys_story";
const SYS_FAVORITES: &str = "sys_favorites";
const SYS_MINE: &str = "sys_mine";

fn is_system_collection(id: &str) -> bool {
    matches!(id, SYS_POEM | SYS_PROSE | SYS_STORY | SYS_FAVORITES | SYS_MINE)
}

/* ---------------- DTO ---------------- */

#[derive(Serialize)]
pub struct CollectionDto {
    pub id: String,
    pub name: String,
    /// "system" | "user"
    pub kind: String,
    pub item_count: i64,
    pub created_at: Option<String>,
}

#[derive(Serialize)]
pub struct CollectionItemDto {
    /// "work" | "user_doc"
    pub item_kind: String,
    pub item_id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub author: String,
    /// work 取 works.category；user_doc 取 user_docs.category（旧行 NULL 回落 "prose"）
    pub category: String,
    pub char_count: i64,
    pub layout_tier: String,
}

/// 注疏条目（docs/data.md §6 AnnotationSchema 的 Rust 镜像，导入时反序列化 + 回传前端）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnotationDto {
    /// "body" | "title" | "preface"
    pub target: String,
    /// target 为 body 时为段落索引；title / preface 时为 null
    #[serde(default)]
    pub paragraph_index: Option<i64>,
    pub term: String,
    #[serde(default = "default_occurrence")]
    pub occurrence: i64,
    #[serde(default)]
    pub phonetic: Option<String>,
    pub explanation: String,
}

fn default_occurrence() -> i64 {
    1
}

/// 行内强调锚定（change add-text-marks）：复用注疏的 term/occurrence 机制
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmphasisDto {
    #[serde(default)]
    pub paragraph_index: Option<i64>,
    pub term: String,
    #[serde(default = "default_occurrence")]
    pub occurrence: i64,
}

#[derive(Debug, Serialize)]
pub struct UserDocDto {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub author: String,
    pub era_or_period: Option<String>,
    pub translator: Option<String>,
    pub category: Option<String>,
    pub preface: Option<String>,
    pub paragraphs: Vec<String>,
    pub stanza_breaks: Option<Vec<i64>>,
    pub postscript: Option<String>,
    pub annotations: Vec<AnnotationDto>,
    /// 小标题段索引（0 基）；旧行 null = 无小标题
    pub headings: Option<Vec<i64>>,
    /// 行内强调锚定；旧行 null = 无强调
    pub emphases: Option<Vec<EmphasisDto>>,
    pub source_type: Option<String>,
    pub source_reference: Option<String>,
    pub char_count: i64,
    pub layout_tier: String,
    pub target_width_px: i64,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct UserDocSummaryDto {
    pub id: String,
    pub title: String,
    pub author: String,
    /// 旧行无 category 列值 → COALESCE 回落 "prose"
    pub category: String,
    pub char_count: i64,
    pub layout_tier: String,
    pub created_at: String,
}

/// 阅读历史：策展作品与自存文字统一形状（按 last_opened_at 倒序）
#[derive(Serialize)]
pub struct HistoryItemDto {
    /// "work" | "user_doc"
    pub item_kind: String,
    pub item_id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub author: String,
    pub era_or_period: Option<String>,
    pub category: String,
    pub char_count: i64,
    pub layout_tier: String,
    pub read_completed: bool,
    pub last_opened_at: String,
}

/// 自存文字状态回读（get_user_doc_state）：滚动位置 + 完成态
#[derive(Serialize)]
pub struct UserDocStateDto {
    pub id: String,
    pub scroll_top_px: f64,
    pub read_completed: bool,
}

/* ---------------- 档位计算（与 ETL 阈值同源）与输入边界 ---------------- */

/// 防御性硬上限（D13）：超出拒绝，不做业务性字数限制
const MAX_DOC_CHARS: usize = 200_000;
const MAX_TITLE_CHARS: usize = 200;
const MAX_AUTHOR_CHARS: usize = 100;
const MAX_NAME_CHARS: usize = 100;

/// 非空白字符数（含标点），与 ETL charCount 同口径
pub(crate) fn char_count_of(paragraphs: &[String]) -> i64 {
    paragraphs
        .iter()
        .flat_map(|p| p.chars())
        .filter(|c| !c.is_whitespace())
        .count() as i64
}

/// <60 → S(310)，60–300 → M(376)，>300 → L(400)
pub(crate) fn layout_tier_of(count: i64) -> (&'static str, i64) {
    if count < 60 {
        ("S", 310)
    } else if count <= 300 {
        ("M", 376)
    } else {
        ("L", 400)
    }
}

/// 按空行拆段；段内换行保留（HTML 折叠为空白，不合并字词）
pub(crate) fn split_paragraphs(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur: Vec<&str> = Vec::new();
    let flush = |cur: &mut Vec<&str>, out: &mut Vec<String>| {
        if !cur.is_empty() {
            out.push(cur.join("\n").trim().to_string());
            cur.clear();
        }
    };
    for line in text.lines() {
        if line.trim().is_empty() {
            flush(&mut cur, &mut out);
        } else {
            cur.push(line.trim_end());
        }
    }
    flush(&mut cur, &mut out);
    out
}

/* ---------------- id 生成：前缀 + 时间戳 + 进程内序号 ---------------- */

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

fn gen_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{nanos:x}{seq:x}")
}

fn now_str(conn: &Connection) -> Result<String, String> {
    conn.query_row("SELECT datetime('now','localtime')", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

/* ---------------- 合集 ---------------- */

pub(crate) fn db_list_collections(conn: &Connection) -> Result<Vec<CollectionDto>, String> {
    // 系统合集计数：一次 GROUP BY 拿三体裁，收藏/我的各一条 COUNT（禁 N+1）
    let mut by_cat: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT category, COUNT(*) FROM works GROUP BY category")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (cat, n) = row.map_err(|e| e.to_string())?;
            by_cat.insert(cat, n);
        }
    }
    let favorites: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM works w JOIN user_work_state s ON s.work_id = w.id
             WHERE s.is_favorite = 1",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mine: i64 = conn
        .query_row("SELECT COUNT(*) FROM user_docs", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;

    let system = |id: &str, name: &str, count: i64| CollectionDto {
        id: id.to_string(),
        name: name.to_string(),
        kind: "system".to_string(),
        item_count: count,
        created_at: None,
    };
    let mut out = vec![
        system(SYS_POEM, "诗", by_cat.get("poem").copied().unwrap_or(0)),
        system(SYS_PROSE, "文", by_cat.get("prose").copied().unwrap_or(0)),
        system(SYS_STORY, "故事", by_cat.get("story").copied().unwrap_or(0)),
        system(SYS_FAVORITES, "收藏", favorites),
        system(SYS_MINE, "我的", mine),
    ];

    // 用户合集：条目数走 LEFT JOIN 聚合，created_at 倒序（同秒建库以 rowid 兜底）
    let mut stmt = conn
        .prepare(
            "SELECT c.id, c.name, c.created_at, COUNT(ci.item_id)
             FROM collections c
             LEFT JOIN collection_items ci ON ci.collection_id = c.id
             GROUP BY c.id
             ORDER BY c.created_at DESC, c.rowid DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(CollectionDto {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: "user".to_string(),
                item_count: r.get(3)?,
                created_at: Some(r.get(2)?),
            })
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn validate_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("请输入合集名称".into());
    }
    if trimmed.chars().count() > MAX_NAME_CHARS {
        return Err(format!("合集名称过长（上限 {MAX_NAME_CHARS} 字）"));
    }
    Ok(trimmed.to_string())
}

fn require_user_collection(conn: &Connection, id: &str) -> Result<(), String> {
    if is_system_collection(id) {
        return Err("系统合集只读".into());
    }
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM collections WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("合集不存在".into());
    }
    Ok(())
}

pub(crate) fn db_create_collection(conn: &Connection, name: &str) -> Result<CollectionDto, String> {
    let name = validate_name(name)?;
    let id = gen_id("col");
    let created_at = now_str(conn)?;
    conn.execute(
        "INSERT INTO collections (id, name, created_at) VALUES (?1, ?2, ?3)",
        params![id, name, created_at],
    )
    .map_err(|e| e.to_string())?;
    Ok(CollectionDto { id, name, kind: "user".to_string(), item_count: 0, created_at: Some(created_at) })
}

pub(crate) fn db_rename_collection(
    conn: &Connection,
    id: &str,
    name: &str,
) -> Result<(), String> {
    require_user_collection(conn, id)?;
    let name = validate_name(name)?;
    conn.execute(
        "UPDATE collections SET name = ?2 WHERE id = ?1",
        params![id, name],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 删自建合集：删合集 + 成员关系，不删作品/文字（幂等）
pub(crate) fn db_delete_collection(conn: &Connection, id: &str) -> Result<(), String> {
    if is_system_collection(id) {
        return Err("系统合集只读".into());
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM collection_items WHERE collection_id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM collections WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

/* ---------------- 条目 ---------------- */

fn item_exists(conn: &Connection, kind: &str, id: &str) -> Result<bool, String> {
    let table = match kind {
        "work" => "works",
        "user_doc" => "user_docs",
        _ => return Err("未知条目类型".into()),
    };
    let n: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE id = ?1"),
            params![id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

/// 加入合集：事务内校验目标存在，position = max+1；重复添加幂等成功
pub(crate) fn db_add_to_collection(
    conn: &Connection,
    collection_id: &str,
    item_kind: &str,
    item_id: &str,
) -> Result<(), String> {
    require_user_collection(conn, collection_id)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if !item_exists(&tx, item_kind, item_id)? {
        return Err("条目不存在或已删除".into());
    }
    let dup: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM collection_items
             WHERE collection_id = ?1 AND item_kind = ?2 AND item_id = ?3",
            params![collection_id, item_kind, item_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if dup > 0 {
        return Ok(());
    }
    let position: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM collection_items WHERE collection_id = ?1",
            params![collection_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO collection_items (collection_id, item_kind, item_id, position)
         VALUES (?1, ?2, ?3, ?4)",
        params![collection_id, item_kind, item_id, position],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

/// 移除条目：自建合集删成员关系（幂等）；收藏合集的移除 = 取消收藏（S 键同源）
pub(crate) fn db_remove_from_collection(
    conn: &Connection,
    collection_id: &str,
    item_kind: &str,
    item_id: &str,
) -> Result<(), String> {
    if collection_id == SYS_FAVORITES {
        if item_kind != "work" {
            return Err("收藏合集只含策展作品".into());
        }
        db_set_favorite(conn, item_id, false)?;
        return Ok(());
    }
    require_user_collection(conn, collection_id)?;
    conn.execute(
        "DELETE FROM collection_items
         WHERE collection_id = ?1 AND item_kind = ?2 AND item_id = ?3",
        params![collection_id, item_kind, item_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

const COLLECTION_ITEM_SELECT: &str = "SELECT 'work', w.id, w.title, w.subtitle, w.author,
    w.category, w.char_count, w.layout_tier
    FROM works w";

fn row_to_collection_item(r: &rusqlite::Row) -> rusqlite::Result<CollectionItemDto> {
    Ok(CollectionItemDto {
        item_kind: r.get(0)?,
        item_id: r.get(1)?,
        title: r.get(2)?,
        subtitle: r.get(3)?,
        author: r.get(4)?,
        category: r.get(5)?,
        char_count: r.get(6)?,
        layout_tier: r.get(7)?,
    })
}

/// 系统合集按查询解析，用户合集查 collection_items（按 position 升序）
pub(crate) fn db_list_collection_items(
    conn: &Connection,
    collection_id: &str,
) -> Result<Vec<CollectionItemDto>, String> {
    let collect = |sql: String, args: &[&dyn rusqlite::ToSql]| -> Result<Vec<CollectionItemDto>, String> {
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(args, row_to_collection_item)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    };

    match collection_id {
        SYS_POEM => collect(
            format!("{COLLECTION_ITEM_SELECT} WHERE w.category = ?1 ORDER BY w.char_count ASC, w.id ASC"),
            &[&"poem"],
        ),
        SYS_PROSE => collect(
            format!("{COLLECTION_ITEM_SELECT} WHERE w.category = ?1 ORDER BY w.char_count ASC, w.id ASC"),
            &[&"prose"],
        ),
        SYS_STORY => collect(
            format!("{COLLECTION_ITEM_SELECT} WHERE w.category = ?1 ORDER BY w.char_count ASC, w.id ASC"),
            &[&"story"],
        ),
        SYS_FAVORITES => collect(
            format!(
                "{COLLECTION_ITEM_SELECT}
                 JOIN user_work_state s ON s.work_id = w.id
                 WHERE s.is_favorite = 1
                 ORDER BY s.favorited_at DESC, w.id ASC"
            ),
            &[],
        ),
        SYS_MINE => {
            let mut stmt = conn
                .prepare(
                    "SELECT 'user_doc', id, title, NULL, author, COALESCE(category, 'prose'),
                            char_count, layout_tier
                     FROM user_docs
                     ORDER BY (series IS NOT NULL) DESC, series ASC,
                              (sort_key IS NULL) ASC, sort_key ASC,
                              created_at DESC, rowid DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], row_to_collection_item)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())
        }
        id => collect(
            "SELECT ci.item_kind, ci.item_id, COALESCE(w.title, d.title, ''),
                    w.subtitle, COALESCE(w.author, d.author, ''),
                    CASE ci.item_kind WHEN 'work' THEN w.category
                         ELSE COALESCE(d.category, 'prose') END,
                    COALESCE(w.char_count, d.char_count, 0),
                    COALESCE(w.layout_tier, d.layout_tier, 'S')
             FROM collection_items ci
             LEFT JOIN works w ON ci.item_kind = 'work' AND w.id = ci.item_id
             LEFT JOIN user_docs d ON ci.item_kind = 'user_doc' AND d.id = ci.item_id
             WHERE ci.collection_id = ?1 AND (w.id IS NOT NULL OR d.id IS NOT NULL)
             ORDER BY (d.series IS NOT NULL) DESC, d.series ASC,
                      (d.sort_key IS NULL) ASC, d.sort_key ASC,
                      ci.position ASC"
                .to_string(),
            &[&id],
        ),
    }
}

/* ---------------- 阅读历史：打开即记录 + 两类条目合并 ---------------- */

/// 打开即记录（每篇每次展开调用一次；重复打开刷新时间）。
/// works 写 user_work_state，自存文字写 user_docs.last_opened_at。
pub(crate) fn db_mark_item_opened(
    conn: &Connection,
    item_kind: &str,
    item_id: &str,
) -> Result<(), String> {
    match item_kind {
        "work" => crate::db::db_mark_work_opened(conn, item_id),
        "user_doc" => {
            let updated = conn
                .execute(
                    "UPDATE user_docs
                        SET last_opened_at = datetime('now','localtime'),
                            read_completed = MAX(read_completed,
                                CASE WHEN layout_tier = 'S' THEN 1 ELSE 0 END)
                     WHERE id = ?1",
                    params![item_id],
                )
                .map_err(|e| e.to_string())?;
            if updated == 0 {
                return Err("文字不存在或已删除".into());
            }
            Ok(())
        }
        _ => Err("未知条目类型".into()),
    }
}

/// 历史 = 有 last_opened_at 的策展作品 ∪ 自存文字，按打开时间倒序。
/* ---------------- 自存文字状态（滚动位置 + 完成态） ---------------- */

/// 自存文字进度写入：滚动位置直接覆盖，完成态 MAX 粘滞不回退（与 user_work_state 同口径）。
pub(crate) fn db_save_user_doc_progress(
    conn: &Connection,
    doc_id: &str,
    scroll_top_px: f64,
    read_completed: Option<bool>,
) -> Result<(), String> {
    let scroll = if scroll_top_px < 0.0 { 0.0 } else { scroll_top_px };
    let updated = conn
        .execute(
            "UPDATE user_docs
                SET scroll_top_px = ?1,
                    read_completed = MAX(read_completed, ?2)
             WHERE id = ?3",
            params![scroll, read_completed.unwrap_or(false) as i64, doc_id],
        )
        .map_err(|e| e.to_string())?;
    if updated == 0 {
        return Err("文字不存在或已删除".into());
    }
    Ok(())
}

/// 自存文字状态回读（恢复滚动位置；完成态供历史/其它页使用）。
pub(crate) fn db_get_user_doc_state(conn: &Connection, doc_id: &str) -> Result<UserDocStateDto, String> {
    let (scroll, completed): (f64, i64) = conn
        .query_row(
            "SELECT scroll_top_px, read_completed FROM user_docs WHERE id = ?1",
            params![doc_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "文字不存在或已删除".to_string())?;
    Ok(UserDocStateDto {
        id: doc_id.to_string(),
        scroll_top_px: scroll,
        read_completed: completed != 0,
    })
}

pub(crate) fn db_list_history(conn: &Connection) -> Result<Vec<HistoryItemDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT 'work', w.id, w.title, w.subtitle, w.author, w.era_or_period, w.category,
                    w.char_count, w.layout_tier, COALESCE(s.read_completed, 0), s.last_opened_at
             FROM works w JOIN user_work_state s ON s.work_id = w.id
             WHERE s.last_opened_at IS NOT NULL
             UNION ALL
             SELECT 'user_doc', d.id, d.title, NULL, d.author, NULL,
                    COALESCE(d.category, 'prose'),
                    d.char_count, d.layout_tier,
                    CASE WHEN d.layout_tier = 'S' THEN 1 ELSE COALESCE(d.read_completed, 0) END, d.last_opened_at
             FROM user_docs d
             WHERE d.last_opened_at IS NOT NULL
             ORDER BY 11 DESC, 2 ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(HistoryItemDto {
                item_kind: r.get(0)?,
                item_id: r.get(1)?,
                title: r.get(2)?,
                subtitle: r.get(3)?,
                author: r.get(4)?,
                era_or_period: r.get(5)?,
                category: r.get(6)?,
                char_count: r.get(7)?,
                layout_tier: r.get(8)?,
                read_completed: r.get::<_, i64>(9)? != 0,
                last_opened_at: r.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/* ---------------- 自存文字 ---------------- */

pub(crate) fn db_create_user_doc(
    conn: &Connection,
    title: &str,
    author: &str,
    text: &str,
) -> Result<UserDocDto, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("请输入标题".into());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("标题过长（上限 {MAX_TITLE_CHARS} 字）"));
    }
    let author = author.trim();
    if author.is_empty() {
        return Err("请输入作者".into());
    }
    if author.chars().count() > MAX_AUTHOR_CHARS {
        return Err(format!("作者过长（上限 {MAX_AUTHOR_CHARS} 字）"));
    }
    if text.chars().count() > MAX_DOC_CHARS {
        return Err("内容过长".into());
    }
    let paragraphs = split_paragraphs(text);
    if paragraphs.is_empty() {
        return Err("请输入正文".into());
    }
    let char_count = char_count_of(&paragraphs);
    let (layout_tier, target_width_px) = layout_tier_of(char_count);
    let id = gen_id("ud");
    let created_at = now_str(conn)?;
    let paragraphs_json = serde_json::to_string(&paragraphs).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO user_docs
            (id, title, author, paragraphs_json, char_count, layout_tier, target_width_px, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![id, title, author, paragraphs_json, char_count, layout_tier, target_width_px, created_at],
    )
    .map_err(|e| e.to_string())?;
    Ok(UserDocDto {
        id,
        title: title.to_string(),
        subtitle: None,
        author: author.to_string(),
        era_or_period: None,
        translator: None,
        category: None,
        preface: None,
        paragraphs,
        stanza_breaks: None,
        postscript: None,
        annotations: Vec::new(),
        headings: None,
        emphases: None,
        source_type: None,
        source_reference: None,
        char_count,
        layout_tier: layout_tier.to_string(),
        target_width_px,
        created_at,
    })
}

/// 删除自存文字：事务内级联删全部成员关系 + 正文（幂等；二次确认由前端做）
pub(crate) fn db_delete_user_doc(conn: &Connection, id: &str) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM collection_items WHERE item_kind = 'user_doc' AND item_id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM user_docs WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn db_list_user_docs(conn: &Connection) -> Result<Vec<UserDocSummaryDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, author, COALESCE(category, 'prose'), char_count, layout_tier, created_at
             FROM user_docs
             ORDER BY (series IS NOT NULL) DESC, series ASC,
                      (sort_key IS NULL) ASC, sort_key ASC,
                      created_at DESC, rowid DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(UserDocSummaryDto {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                category: r.get(3)?,
                char_count: r.get(4)?,
                layout_tier: r.get(5)?,
                created_at: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// NULL 列的 JSON 解析：旧行 / 空值 → None（不因为一个坏列整篇读不出来）
fn json_col<T: serde::de::DeserializeOwned>(raw: Option<String>) -> Option<T> {
    raw.and_then(|s| serde_json::from_str(&s).ok())
}

pub(crate) fn db_get_user_doc(conn: &Connection, id: &str) -> Result<UserDocDto, String> {
    conn.query_row(
        "SELECT id, title, subtitle, author, era_or_period, translator, category, preface,
                paragraphs_json, stanza_breaks_json, postscript, annotations_json,
                source_type, source_reference, char_count, layout_tier, target_width_px, created_at,
                headings_json, emphases_json
         FROM user_docs WHERE id = ?1",
        params![id],
        |r| {
            let paragraphs_json: String = r.get(8)?;
            Ok(UserDocDto {
                id: r.get(0)?,
                title: r.get(1)?,
                subtitle: r.get(2)?,
                author: r.get(3)?,
                era_or_period: r.get(4)?,
                translator: r.get(5)?,
                category: r.get(6)?,
                preface: r.get(7)?,
                paragraphs: serde_json::from_str(&paragraphs_json).unwrap_or_default(),
                stanza_breaks: json_col(r.get(9)?),
                postscript: r.get(10)?,
                annotations: json_col(r.get(11)?).unwrap_or_default(),
                source_type: r.get(12)?,
                source_reference: r.get(13)?,
                char_count: r.get(14)?,
                layout_tier: r.get(15)?,
                target_width_px: r.get(16)?,
                created_at: r.get(17)?,
                headings: json_col(r.get(18)?),
                emphases: json_col(r.get(19)?),
            })
        },
    )
    .map_err(|_| "文字不存在或已删除".to_string())
}

/* ---------------- 导入（change add-user-doc-import） ---------------- */

/// 导入契约（design D2）：必填 `title`/`author`/`paragraphs`，其余可选。
/// 未知字段（如 `source.retrieved_at`）按 serde 默认忽略，不落库。
#[derive(Deserialize)]
struct ImportDoc {
    title: String,
    author: String,
    paragraphs: Vec<String>,
    #[serde(default)]
    subtitle: Option<String>,
    #[serde(default)]
    era_or_period: Option<String>,
    #[serde(default)]
    translator: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    preface: Option<String>,
    #[serde(default)]
    stanza_breaks: Option<Vec<i64>>,
    #[serde(default)]
    postscript: Option<String>,
    #[serde(default)]
    source: Option<ImportSource>,
    #[serde(default)]
    annotations: Vec<AnnotationDto>,
    /// 小标题段索引（change add-text-marks），可空
    #[serde(default)]
    headings: Option<Vec<i64>>,
    /// 行内强调锚定，可空（缺省或 null 均视为无强调）
    #[serde(default)]
    emphases: Option<Vec<EmphasisDto>>,
    /// 系列名/书名（change add-user-doc-ordering），可空
    #[serde(default)]
    series: Option<String>,
    /// 组内序号，可空；非整数由 serde 解析失败拒绝
    #[serde(default)]
    sort_key: Option<i64>,
}

#[derive(Deserialize)]
struct ImportSource {
    #[serde(default)]
    r#type: Option<String>,
    #[serde(default)]
    reference: Option<String>,
}

/// 校验通过、待落库的导入结果
struct ImportedDoc {
    title: String,
    subtitle: Option<String>,
    author: String,
    era_or_period: Option<String>,
    translator: Option<String>,
    category: String,
    preface: Option<String>,
    paragraphs: Vec<String>,
    stanza_breaks: Option<Vec<i64>>,
    postscript: Option<String>,
    annotations: Vec<AnnotationDto>,
    headings: Option<Vec<i64>>,
    emphases: Vec<EmphasisDto>,
    source_type: Option<String>,
    source_reference: Option<String>,
    series: Option<String>,
    sort_key: Option<i64>,
    char_count: i64,
    layout_tier: &'static str,
    target_width_px: i64,
}

/// 注疏释义长度上下限（docs/data.md §6：2..=48，适配 180px 气泡宽度）
const MIN_EXPLANATION_CHARS: usize = 2;
const MAX_EXPLANATION_CHARS: usize = 48;
const CATEGORIES: [&str; 3] = ["poem", "prose", "story"];

fn trim_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// 注疏锚定校验（D5：口径与 docs/data.md §6 superRefine 一致）
fn validate_annotations(
    annotations: &[AnnotationDto],
    title: &str,
    subtitle: Option<&str>,
    preface: Option<&str>,
    paragraphs: &[String],
) -> Result<(), String> {
    for (i, ann) in annotations.iter().enumerate() {
        let n = i + 1;
        let len = ann.explanation.chars().count();
        if !(MIN_EXPLANATION_CHARS..=MAX_EXPLANATION_CHARS).contains(&len) {
            return Err(format!(
                "第 {n} 条注疏「{}」释义 {len} 字，需 {MIN_EXPLANATION_CHARS}–{MAX_EXPLANATION_CHARS} 字",
                ann.term
            ));
        }
        if ann.term.trim().is_empty() {
            return Err(format!("第 {n} 条注疏的 term 为空"));
        }
        if ann.occurrence < 1 {
            return Err(format!("第 {n} 条注疏「{}」的 occurrence 需为正整数", ann.term));
        }
        let source = match ann.target.as_str() {
            "title" => format!("{title} {}", subtitle.unwrap_or("")),
            "preface" => preface.unwrap_or("").to_string(),
            "body" => {
                let Some(idx) = ann.paragraph_index else {
                    return Err(format!("第 {n} 条注疏「{}」缺少 paragraph_index", ann.term));
                };
                match usize::try_from(idx).ok().and_then(|i| paragraphs.get(i)) {
                    Some(p) => p.clone(),
                    None => {
                        return Err(format!(
                            "第 {n} 条注疏「{}」的 paragraph_index ({idx}) 越界",
                            ann.term
                        ));
                    }
                }
            }
            other => {
                return Err(format!(
                    "第 {n} 条注疏 target 非法：{other}（仅 body/title/preface）"
                ));
            }
        };
        let matches = source.matches(ann.term.as_str()).count() as i64;
        if matches < ann.occurrence {
            return Err(format!(
                "第 {n} 条注疏「{}」在 {} 中仅出现 {matches} 次，无法锚定第 {} 次",
                ann.term, ann.target, ann.occurrence
            ));
        }
    }
    Ok(())
}

/// 结构标记校验（change add-text-marks）：小标题段索引合法、强调锚定命中
fn validate_text_marks(
    headings: &Option<Vec<i64>>,
    emphases: &[EmphasisDto],
    paragraphs: &[String],
) -> Result<(), String> {
    for (i, idx) in headings.iter().flatten().enumerate() {
        if usize::try_from(*idx).ok().is_none_or(|n| n >= paragraphs.len()) {
            return Err(format!("第 {} 个小标题段索引 ({idx}) 越界", i + 1));
        }
    }
    for (i, em) in emphases.iter().enumerate() {
        let n = i + 1;
        if em.term.trim().is_empty() {
            return Err(format!("第 {n} 条强调的 term 为空"));
        }
        if em.occurrence < 1 {
            return Err(format!("第 {n} 条强调「{}」的 occurrence 需为正整数", em.term));
        }
        let Some(idx) = em.paragraph_index else {
            return Err(format!("第 {n} 条强调「{}」缺少 paragraph_index", em.term));
        };
        let Some(p) = usize::try_from(idx).ok().and_then(|i| paragraphs.get(i)) else {
            return Err(format!(
                "第 {n} 条强调「{}」的 paragraph_index ({idx}) 越界",
                em.term
            ));
        };
        let matches = p.matches(em.term.as_str()).count() as i64;
        if matches < em.occurrence {
            return Err(format!(
                "第 {n} 条强调「{}」在段 {idx} 中仅出现 {matches} 次，无法锚定第 {} 次",
                em.term, em.occurrence
            ));
        }
    }
    Ok(())
}

/// 必填/长度/枚举/分阕/注疏逐项校验，任一失败整单拒绝
fn validate_import(doc: ImportDoc) -> Result<ImportedDoc, String> {
    let title = doc.title.trim().to_string();
    if title.is_empty() {
        return Err("缺少必填项：title".into());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("标题过长（上限 {MAX_TITLE_CHARS} 字）"));
    }
    let author = doc.author.trim().to_string();
    if author.is_empty() {
        return Err("缺少必填项：author".into());
    }
    if author.chars().count() > MAX_AUTHOR_CHARS {
        return Err(format!("作者过长（上限 {MAX_AUTHOR_CHARS} 字）"));
    }
    if doc.paragraphs.is_empty() {
        return Err("缺少必填项：paragraphs".into());
    }
    let mut paragraphs = Vec::with_capacity(doc.paragraphs.len());
    for p in &doc.paragraphs {
        let p = p.trim();
        if p.is_empty() {
            return Err("正文存在空段落".into());
        }
        paragraphs.push(p.to_string());
    }
    let char_count = char_count_of(&paragraphs);
    if char_count > MAX_DOC_CHARS as i64 {
        return Err("内容过长".into());
    }

    let category = doc
        .category
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| "prose".to_string());
    if !CATEGORIES.contains(&category.as_str()) {
        return Err(format!("category 非法：{category}（仅 poem/prose/story）"));
    }

    let subtitle = trim_opt(doc.subtitle);
    let preface = trim_opt(doc.preface);
    let series = trim_opt(doc.series);
    if series
        .as_ref()
        .is_some_and(|s| s.chars().count() > MAX_TITLE_CHARS)
    {
        return Err(format!("系列名过长（上限 {MAX_TITLE_CHARS} 字）"));
    }
    let stanza_breaks = doc.stanza_breaks.filter(|v| !v.is_empty());
    if let Some(breaks) = &stanza_breaks {
        for brk in breaks {
            if *brk < 0 || *brk as usize >= paragraphs.len() - 1 {
                return Err(format!("stanza_breaks 索引 ({brk}) 超出有效段落边界"));
            }
        }
    }

    validate_annotations(
        &doc.annotations,
        &title,
        subtitle.as_deref(),
        preface.as_deref(),
        &paragraphs,
    )?;

    let headings = doc.headings.filter(|v| !v.is_empty());
    validate_text_marks(
        &headings,
        doc.emphases.as_deref().unwrap_or(&[]),
        &paragraphs,
    )?;

    let (layout_tier, target_width_px) = layout_tier_of(char_count);
    Ok(ImportedDoc {
        title,
        subtitle,
        author,
        era_or_period: trim_opt(doc.era_or_period),
        translator: trim_opt(doc.translator),
        category,
        preface,
        paragraphs,
        stanza_breaks,
        postscript: trim_opt(doc.postscript),
        annotations: doc.annotations,
        headings,
        emphases: doc.emphases.unwrap_or_default(),
        source_type: trim_opt(doc.source.as_ref().and_then(|s| s.r#type.clone())),
        source_reference: trim_opt(doc.source.as_ref().and_then(|s| s.reference.clone())),
        series,
        sort_key: doc.sort_key,
        char_count,
        layout_tier,
        target_width_px,
    })
}

fn insert_imported_doc(conn: &Connection, doc: ImportedDoc) -> Result<UserDocDto, String> {
    let id = gen_id("ud");
    let created_at = now_str(conn)?;
    let paragraphs_json = serde_json::to_string(&doc.paragraphs).map_err(|e| e.to_string())?;
    let stanza_breaks_json = match &doc.stanza_breaks {
        Some(v) => Some(serde_json::to_string(v).map_err(|e| e.to_string())?),
        None => None,
    };
    let annotations_json = if doc.annotations.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&doc.annotations).map_err(|e| e.to_string())?)
    };
    let headings_json = match &doc.headings {
        Some(v) => Some(serde_json::to_string(v).map_err(|e| e.to_string())?),
        None => None,
    };
    let emphases_json = if doc.emphases.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&doc.emphases).map_err(|e| e.to_string())?)
    };
    conn.execute(
        "INSERT INTO user_docs
            (id, title, subtitle, author, era_or_period, translator, category, preface,
             paragraphs_json, stanza_breaks_json, postscript, annotations_json,
             source_type, source_reference, series, sort_key, char_count, layout_tier,
             target_width_px, created_at, headings_json, emphases_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
                 ?19, ?20, ?21, ?22)",
        params![
            id,
            doc.title,
            doc.subtitle,
            doc.author,
            doc.era_or_period,
            doc.translator,
            doc.category,
            doc.preface,
            paragraphs_json,
            stanza_breaks_json,
            doc.postscript,
            annotations_json,
            doc.source_type,
            doc.source_reference,
            doc.series,
            doc.sort_key,
            doc.char_count,
            doc.layout_tier,
            doc.target_width_px,
            created_at,
            headings_json,
            emphases_json
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(UserDocDto {
        id,
        title: doc.title,
        subtitle: doc.subtitle,
        author: doc.author,
        era_or_period: doc.era_or_period,
        translator: doc.translator,
        category: Some(doc.category),
        preface: doc.preface,
        paragraphs: doc.paragraphs,
        stanza_breaks: doc.stanza_breaks,
        postscript: doc.postscript,
        annotations: doc.annotations,
        headings: doc.headings,
        emphases: if doc.emphases.is_empty() {
            None
        } else {
            Some(doc.emphases)
        },
        source_type: doc.source_type,
        source_reference: doc.source_reference,
        char_count: doc.char_count,
        layout_tier: doc.layout_tier.to_string(),
        target_width_px: doc.target_width_px,
        created_at,
    })
}

/// JSON 文本 → 解析 → 校验 → 落库（解析/校验/成功三类日志点）
pub(crate) fn import_user_doc_json(conn: &Connection, json: &str) -> Result<UserDocDto, String> {
    let parsed: ImportDoc = serde_json::from_str(json).map_err(|e| {
        log::warn!("import_user_doc 解析失败：{e}");
        format!("JSON 解析失败：{e}")
    })?;
    let doc = validate_import(parsed).map_err(|e| {
        log::warn!("import_user_doc 校验拒绝：{e}");
        e
    })?;
    let out = insert_imported_doc(conn, doc)?;
    log::info!(
        "import_user_doc 落库成功：id={} title={} char_count={}",
        out.id,
        out.title,
        out.char_count
    );
    Ok(out)
}

/// 文件 → 读取（读取失败日志点）→ import_user_doc_json → 落库成功后删除源文件
pub(crate) fn import_user_doc_from_path(
    conn: &Connection,
    path: &str,
) -> Result<UserDocDto, String> {
    let json = std::fs::read_to_string(path).map_err(|e| {
        log::warn!("import_user_doc 读取失败：{path} {e}");
        format!("读取文件失败：{e}")
    })?;
    let out = import_user_doc_json(conn, &json)?;
    // 落库成功 → 删源文件（失败只记日志：行已写入，不该让整单报错；失败保留文件供修正重导）
    match std::fs::remove_file(path) {
        Ok(()) => log::info!("import_user_doc 已删除源文件：{path}"),
        Err(e) => log::warn!("import_user_doc 源文件删除失败：{path} {e}"),
    }
    Ok(out)
}

#[tauri::command]
pub fn list_collections(lib: State<Library>) -> Result<Vec<CollectionDto>, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_list_collections(&conn)
}

#[tauri::command]
pub fn create_collection(lib: State<Library>, name: String) -> Result<CollectionDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_create_collection(&conn, &name)
}

#[tauri::command]
pub fn rename_collection(lib: State<Library>, id: String, name: String) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_rename_collection(&conn, &id, &name)
}

#[tauri::command]
pub fn delete_collection(lib: State<Library>, id: String) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_delete_collection(&conn, &id)
}

#[tauri::command]
pub fn list_collection_items(
    lib: State<Library>,
    id: String,
) -> Result<Vec<CollectionItemDto>, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_list_collection_items(&conn, &id)
}

#[tauri::command]
pub fn add_to_collection(
    lib: State<Library>,
    id: String,
    item_kind: String,
    item_id: String,
) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_add_to_collection(&conn, &id, &item_kind, &item_id)
}

#[tauri::command]
pub fn remove_from_collection(
    lib: State<Library>,
    id: String,
    item_kind: String,
    item_id: String,
) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_remove_from_collection(&conn, &id, &item_kind, &item_id)
}

#[tauri::command]
pub fn create_user_doc(
    lib: State<Library>,
    title: String,
    author: String,
    text: String,
) -> Result<UserDocDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_create_user_doc(&conn, &title, &author, &text)
}

#[tauri::command]
pub fn mark_item_opened(
    lib: State<Library>,
    item_kind: String,
    item_id: String,
) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_mark_item_opened(&conn, &item_kind, &item_id)
}

#[tauri::command]
pub fn save_user_doc_progress(
    lib: State<Library>,
    id: String,
    scroll_top_px: f64,
    read_completed: Option<bool>,
) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_save_user_doc_progress(&conn, &id, scroll_top_px, read_completed)
}

#[tauri::command]
pub fn get_user_doc_state(lib: State<Library>, id: String) -> Result<UserDocStateDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_get_user_doc_state(&conn, &id)
}

#[tauri::command]
pub fn list_history(lib: State<Library>) -> Result<Vec<HistoryItemDto>, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_list_history(&conn)
}

#[tauri::command]
pub fn delete_user_doc(lib: State<Library>, id: String) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_delete_user_doc(&conn, &id)
}

#[tauri::command]
pub fn list_user_docs(lib: State<Library>) -> Result<Vec<UserDocSummaryDto>, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_list_user_docs(&conn)
}

#[tauri::command]
pub fn get_user_doc(lib: State<Library>, id: String) -> Result<UserDocDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_get_user_doc(&conn, &id)
}

#[tauri::command]
pub fn import_user_doc(lib: State<Library>, path: String) -> Result<UserDocDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    import_user_doc_from_path(&conn, &path)
}

/* ---------------- 单测 ---------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE works (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT,
                author TEXT NOT NULL, era_or_period TEXT, category TEXT NOT NULL,
                char_count INTEGER NOT NULL, layout_tier TEXT NOT NULL
             );
             CREATE TABLE user_work_state (
                work_id TEXT PRIMARY KEY, is_favorite INTEGER NOT NULL DEFAULT 0,
                favorited_at DATETIME,
                scroll_top_px REAL NOT NULL DEFAULT 0,
                read_completed INTEGER NOT NULL DEFAULT 0,
                last_opened_at DATETIME,
                saved_content_hash TEXT
             );
             INSERT INTO works (id, title, subtitle, author, era_or_period, category, char_count, layout_tier) VALUES
                ('p1', '静夜思', NULL, '李白', '唐', 'poem', 20, 'S'),
                ('p2', '春晓', NULL, '孟浩然', '唐', 'poem', 20, 'S'),
                ('s1', '记承天寺夜游', '苏轼小品', '苏轼', '宋', 'prose', 85, 'M'),
                ('g1', '狐友', NULL, '纪昀', '清', 'story', 405, 'L');
             INSERT INTO user_work_state (work_id, is_favorite, favorited_at) VALUES
                ('p1', 1, '2026-11-15 08:00:00');",
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        conn
    }

    /* ---------------- 档位与 id ---------------- */

    #[test]
    fn tier_boundaries_match_etl() {
        assert_eq!(layout_tier_of(0), ("S", 310));
        assert_eq!(layout_tier_of(59), ("S", 310));
        assert_eq!(layout_tier_of(60), ("M", 376));
        assert_eq!(layout_tier_of(300), ("M", 376));
        assert_eq!(layout_tier_of(301), ("L", 400));
    }

    #[test]
    fn ids_are_prefixed_and_unique() {
        let mut seen = HashSet::new();
        for _ in 0..10_000 {
            let ud = gen_id("ud");
            let col = gen_id("col");
            assert!(ud.starts_with("ud_"));
            assert!(col.starts_with("col_"));
            assert!(seen.insert(ud), "ud id 碰撞");
            assert!(seen.insert(col), "col id 碰撞");
        }
    }

    /* ---------------- 拆段 ---------------- */

    #[test]
    fn splits_paragraphs_on_blank_lines() {
        let text = "第一段第一行\n第一段第二行\n\n  第二段  \n\n\n第三段\n";
        assert_eq!(
            split_paragraphs(text),
            vec![
                "第一段第一行\n第一段第二行".to_string(),
                "第二段".to_string(),
                "第三段".to_string(),
            ]
        );
        assert!(split_paragraphs("   \n\n  ").is_empty());
    }

    /* ---------------- 合集 CRUD ---------------- */

    #[test]
    fn lists_system_collections_with_counts() {
        let conn = test_conn();
        let cols = db_list_collections(&conn).unwrap();
        let names: Vec<(&str, &str, i64)> = cols
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str(), c.item_count))
            .collect();
        assert_eq!(
            names,
            vec![
                (SYS_POEM, "诗", 2),
                (SYS_PROSE, "文", 1),
                (SYS_STORY, "故事", 1),
                (SYS_FAVORITES, "收藏", 1),
                (SYS_MINE, "我的", 0),
            ],
            "系统合集固定顺序（诗→文→故事→收藏→我的）与计数"
        );
        assert!(cols.iter().all(|c| c.kind == "system" && c.created_at.is_none()));
    }

    #[test]
    fn create_rename_delete_collection() {
        let conn = test_conn();
        let c = db_create_collection(&conn, "  夜读  ").unwrap();
        assert_eq!(c.name, "夜读", "名称去除首尾空白");
        assert_eq!(c.item_count, 0);
        assert_eq!(c.kind, "user");

        db_rename_collection(&conn, &c.id, "深夜").unwrap();
        let cols = db_list_collections(&conn);
        let cols = cols.unwrap();
        assert_eq!(cols.last().unwrap().name, "深夜");
        assert_eq!(cols.last().unwrap().kind, "user");

        // 空名/超长名拒绝
        assert!(db_create_collection(&conn, "   ").is_err());
        assert!(db_create_collection(&conn, &"名".repeat(101)).is_err());

        // 系统合集不可删改
        assert!(db_rename_collection(&conn, SYS_POEM, "x").is_err());
        assert!(db_delete_collection(&conn, SYS_POEM).is_err());
    }

    #[test]
    fn delete_collection_keeps_items() {
        let conn = test_conn();
        let doc = db_create_user_doc(&conn, "标题", "佚名", "一二三\n\n四五六").unwrap();
        let c = db_create_collection(&conn, "合").unwrap();
        db_add_to_collection(&conn, &c.id, "work", "p1").unwrap();
        db_add_to_collection(&conn, &c.id, "user_doc", &doc.id).unwrap();

        db_delete_collection(&conn, &c.id).unwrap();
        assert!(db_list_collections(&conn).unwrap().iter().all(|x| x.id != c.id));
        // 成员关系清空，但作品与文字仍在原容器
        assert_eq!(db_list_collection_items(&conn, SYS_POEM).unwrap().len(), 2);
        assert_eq!(db_get_user_doc(&conn, &doc.id).unwrap().title, "标题");
        assert_eq!(db_get_user_doc(&conn, &doc.id).unwrap().paragraphs.len(), 2);
        // 幂等：再删一次不报错
        db_delete_collection(&conn, &c.id).unwrap();
    }

    /* ---------------- 条目 ---------------- */

    #[test]
    fn add_items_polymorphic_and_ordered() {
        let conn = test_conn();
        let doc = db_create_user_doc(&conn, "自存", "佚名", "正文").unwrap();
        let c = db_create_collection(&conn, "合").unwrap();
        db_add_to_collection(&conn, &c.id, "work", "s1").unwrap();
        db_add_to_collection(&conn, &c.id, "user_doc", &doc.id).unwrap();
        // 重复添加幂等，不产生重复行
        db_add_to_collection(&conn, &c.id, "work", "s1").unwrap();

        let items = db_list_collection_items(&conn, &c.id).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].item_kind, "work");
        assert_eq!(items[0].item_id, "s1");
        assert_eq!(items[0].category, "prose");
        assert_eq!(items[1].item_kind, "user_doc");
        assert_eq!(items[1].item_id, doc.id);
        assert_eq!(items[1].category, "prose");

        // 条目数回填到 list_collections
        let cols = db_list_collections(&conn).unwrap();
        assert_eq!(cols.last().unwrap().item_count, 2);

        // 目标不存在 / 系统合集不可编辑
        assert!(db_add_to_collection(&conn, &c.id, "work", "nope").is_err());
        assert!(db_add_to_collection(&conn, &c.id, "user_doc", "nope").is_err());
        assert!(db_add_to_collection(&conn, SYS_POEM, "work", "p1").is_err());

        // 移除：仅删成员关系，条目留存
        db_remove_from_collection(&conn, &c.id, "work", "s1").unwrap();
        db_remove_from_collection(&conn, &c.id, "work", "s1").unwrap();
        let items = db_list_collection_items(&conn, &c.id).unwrap();
        assert_eq!(items.len(), 1);
    }

    #[test]
    fn system_collection_queries_resolve_members() {
        let conn = test_conn();
        let poems = db_list_collection_items(&conn, SYS_POEM).unwrap();
        assert_eq!(poems.len(), 2);
        assert!(poems.iter().all(|i| i.category == "poem" && i.item_kind == "work"));

        let favs = db_list_collection_items(&conn, SYS_FAVORITES).unwrap();
        assert_eq!(favs.len(), 1);
        assert_eq!(favs[0].item_id, "p1");

        let doc = db_create_user_doc(&conn, "自存", "佚名", "正文").unwrap();
        let mine = db_list_collection_items(&conn, SYS_MINE).unwrap();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0].item_id, doc.id);
        assert_eq!(mine[0].item_kind, "user_doc");

        // 收藏合集的移除 = 取消收藏，作品本身保留
        db_remove_from_collection(&conn, SYS_FAVORITES, "work", "p1").unwrap();
        assert!(db_list_collection_items(&conn, SYS_FAVORITES).unwrap().is_empty());
        assert_eq!(db_list_collection_items(&conn, SYS_POEM).unwrap().len(), 2);
    }


    #[test]
    fn create_user_doc_persists_tier_and_paragraphs() {
        let conn = test_conn();
        let body = "床前明月光，疑是地上霜。\n\n举头望明月，低头思故乡。";
        let doc = db_create_user_doc(&conn, "静夜思抄", "佚名", body).unwrap();
        assert_eq!(doc.paragraphs.len(), 2);
        assert_eq!(doc.char_count, 24, "含标点的非空白字符数");
        assert_eq!(doc.layout_tier, "S");
        assert_eq!(doc.target_width_px, 310);

        let loaded = db_get_user_doc(&conn, &doc.id).unwrap();
        assert_eq!(loaded.title, "静夜思抄");
        assert_eq!(loaded.author, "佚名");
        assert_eq!(loaded.paragraphs, doc.paragraphs);
        assert_eq!(loaded.char_count, 24);
        assert_eq!(loaded.layout_tier, "S");
        assert_eq!(loaded.target_width_px, 310);

        let list = db_list_user_docs(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, doc.id);
    }

    #[test]
    fn create_user_doc_validates_input() {
        let conn = test_conn();
        assert_eq!(
            db_create_user_doc(&conn, "  ", "佚名", "正文").unwrap_err(),
            "请输入标题"
        );
        assert_eq!(
            db_create_user_doc(&conn, "题", "  ", "正文").unwrap_err(),
            "请输入作者"
        );
        assert_eq!(
            db_create_user_doc(&conn, "题", "佚名", "  \n\n ").unwrap_err(),
            "请输入正文"
        );
        // D13 防御性硬上限
        let huge = "字".repeat(MAX_DOC_CHARS + 1);
        assert_eq!(
            db_create_user_doc(&conn, "题", "佚名", &huge).unwrap_err(),
            "内容过长"
        );
        assert!(db_create_user_doc(&conn, &"题".repeat(201), "佚名", "正文").is_err());
        assert!(db_create_user_doc(&conn, "题", &"人".repeat(101), "正文").is_err());
    }

    #[test]
    fn delete_user_doc_cascades_membership() {
        let conn = test_conn();
        let doc = db_create_user_doc(&conn, "题", "佚名", "正文").unwrap();
        let a = db_create_collection(&conn, "甲").unwrap();
        let b = db_create_collection(&conn, "乙").unwrap();
        db_add_to_collection(&conn, &a.id, "user_doc", &doc.id).unwrap();
        db_add_to_collection(&conn, &b.id, "user_doc", &doc.id).unwrap();

        db_delete_user_doc(&conn, &doc.id).unwrap();
        assert!(db_get_user_doc(&conn, &doc.id).is_err());
        assert!(db_list_collection_items(&conn, &a.id).unwrap().is_empty());
        assert!(db_list_collection_items(&conn, &b.id).unwrap().is_empty());
        assert!(db_list_collection_items(&conn, SYS_MINE).unwrap().is_empty());
        // 幂等
        db_delete_user_doc(&conn, &doc.id).unwrap();
    }

    /* ---------------- 阅读历史：打开即记录 ---------------- */

    /// 「时间」以外的状态列：收藏/滚动位置/完成态/底本哈希
    fn state_snapshot(conn: &Connection, id: &str) -> (i64, f64, i64, Option<String>) {
        conn.query_row(
            "SELECT is_favorite, scroll_top_px, read_completed, saved_content_hash
             FROM user_work_state WHERE work_id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap()
    }

    #[test]
    fn mark_opened_records_and_refreshes_time() {
        let conn = test_conn();
        // 打开前不在历史里
        assert!(db_list_history(&conn).unwrap().is_empty());
        // p1 为 Tier S：滚动/哈希保持默认值，用于证明 mark_opened 不碰它们
        let before = state_snapshot(&conn, "p1");

        db_mark_item_opened(&conn, "work", "p1").unwrap();
        let hist = db_list_history(&conn).unwrap();
        assert_eq!(hist.len(), 1, "Tier S 短诗也要进历史");
        assert_eq!(hist[0].item_kind, "work");
        assert_eq!(hist[0].item_id, "p1");
        assert!(hist[0].read_completed, "Tier S 打开即读完");

        // 重复打开 → 刷新时间；滚动/收藏/底本哈希不被触碰，完成态粘滞
        conn.execute(
            "UPDATE user_work_state SET last_opened_at = '2020-01-01 00:00:00' WHERE work_id = 'p1'",
            [],
        )
        .unwrap();
        db_mark_item_opened(&conn, "work", "p1").unwrap();
        let hist = db_list_history(&conn).unwrap();
        assert!(
            hist[0].last_opened_at.as_str() > "2020-01-01 00:00:00",
            "重复阅读应刷新 last_opened_at"
        );
        let (fav, scroll, completed, hash) = state_snapshot(&conn, "p1");
        assert_eq!((fav, scroll, hash), (before.0, before.1, before.3));
        assert_eq!(completed, 1, "Tier S 完成态只升不降");
    }

    #[test]
    fn open_marks_completed_only_for_tier_s() {
        let conn = test_conn();
        // M / L 档仍需读到触底（db_save_scroll_progress），打开不算读完
        db_mark_item_opened(&conn, "work", "s1").unwrap();
        db_mark_item_opened(&conn, "work", "g1").unwrap();
        assert_eq!(state_snapshot(&conn, "s1").2, 0, "Tier M 打开不算读完");
        assert_eq!(state_snapshot(&conn, "g1").2, 0, "Tier L 打开不算读完");

        // 已读完后打开不撤销（MAX 粘滞）
        conn.execute(
            "UPDATE user_work_state SET read_completed = 1 WHERE work_id = 's1'",
            [],
        )
        .unwrap();
        db_mark_item_opened(&conn, "work", "s1").unwrap();
        assert_eq!(state_snapshot(&conn, "s1").2, 1);
    }

    #[test]
    fn user_doc_completed_only_on_bottom_for_ml() {
        let conn = test_conn();
        // M 档：>60 字（重复 80 字）
        let doc = db_create_user_doc(&conn, "长篇", "佚名", &"甲".repeat(80)).unwrap();
        assert_eq!(doc.layout_tier, "M");

        db_mark_item_opened(&conn, "user_doc", &doc.id).unwrap();
        assert!(
            !db_list_history(&conn).unwrap()[0].read_completed,
            "M 档自存文字打开不算读完"
        );

        // 触底写入 true + 滚动位置
        db_save_user_doc_progress(&conn, &doc.id, 240.0, Some(true)).unwrap();
        assert!(db_list_history(&conn).unwrap()[0].read_completed, "触底后打上已读完");
        assert_eq!(
            db_get_user_doc_state(&conn, &doc.id).unwrap().scroll_top_px,
            240.0,
            "滚动位置落库并回读"
        );

        // 滚动位置直接覆盖，完成态 MAX 粘滞不回退；负值钳制为 0
        db_save_user_doc_progress(&conn, &doc.id, -5.0, Some(false)).unwrap();
        assert!(db_list_history(&conn).unwrap()[0].read_completed, "完成态只升不降");
        assert_eq!(
            db_get_user_doc_state(&conn, &doc.id).unwrap().scroll_top_px,
            0.0,
            "负滚动位置钳制为 0"
        );

        assert!(db_save_user_doc_progress(&conn, "nope", 1.0, Some(true)).is_err());
        assert!(db_get_user_doc_state(&conn, "nope").is_err());
    }

    #[test]
    fn history_merges_works_and_user_docs_by_time() {
        let conn = test_conn();
        let doc = db_create_user_doc(&conn, "自存", "佚名", "正文\n\n第二段").unwrap();
        db_mark_item_opened(&conn, "work", "s1").unwrap();
        db_mark_item_opened(&conn, "user_doc", &doc.id).unwrap();

        // 手工拉开时间：自存文字更晚打开
        conn.execute(
            "UPDATE user_work_state SET last_opened_at = '2026-11-30 09:00:00' WHERE work_id = 's1'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE user_docs SET last_opened_at = '2026-11-30 21:00:00' WHERE id = ?1",
            params![doc.id],
        )
        .unwrap();

        let hist = db_list_history(&conn).unwrap();
        assert_eq!(hist.len(), 2);
        assert_eq!(hist[0].item_kind, "user_doc");
        assert_eq!(hist[0].item_id, doc.id);
        assert_eq!(hist[0].category, "prose", "自存文字按 prose 左对齐渲染");
        assert!(hist[0].read_completed, "Tier S 自存文字打开即读完");
        assert_eq!(hist[1].item_kind, "work");
        assert_eq!(hist[1].item_id, "s1");
        assert_eq!(hist[1].era_or_period.as_deref(), Some("宋"));
        // 未打开过的作品不进历史
        assert!(hist.iter().all(|h| h.item_id != "p2" && h.item_id != "p1"));
    }

    #[test]
    fn deleted_user_doc_leaves_history() {
        let conn = test_conn();
        let doc = db_create_user_doc(&conn, "自存", "佚名", "正文").unwrap();
        db_mark_item_opened(&conn, "user_doc", &doc.id).unwrap();
        assert_eq!(db_list_history(&conn).unwrap().len(), 1);
        db_delete_user_doc(&conn, &doc.id).unwrap();
        assert!(db_list_history(&conn).unwrap().is_empty());
    }

    #[test]
    fn mark_opened_unknown_target_rejected() {
        let conn = test_conn();
        assert!(db_mark_item_opened(&conn, "work", "nope").is_err());
        assert!(db_mark_item_opened(&conn, "user_doc", "nope").is_err());
        assert!(db_mark_item_opened(&conn, "whatever", "p1").is_err());
    }

    #[test]
    fn ensure_schema_adds_missing_last_opened_column() {
        // 模拟已在用的旧库：user_docs 无 last_opened_at
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE user_docs (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL,
                paragraphs_json TEXT NOT NULL, char_count INTEGER NOT NULL,
                layout_tier TEXT NOT NULL, target_width_px INTEGER NOT NULL,
                created_at TEXT NOT NULL
             );",
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO user_docs (id, title, author, paragraphs_json, char_count,
                 layout_tier, target_width_px, created_at, last_opened_at)
             VALUES ('ud_x', '题', '佚名', '[\"正文\"]', 2, 'S', 310, '2026-11-30 00:00:00', NULL)",
            [],
        )
        .unwrap();
        // 旧行 read_completed 回落默认 0（Tier S 由历史查询派生，不依赖列值）
        let rc: i64 = conn
            .query_row("SELECT read_completed FROM user_docs WHERE id = 'ud_x'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rc, 0);
        // 幂等：重复执行不报错也不重复加列
        ensure_schema(&conn).unwrap();
    }

    #[test]
    fn ensure_schema_adds_series_and_sort_key_columns() {
        // 模拟已在用的旧库：user_docs 无 series / sort_key
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE user_docs (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL,
                paragraphs_json TEXT NOT NULL, char_count INTEGER NOT NULL,
                layout_tier TEXT NOT NULL, target_width_px INTEGER NOT NULL,
                created_at TEXT NOT NULL
             );
             INSERT INTO user_docs (id, title, author, paragraphs_json, char_count,
                 layout_tier, target_width_px, created_at)
             VALUES ('ud_old', '题', '佚名', '[\"正文\"]', 2, 'S', 310, '2026-11-30 00:00:00');",
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        let (series, sort_key): (Option<String>, Option<i64>) = conn
            .query_row("SELECT series, sort_key FROM user_docs WHERE id = 'ud_old'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((series, sort_key), (None, None), "旧行两列为 NULL");
        // 幂等：重复执行不报错
        ensure_schema(&conn).unwrap();
    }

    #[test]
    fn ensure_schema_adds_headings_and_emphases_columns() {
        // 模拟已在用的旧库：user_docs 无 headings_json / emphases_json
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE user_docs (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL,
                paragraphs_json TEXT NOT NULL, char_count INTEGER NOT NULL,
                layout_tier TEXT NOT NULL, target_width_px INTEGER NOT NULL,
                created_at TEXT NOT NULL
             );
             INSERT INTO user_docs (id, title, author, paragraphs_json, char_count,
                 layout_tier, target_width_px, created_at)
             VALUES ('ud_old', '题', '佚名', '[\"正文\"]', 2, 'S', 310, '2026-11-30 00:00:00');",
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        let (headings, emphases): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT headings_json, emphases_json FROM user_docs WHERE id = 'ud_old'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((headings, emphases), (None, None), "旧行两列为 NULL");
        // 幂等：重复执行不报错
        ensure_schema(&conn).unwrap();
        // 新库建表即含两列（CREATE EXISTING 不补列，故 DDL 自带）
        let fresh = test_conn();
        let doc = db_get_user_doc(&fresh, &db_create_user_doc(&fresh, "题", "佚名", "正文").unwrap().id).unwrap();
        assert_eq!(doc.headings, None);
        assert!(doc.emphases.is_none());
    }

    /* ---------------- 导入（change add-user-doc-import） ---------------- */

    const IMPORT_JSON: &str = r#"{
        "title": "记承天寺夜游",
        "subtitle": "苏轼小品",
        "author": "苏轼",
        "era_or_period": "宋",
        "translator": null,
        "category": "prose",
        "preface": "元丰六年，谪居黄州。",
        "paragraphs": ["元丰六年十月十二日夜，解衣欲睡。", "庭下如积水空明，水中藻荇交横。"],
        "stanza_breaks": [0],
        "postscript": "记游之小品，最见襟怀。",
        "source": { "type": "url", "reference": "https://example.com/ji", "retrieved_at": "2026-12-01" },
        "annotations": [
            { "target": "body", "paragraph_index": 0, "term": "元丰六年", "occurrence": 1, "phonetic": null, "explanation": "宋神宗年号，公元一〇八三年" },
            { "target": "title", "term": "承天寺", "occurrence": 1, "phonetic": null, "explanation": "黄州城南古寺，苏轼谪居时常游" },
            { "target": "preface", "term": "黄州", "occurrence": 1, "phonetic": null, "explanation": "今湖北黄冈，苏轼贬谪之地" }
        ]
    }"#;

    #[test]
    fn import_persists_extended_fields() {
        let conn = test_conn();
        let doc = import_user_doc_json(&conn, IMPORT_JSON).unwrap();
        assert_eq!(doc.category.as_deref(), Some("prose"));
        assert_eq!(doc.source_type.as_deref(), Some("url"), "source.type → source_type");
        assert_eq!(doc.char_count, 31, "非空白字符数（含标点）");
        assert_eq!(doc.layout_tier, "S");
        assert_eq!(doc.target_width_px, 310);

        let loaded = db_get_user_doc(&conn, &doc.id).unwrap();
        assert_eq!(loaded.subtitle.as_deref(), Some("苏轼小品"));
        assert_eq!(loaded.era_or_period.as_deref(), Some("宋"));
        assert_eq!(loaded.translator, None);
        assert_eq!(loaded.preface.as_deref(), Some("元丰六年，谪居黄州。"));
        assert_eq!(loaded.postscript.as_deref(), Some("记游之小品，最见襟怀。"));
        assert_eq!(loaded.stanza_breaks.as_deref(), Some(&[0][..]));
        assert_eq!(loaded.source_reference.as_deref(), Some("https://example.com/ji"));
        assert_eq!(loaded.annotations.len(), 3, "注疏 JSON 透传");
        assert_eq!(loaded.annotations[1].target, "title");
        assert_eq!(loaded.annotations[1].paragraph_index, None);
        assert_eq!(loaded.paragraphs, doc.paragraphs);
    }

    #[test]
    fn import_persists_headings_and_emphases() {
        let conn = test_conn();
        let json = r#"{
            "title": "记承天寺夜游",
            "author": "苏轼",
            "paragraphs": ["月色入户", "庭下如积水空明，水中藻荇交横。"],
            "headings": [1],
            "emphases": [
                { "paragraph_index": 1, "term": "积水空明", "occurrence": 1 },
                { "paragraph_index": 1, "term": "藻荇", "occurrence": 1 }
            ]
        }"#;
        let doc = import_user_doc_json(&conn, json).unwrap();
        assert_eq!(doc.headings.as_deref(), Some(&[1][..]));
        assert_eq!(doc.emphases.as_ref().unwrap().len(), 2);

        let loaded = db_get_user_doc(&conn, &doc.id).unwrap();
        assert_eq!(loaded.headings.as_deref(), Some(&[1][..]));
        let emphases = loaded.emphases.unwrap();
        assert_eq!(emphases[0].paragraph_index, Some(1));
        assert_eq!(emphases[0].term, "积水空明");
        assert_eq!(emphases[0].occurrence, 1, "缺省 occurrence = 1");
    }

    #[test]
    fn import_accepts_null_text_marks() {
        // 回归：显式 "headings": null / "emphases": null 不得报解析失败
        // （serde 的 default 只处理缺省，不处理 null）
        let conn = test_conn();
        let json = r#"{"title":"题","author":"佚名","paragraphs":["正文"],"headings":null,"emphases":null}"#;
        let doc = import_user_doc_json(&conn, json).unwrap();
        assert_eq!(doc.headings, None);
        assert!(doc.emphases.is_none());
        let loaded = db_get_user_doc(&conn, &doc.id).unwrap();
        assert_eq!(loaded.headings, None);
        assert!(loaded.emphases.is_none());
    }

    #[test]
    fn import_rejects_broken_text_marks() {
        let conn = test_conn();
        let err = |v: serde_json::Value| import_user_doc_json(&conn, &v.to_string()).unwrap_err();
        let base = |extra: serde_json::Value| {
            let mut o = serde_json::json!({
                "title": "记承天寺夜游",
                "author": "苏轼",
                "paragraphs": ["月色入户", "庭下如积水空明"]
            });
            for (k, v) in extra.as_object().unwrap() {
                o[k] = v.clone();
            }
            o
        };

        // 小标题段索引越界
        let e = err(base(serde_json::json!({ "headings": [2] })));
        assert!(e.contains("小标题段索引 (2) 越界"), "{e}");
        let e = err(base(serde_json::json!({ "headings": [-1] })));
        assert!(e.contains("越界"), "{e}");
        // 强调锚定失败 / occurrence 非法 / term 为空 / 段索引越界或缺失
        let e = err(base(serde_json::json!({ "emphases": [{ "paragraph_index": 1, "term": "积水空明", "occurrence": 2 }] })));
        assert!(e.contains("仅出现 1 次"), "{e}");
        let e = err(base(serde_json::json!({ "emphases": [{ "paragraph_index": 1, "term": "积水空明", "occurrence": 0 }] })));
        assert!(e.contains("occurrence 需为正整数"), "{e}");
        let e = err(base(serde_json::json!({ "emphases": [{ "paragraph_index": 1, "term": "  " }] })));
        assert!(e.contains("term 为空"), "{e}");
        let e = err(base(serde_json::json!({ "emphases": [{ "paragraph_index": 2, "term": "积水空明" }] })));
        assert!(e.contains("paragraph_index (2) 越界"), "{e}");
        let e = err(base(serde_json::json!({ "emphases": [{ "term": "积水空明" }] })));
        assert!(e.contains("缺少 paragraph_index"), "{e}");
        // 整单拒绝：不产生半篇落库
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM user_docs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn imported_category_passes_through_and_old_rows_fall_back() {
        let conn = test_conn();
        let json = r#"{"title":"静夜思","author":"李白","category":"poem","paragraphs":["床前明月光","疑是地上霜"]}"#;
        let doc = import_user_doc_json(&conn, json).unwrap();
        let mine = db_list_collection_items(&conn, SYS_MINE).unwrap();
        assert_eq!(mine[0].item_id, doc.id);
        assert_eq!(mine[0].category, "poem", "「我的」透传导入 category");
        assert_eq!(db_list_user_docs(&conn).unwrap()[0].category, "poem");
        // 历史页同样透传导入 category（不再硬编码 prose）
        db_mark_item_opened(&conn, "user_doc", &doc.id).unwrap();
        let hist = db_list_history(&conn).unwrap();
        assert!(hist.iter().any(|h| h.item_id == doc.id && h.category == "poem"), "历史透传 category");

        // 粘贴路径不写 category：列表回落 prose，详情旧行为不变
        let pasted = db_create_user_doc(&conn, "题", "佚名", "正文").unwrap();
        assert_eq!(pasted.category, None);
        let mine = db_list_collection_items(&conn, SYS_MINE).unwrap();
        assert!(mine.iter().any(|i| i.item_id == pasted.id && i.category == "prose"));
        assert!(db_list_user_docs(&conn).unwrap().iter().any(|d| d.id == pasted.id && d.category == "prose"));
    }

    #[test]
    fn import_rejects_broken_annotations() {
        let conn = test_conn();
        let err = |ann: serde_json::Value| {
            import_user_doc_json(
                &conn,
                &serde_json::json!({
                    "title": "记承天寺夜游",
                    "author": "苏轼",
                    "paragraphs": ["元丰六年十月十二日夜，解衣欲睡。"],
                    "annotations": [ann],
                })
                .to_string(),
            )
            .unwrap_err()
        };

        // 锚定失败：term 实际只出现 1 次
        let e = err(serde_json::json!({"target":"body","paragraph_index":0,"term":"元丰六年","occurrence":2,"explanation":"宋神宗年号"}));
        assert!(e.contains("仅出现 1 次"), "{e}");
        // 释义越界（下限 2 / 上限 48）
        let e = err(serde_json::json!({"target":"body","paragraph_index":0,"term":"元丰六年","occurrence":1,"explanation":"年"}));
        assert!(e.contains("释义 1 字"), "{e}");
        let e = err(serde_json::json!({"target":"body","paragraph_index":0,"term":"元丰六年","occurrence":1,"explanation":"注".repeat(49)}));
        assert!(e.contains("释义 49 字"), "{e}");
        // 段索引越界 / 缺失 / term 为空 / target 非法
        let e = err(serde_json::json!({"target":"body","paragraph_index":3,"term":"元丰六年","explanation":"宋神宗年号"}));
        assert!(e.contains("越界"), "{e}");
        let e = err(serde_json::json!({"target":"body","term":"元丰六年","explanation":"宋神宗年号"}));
        assert!(e.contains("缺少 paragraph_index"), "{e}");
        let e = err(serde_json::json!({"target":"body","paragraph_index":0,"term":"  ","explanation":"宋神宗年号"}));
        assert!(e.contains("term 为空"), "{e}");
        let e = err(serde_json::json!({"target":"postscript","term":"元丰六年","explanation":"宋神宗年号"}));
        assert!(e.contains("target 非法"), "{e}");
        // 整单拒绝：不产生半篇落库
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM user_docs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn import_rejects_missing_required_and_bounds() {
        let conn = test_conn();
        let err = |v: serde_json::Value| import_user_doc_json(&conn, &v.to_string()).unwrap_err();

        assert_eq!(
            err(serde_json::json!({"title":"  ","author":"佚名","paragraphs":["正文"]})),
            "缺少必填项：title"
        );
        assert_eq!(
            err(serde_json::json!({"title":"题","author":"","paragraphs":["正文"]})),
            "缺少必填项：author"
        );
        assert_eq!(
            err(serde_json::json!({"title":"题","author":"佚名","paragraphs":[]})),
            "缺少必填项：paragraphs"
        );
        assert_eq!(
            err(serde_json::json!({"title":"题","author":"佚名","paragraphs":["  "]})),
            "正文存在空段落"
        );
        // 缺 title 字段整体解析失败
        assert!(err(serde_json::json!({"author":"佚名","paragraphs":["正文"]})).contains("JSON 解析失败"));
        // 标题 / 作者超长、category 枚举、分阕越界、内容超上限
        assert!(err(serde_json::json!({"title":"题".repeat(201),"author":"佚名","paragraphs":["正文"]})).contains("标题过长"));
        assert!(err(serde_json::json!({"title":"题","author":"人".repeat(101),"paragraphs":["正文"]})).contains("作者过长"));
        assert!(err(serde_json::json!({"title":"题","author":"佚名","paragraphs":["正文"],"category":"essay"})).contains("category 非法"));
        assert!(err(serde_json::json!({"title":"题","author":"佚名","paragraphs":["甲","乙"],"stanza_breaks":[1]})).contains("stanza_breaks"));
        assert_eq!(
            err(serde_json::json!({"title":"题","author":"佚名","paragraphs":["字".repeat(MAX_DOC_CHARS + 1)]})),
            "内容过长"
        );
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM user_docs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn import_only_required_fields_uses_defaults() {
        let conn = test_conn();
        let json = r#"{"title":"无题","author":"佚名","paragraphs":["正文"]}"#;
        let doc = import_user_doc_json(&conn, json).unwrap();
        assert_eq!(doc.category.as_deref(), Some("prose"), "缺省 category = prose");
        assert!(doc.annotations.is_empty());
        assert_eq!(doc.subtitle, None);
        assert_eq!(doc.source_reference, None);
    }

    #[test]
    fn import_reads_file_and_reports_read_failure() {
        let conn = test_conn();
        let path = std::env::temp_dir().join(format!("{}.json", gen_id("import_test")));
        std::fs::write(&path, IMPORT_JSON).unwrap();
        let doc = import_user_doc_from_path(&conn, path.to_str().unwrap()).unwrap();
        assert_eq!(doc.title, "记承天寺夜游");
        assert!(!path.exists(), "导入成功后删除源文件");

        // 校验失败：不删源文件（用户修好可重导）
        let bad_path = std::env::temp_dir().join(format!("{}.json", gen_id("import_bad")));
        std::fs::write(&bad_path, r#"{"title":"","author":"佚名","paragraphs":["正文"]}"#).unwrap();
        assert!(import_user_doc_from_path(&conn, bad_path.to_str().unwrap()).is_err());
        assert!(bad_path.exists(), "导入被拒时保留源文件");
        std::fs::remove_file(&bad_path).unwrap();

        let e = import_user_doc_from_path(&conn, "/nonexistent/cundu.json").unwrap_err();
        assert!(e.starts_with("读取文件失败"), "{e}");
    }

    /* ---------------- 系列与序号（change add-user-doc-ordering） ---------------- */

    /// 按系列/序号导入一篇自存文字（正文 2 字 → Tier S），返回 id
    fn import_ordered_doc(
        conn: &Connection,
        title: &str,
        series: Option<&str>,
        sort_key: Option<i64>,
    ) -> String {
        let json = serde_json::json!({
            "title": title,
            "author": "佚名",
            "paragraphs": ["正文"],
            "series": series,
            "sort_key": sort_key,
        });
        import_user_doc_json(conn, &json.to_string()).unwrap().id
    }

    fn ordered_columns(conn: &Connection, id: &str) -> (Option<String>, Option<i64>) {
        conn.query_row("SELECT series, sort_key FROM user_docs WHERE id = ?1", params![id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap()
    }

    #[test]
    fn import_persists_series_and_sort_key() {
        let conn = test_conn();
        let id = import_ordered_doc(&conn, "第一章", Some("  俞军产品方法论  "), Some(1));
        assert_eq!(
            ordered_columns(&conn, &id),
            (Some("俞军产品方法论".to_string()), Some(1)),
            "series 去除首尾空白后落库"
        );
        // 空白 series 归一为 NULL；缺省 sort_key 为 NULL
        let blank = import_ordered_doc(&conn, "单篇", Some("   "), None);
        assert_eq!(ordered_columns(&conn, &blank), (None, None));
    }

    #[test]
    fn import_rejects_invalid_series_and_sort_key() {
        let conn = test_conn();
        let err = |v: serde_json::Value| import_user_doc_json(&conn, &v.to_string()).unwrap_err();

        let e = err(serde_json::json!({
            "title": "题", "author": "佚名", "paragraphs": ["正文"],
            "series": "书".repeat(MAX_TITLE_CHARS + 1),
        }));
        assert!(e.contains("系列名过长"), "{e}");
        let e = err(serde_json::json!({
            "title": "题", "author": "佚名", "paragraphs": ["正文"],
            "sort_key": "一",
        }));
        assert!(e.contains("JSON 解析失败"), "{e}");
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM user_docs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "两类非法输入都不落库");
    }

    #[test]
    fn mine_orders_series_before_created_at() {
        let conn = test_conn();
        // 无系列两篇：显式拉开导入时间，验证时间倒序
        let older = db_create_user_doc(&conn, "旧文", "佚名", "正文").unwrap();
        let newer = db_create_user_doc(&conn, "新文", "佚名", "正文").unwrap();
        conn.execute(
            "UPDATE user_docs SET created_at = '2026-11-01 00:00:00' WHERE id = ?1",
            params![older.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE user_docs SET created_at = '2026-11-02 00:00:00' WHERE id = ?1",
            params![newer.id],
        )
        .unwrap();

        // 两个系列：B 内有 sort_key 1/2 与一个缺序号；A 只一篇
        let b2 = import_ordered_doc(&conn, "B二", Some("B书"), Some(2));
        let b_null = import_ordered_doc(&conn, "B无序号", Some("B书"), None);
        let b1 = import_ordered_doc(&conn, "B一", Some("B书"), Some(1));
        let a1 = import_ordered_doc(&conn, "A一", Some("A书"), Some(1));

        let expected = vec![a1, b1, b2, b_null, newer.id, older.id];
        let mine: Vec<String> = db_list_collection_items(&conn, SYS_MINE)
            .unwrap()
            .into_iter()
            .map(|i| i.item_id)
            .collect();
        assert_eq!(
            mine, expected,
            "系列成组在前（组内按 sort_key 升序、空序号垫底），无系列按时间倒序"
        );
        let list: Vec<String> = db_list_user_docs(&conn)
            .unwrap()
            .into_iter()
            .map(|d| d.id)
            .collect();
        assert_eq!(list, expected, "db_list_user_docs 与「我的」同序");
    }

    #[test]
    fn user_collection_orders_series_before_position() {
        let conn = test_conn();
        let c = db_create_collection(&conn, "合").unwrap();
        let ch2 = import_ordered_doc(&conn, "第二章", Some("书"), Some(2));
        let ch1 = import_ordered_doc(&conn, "第一章", Some("书"), Some(1));
        // 加入顺序：第二章 → 策展作品 → 第一章 → 无系列自存
        db_add_to_collection(&conn, &c.id, "user_doc", &ch2).unwrap();
        db_add_to_collection(&conn, &c.id, "work", "s1").unwrap();
        db_add_to_collection(&conn, &c.id, "user_doc", &ch1).unwrap();
        let plain = db_create_user_doc(&conn, "无系列", "佚名", "正文").unwrap();
        db_add_to_collection(&conn, &c.id, "user_doc", &plain.id).unwrap();

        let got: Vec<(String, String)> = db_list_collection_items(&conn, &c.id)
            .unwrap()
            .into_iter()
            .map(|i| (i.item_kind, i.item_id))
            .collect();
        assert_eq!(
            got,
            vec![
                ("user_doc".to_string(), ch1),
                ("user_doc".to_string(), ch2),
                ("work".to_string(), "s1".to_string()),
                ("user_doc".to_string(), plain.id),
            ],
            "书章节按书序在前，其余条目保持加入顺序"
        );
    }
}
