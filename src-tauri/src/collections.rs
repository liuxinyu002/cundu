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
use serde::Serialize;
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
    /// work 取 works.category；user_doc 恒 "prose"
    pub category: String,
    pub char_count: i64,
    pub layout_tier: String,
}

#[derive(Debug, Serialize)]
pub struct UserDocDto {
    pub id: String,
    pub title: String,
    pub author: String,
    pub paragraphs: Vec<String>,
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
                    "SELECT 'user_doc', id, title, NULL, author, 'prose', char_count, layout_tier
                     FROM user_docs ORDER BY created_at DESC, rowid DESC",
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
                    CASE ci.item_kind WHEN 'work' THEN w.category ELSE 'prose' END,
                    COALESCE(w.char_count, d.char_count, 0),
                    COALESCE(w.layout_tier, d.layout_tier, 'S')
             FROM collection_items ci
             LEFT JOIN works w ON ci.item_kind = 'work' AND w.id = ci.item_id
             LEFT JOIN user_docs d ON ci.item_kind = 'user_doc' AND d.id = ci.item_id
             WHERE ci.collection_id = ?1 AND (w.id IS NOT NULL OR d.id IS NOT NULL)
             ORDER BY ci.position ASC"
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
                    "UPDATE user_docs SET last_opened_at = datetime('now','localtime')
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

/// 历史 = 有 last_opened_at 的策展作品 ∪ 自存文字，按打开时间倒序
pub(crate) fn db_list_history(conn: &Connection) -> Result<Vec<HistoryItemDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT 'work', w.id, w.title, w.subtitle, w.author, w.era_or_period, w.category,
                    w.char_count, w.layout_tier, COALESCE(s.read_completed, 0), s.last_opened_at
             FROM works w JOIN user_work_state s ON s.work_id = w.id
             WHERE s.last_opened_at IS NOT NULL
             UNION ALL
             SELECT 'user_doc', d.id, d.title, NULL, d.author, NULL, 'prose',
                    d.char_count, d.layout_tier, 0, d.last_opened_at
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
        author: author.to_string(),
        paragraphs,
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
            "SELECT id, title, author, char_count, layout_tier, created_at
             FROM user_docs ORDER BY created_at DESC, rowid DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(UserDocSummaryDto {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                char_count: r.get(3)?,
                layout_tier: r.get(4)?,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub(crate) fn db_get_user_doc(conn: &Connection, id: &str) -> Result<UserDocDto, String> {
    conn.query_row(
        "SELECT id, title, author, paragraphs_json, char_count, layout_tier, target_width_px, created_at
         FROM user_docs WHERE id = ?1",
        params![id],
        |r| {
            let paragraphs_json: String = r.get(3)?;
            Ok(UserDocDto {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                paragraphs: serde_json::from_str(&paragraphs_json).unwrap_or_default(),
                char_count: r.get(4)?,
                layout_tier: r.get(5)?,
                target_width_px: r.get(6)?,
                created_at: r.get(7)?,
            })
        },
    )
    .map_err(|_| "文字不存在或已删除".to_string())
}

/* ---------------- IPC ---------------- */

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
                    "UPDATE user_docs SET last_opened_at = datetime('now','localtime')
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

/// 历史 = 有 last_opened_at 的策展作品 ∪ 自存文字，按打开时间倒序
pub(crate) fn db_list_history(conn: &Connection) -> Result<Vec<HistoryItemDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT 'work', w.id, w.title, w.subtitle, w.author, w.era_or_period, w.category,
                    w.char_count, w.layout_tier, COALESCE(s.read_completed, 0), s.last_opened_at
             FROM works w JOIN user_work_state s ON s.work_id = w.id
             WHERE s.last_opened_at IS NOT NULL
             UNION ALL
             SELECT 'user_doc', d.id, d.title, NULL, d.author, NULL, 'prose',
                    d.char_count, d.layout_tier, 0, d.last_opened_at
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

    /// 断言的「其它列」：收藏/完成态/滚动位置/底本哈希不被 mark_opened 触碰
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

        conn.execute(
            "UPDATE user_work_state SET scroll_top_px = 42.0, read_completed = 1,
                    saved_content_hash = 'h1' WHERE work_id = 'p1'",
            [],
        )
        .unwrap();
        let before = state_snapshot(&conn, "p1");

        db_mark_item_opened(&conn, "work", "p1").unwrap();
        let hist = db_list_history(&conn).unwrap();
        assert_eq!(hist.len(), 1, "Tier S 短诗也要进历史");
        assert_eq!(hist[0].item_kind, "work");
        assert_eq!(hist[0].item_id, "p1");
        assert!(hist[0].read_completed);

        // 重复打开 → 刷新时间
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
        // 只动时间，不碰滚动/完成态/收藏/底本哈希
        assert_eq!(state_snapshot(&conn, "p1"), before);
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
        assert!(!hist[0].read_completed);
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
        // 幂等：重复执行不报错也不重复加列
        ensure_schema(&conn).unwrap();
    }
}
