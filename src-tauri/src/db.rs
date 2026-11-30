/*
 * db.rs — 本地数据层（Phase 2）
 *
 * - corner_read.db：静态作品库随包分发（src-tauri/resources/），首次启动搬运至
 *   app_data_dir；升级时检测 works 内容变化 → 重建静态表并保留 user_work_state，
 *   saved_content_hash 不匹配的行安全重置滚动偏移（DATA.md §3 迁移策略）
 * - 每日队列：date_key 确定性种子抽样，主推荐 poem→prose→story 自然日循环，
 *   近 14 日不重复（池不足时放宽，见 build_queue）
 * - IPC 4 命令：get_today_queue / get_work / get_work_state / mark_main_pick_viewed
 * - IPC +2 命令（Phase 4）：set_favorite / save_scroll_progress（user_work_state 启用写入）
 */
use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Manager, State, Wry};

/// works 建表 DDL（迁移重建用，与 DATA.md §5 一致）
const WORKS_DDL: &str = r#"
CREATE TABLE works (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT,
    author TEXT NOT NULL,
    era_or_period TEXT,
    translator TEXT,
    category TEXT NOT NULL CHECK(category IN ('poem', 'prose', 'story')),
    preface TEXT,
    paragraphs_json TEXT NOT NULL,
    stanza_breaks_json TEXT,
    postscript TEXT,
    annotations_json TEXT NOT NULL,
    estimated_read_minutes INTEGER NOT NULL,
    source_reference TEXT NOT NULL,
    rights_status TEXT NOT NULL CHECK(rights_status IN ('public_domain', 'licensed', 'original')),
    char_count INTEGER NOT NULL,
    layout_tier TEXT NOT NULL CHECK(layout_tier IN ('S', 'M', 'L')),
    target_width_px INTEGER NOT NULL,
    content_hash TEXT NOT NULL
)
"#;

pub struct Library {
    pub(crate) conn: Mutex<Connection>,
}

/* ---------------- 序列化 DTO（与前端 Work/WorkState 接口逐字段对齐） ---------------- */

#[derive(Serialize)]
pub struct WorkComputed {
    pub char_count: i64,
    pub layout_tier: String,
    pub target_width_px: i64,
    pub content_hash: String,
}

#[derive(Serialize)]
pub struct WorkDto {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub author: String,
    pub era_or_period: Option<String>,
    pub translator: Option<String>,
    pub category: String,
    pub preface: Option<String>,
    pub paragraphs: Vec<String>,
    pub stanza_breaks: Option<Vec<i64>>,
    pub postscript: Option<String>,
    pub estimated_read_minutes: i64,
    pub annotations: serde_json::Value,
    pub source_reference: String,
    pub rights_status: String,
    #[serde(rename = "_computed")]
    pub computed: WorkComputed,
}

#[derive(Serialize)]
pub struct WorkStateDto {
    pub work_id: String,
    pub is_favorite: bool,
    pub scroll_top_px: f64,
    pub read_completed: bool,
    pub last_opened_at: Option<String>,
    pub saved_content_hash: Option<String>,
}

#[derive(Serialize)]
pub struct TodayQueueDto {
    /// queue_order 0..4 对应的作品
    pub works: Vec<WorkDto>,
    /// 主推荐固定在 queue_order 0
    pub main_index: usize,
    pub main_viewed: bool,
    /// 本次队列的自然日（mark_main_pick_viewed 回传用）
    pub date_key: String,
}

fn row_to_work(row: &rusqlite::Row) -> rusqlite::Result<WorkDto> {
    let paragraphs_json: String = row.get("paragraphs_json")?;
    let stanza_json: Option<String> = row.get("stanza_breaks_json")?;
    let annotations_json: String = row.get("annotations_json")?;
    Ok(WorkDto {
        id: row.get("id")?,
        title: row.get("title")?,
        subtitle: row.get("subtitle")?,
        author: row.get("author")?,
        era_or_period: row.get("era_or_period")?,
        translator: row.get("translator")?,
        category: row.get("category")?,
        preface: row.get("preface")?,
        paragraphs: serde_json::from_str(&paragraphs_json).unwrap_or_default(),
        stanza_breaks: stanza_json.and_then(|s| serde_json::from_str(&s).ok()),
        postscript: row.get("postscript")?,
        estimated_read_minutes: row.get("estimated_read_minutes")?,
        annotations: serde_json::from_str(&annotations_json)
            .unwrap_or(serde_json::Value::Array(vec![])),
        source_reference: row.get("source_reference")?,
        rights_status: row.get("rights_status")?,
        computed: WorkComputed {
            char_count: row.get("char_count")?,
            layout_tier: row.get("layout_tier")?,
            target_width_px: row.get("target_width_px")?,
            content_hash: row.get("content_hash")?,
        },
    })
}

/* ---------------- 路径解析与搬运/迁移 ---------------- */

fn bundled_db_path(app: &AppHandle<Wry>) -> Result<std::path::PathBuf, String> {
    // dev：编译期 Cargo 工程目录；release：打包资源（tauri.conf.json bundle.resources）
    if cfg!(debug_assertions) {
        Ok(std::path::PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/resources/corner_read.db"
        )))
    } else {
        app.path()
            .resolve(
                "resources/corner_read.db",
                tauri::path::BaseDirectory::Resource,
            )
            .map_err(|e| format!("resolve resource db: {e}"))
    }
}

fn user_db_path(app: &AppHandle<Wry>) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create data dir: {e}"))?;
    Ok(dir.join("corner_read.db"))
}

/// works 内容是否变化（双向 EXCEPT，无需复刻哈希算法）
fn works_changed(user: &Connection) -> Result<bool, String> {
    let diff = |q: &str| -> Result<i64, String> {
        user.query_row(q, [], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())
    };
    let a = diff(
        "SELECT COUNT(*) FROM (SELECT id, content_hash FROM works EXCEPT SELECT id, content_hash FROM bundled_src.works)",
    )?;
    let b = diff(
        "SELECT COUNT(*) FROM (SELECT id, content_hash FROM bundled_src.works EXCEPT SELECT id, content_hash FROM works)",
    )?;
    Ok(a + b > 0)
}

/// 升级迁移：重建静态表、清空队列快照、保留 user_work_state，
/// saved_content_hash 不匹配（或作品已移除）的行安全重置滚动偏移
fn migrate(user: &Connection) -> Result<(), String> {
    // bundled SQLite 默认 foreign_keys=ON：RENAME 会把子表外键引用改写到 works_old，
    // 随后 DROP works_old 触发子表外键检查而失败。按官方 ALTER TABLE 12 步法：
    // 重建期间关闭外键、用 legacy_alter_table 阻止 RENAME 改写子表引用
    // （两 pragma 在事务内是 no-op，须置于 BEGIN 之前）。
    user.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;")
        .map_err(|e| e.to_string())?;
    user.execute_batch("BEGIN;").map_err(|e| e.to_string())?;
    let r = (|| -> Result<(), String> {
        user.execute_batch("ALTER TABLE works RENAME TO works_old;")
            .map_err(|e| e.to_string())?;
        user.execute_batch(WORKS_DDL).map_err(|e| e.to_string())?;
        user.execute(
            "INSERT INTO works SELECT * FROM bundled_src.works",
            [],
        )
        .map_err(|e| e.to_string())?;
        user.execute_batch("DROP TABLE works_old;")
            .map_err(|e| e.to_string())?;
        user.execute("DELETE FROM daily_queue", [])
            .map_err(|e| e.to_string())?;
        user.execute(
            "DELETE FROM user_work_state WHERE work_id NOT IN (SELECT id FROM works)",
            [],
        )
        .map_err(|e| e.to_string())?;
        user.execute(
            "UPDATE user_work_state SET scroll_top_px = 0
             WHERE saved_content_hash IS NULL
                OR saved_content_hash != (SELECT content_hash FROM works WHERE id = user_work_state.work_id)",
            [],
        )
        .map_err(|e| e.to_string())?;
        // 重建后外键完整性自检（FK 已关，检查不受影响；有孤儿引用则回滚整个迁移）
        let bad: i64 = user
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if bad > 0 {
            return Err(format!("迁移后外键完整性校验失败（{bad} 处孤儿引用）"));
        }
        Ok(())
    })();
    let result = match r {
        Ok(()) => user.execute_batch("COMMIT;").map_err(|e| e.to_string()),
        Err(e) => {
            let _ = user.execute_batch("ROLLBACK;");
            Err(e)
        }
    };
    // 无论成败恢复编译期默认（bundled：foreign_keys=ON）
    let _ = user.execute_batch("PRAGMA foreign_keys=ON; PRAGMA legacy_alter_table=OFF;");
    result
}

pub fn init(app: &AppHandle<Wry>) -> Result<(), String> {
    let bundled = bundled_db_path(app)?;
    let user_path = user_db_path(app)?;
    if !bundled.exists() {
        return Err(format!("bundled db missing: {}", bundled.display()));
    }

    let conn = if !user_path.exists() {
        // 首次启动：整体搬运（bundled 已含全部三表）
        std::fs::copy(&bundled, &user_path).map_err(|e| format!("copy db: {e}"))?;
        log::info!("数据库已搬运至 {}", user_path.display());
        Connection::open(&user_path).map_err(|e| e.to_string())?
    } else {
        let conn = Connection::open(&user_path).map_err(|e| e.to_string())?;
        let attach_sql = format!(
            "ATTACH DATABASE '{}' AS bundled_src;",
            bundled.to_string_lossy().replace('\'', "''")
        );
        conn.execute_batch(&attach_sql)
            .map_err(|e| format!("attach bundled db: {e}"))?;
        if works_changed(&conn)? {
            log::info!("works 底本变更，重建静态表并保留用户状态");
            migrate(&conn)?;
        }
        conn.execute_batch("DETACH DATABASE bundled_src;")
            .map_err(|e| e.to_string())?;
        conn
    };
    // 用户侧三表（合集/自存文字）幂等补建：首启搬运的 bundled db 与其后升级
    // 都不含用户表，统一在 copy/attach + migrate 之后补建（change add-collections D7）
    crate::collections::ensure_schema(&conn)?;

    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;

    app.manage(Library { conn: Mutex::new(conn) });
    Ok(())
}

/* ---------------- 每日队列 ---------------- */

/// FNV-1a 64：date_key → 确定性种子
fn fnv1a64(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// 线性同余伪随机（确定性抽样）
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn pick<'a, T>(&mut self, pool: &'a [T]) -> Option<&'a T> {
        if pool.is_empty() {
            return None;
        }
        Some(&pool[(self.next() as usize) % pool.len()])
    }
}

/// days_from_civil（Howard Hinnant 算法）：公历日期 → 距 1970-01-01 天数
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_date_key(s: &str) -> Option<i64> {
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    Some(days_from_civil(
        parts[0].parse().ok()?,
        parts[1].parse().ok()?,
        parts[2].parse().ok()?,
    ))
}

#[allow(dead_code)]
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = (if z >= 0 { z } else { z - 146096 }) / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 近 14 日 date_key 列表（含 today）
fn recent_date_keys(today: &str) -> Vec<String> {
    let Some(days) = parse_date_key(today) else {
        return vec![];
    };
    (0..=14)
        .filter_map(|i| {
            let (y, m, d) = civil_from_days(days - i);
            Some(format!("{y:04}-{m:02}-{d:02}"))
        })
        .collect()
}

fn today_key(conn: &Connection) -> Result<String, String> {
    conn.query_row("SELECT date('now','localtime')", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// 按体裁取候选池：排除近 14 日已用与今日已选，返回按 id 排序的池
fn select_pool(
    conn: &Connection,
    cat: &str,
    excluded: &[String],
    picked_today: &[String],
) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM works WHERE category = ?1 ORDER BY id")
        .map_err(|e| e.to_string())?;
    let ids: Vec<String> = stmt
        .query_map(params![cat], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    Ok(ids
        .into_iter()
        .filter(|id| !excluded.contains(id) && !picked_today.contains(id))
        .collect())
}

/// 队列未生成时按 date_key 生成：
/// 确定性种子（FNV+LCG）抽样；主推荐体裁按自然日 poem→prose→story 循环；
/// 近 14 日不重复，某体裁候选被 14 日窗口排空时放宽该约束（仍避开今日已选）。
fn build_queue(conn: &Connection, date_key: &str) -> Result<(), String> {
    let day_index = parse_date_key(date_key).ok_or("bad date_key")?;
    let cats = ["poem", "prose", "story"];

    // 排除窗口锚定在 date_key（避免 D-1..D-14 已用作品），而非实时时钟
    let mut excluded: Vec<String> = Vec::new();
    for key in recent_date_keys(date_key) {
        let mut stmt = conn
            .prepare("SELECT work_id FROM daily_queue WHERE date_key = ?1")
            .map_err(|e| e.to_string())?;
        let rows: Vec<String> = stmt
            .query_map(params![key], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        excluded.extend(rows);
    }

    // 放宽档一：近 2 日已用（14 日窗口排空时优先避开近两日，而非纯随机）
    let mut recent2: Vec<String> = Vec::new();
    for back in [1i64, 2] {
        if let Some(days) = parse_date_key(date_key) {
            let (y, m, d) = civil_from_days(days - back);
            let key = format!("{y:04}-{m:02}-{d:02}");
            let mut stmt = conn
                .prepare("SELECT work_id FROM daily_queue WHERE date_key = ?1")
                .map_err(|e| e.to_string())?;
            let rows: Vec<String> = stmt
                .query_map(params![key], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            recent2.extend(rows);
        }
    }

    let mut lcg = Lcg(fnv1a64(date_key));
    let mut picked_today: Vec<String> = Vec::new();

    for i in 0..5usize {
        // 主推荐（i=0）体裁按自然日循环
        let cat = cats[(day_index + i as i64).rem_euclid(3) as usize];
        let pool14 = select_pool(conn, cat, &excluded, &picked_today)?;
        let relaxed = if pool14.is_empty() {
            // 14 日窗口排空（小体裁池不可避免）：先避开近 2 日，再退到仅避开今日
            let p2 = select_pool(conn, cat, &recent2, &picked_today)?;
            if p2.is_empty() {
                select_pool(conn, cat, &[], &picked_today)?
            } else {
                p2
            }
        } else {
            pool14
        };
        let pick = lcg
            .pick(&relaxed)
            .cloned()
            .ok_or_else(|| format!("no work available for category {cat}"))?;

        conn.execute(
            "INSERT INTO daily_queue (date_key, queue_order, work_id, is_main_pick_viewed)
             VALUES (?1, ?2, ?3, 0)",
            params![date_key, i as i64, pick],
        )
        .map_err(|e| e.to_string())?;
        picked_today.push(pick.clone());
        lcg.next();
    }
    Ok(())
}

/* ---------------- IPC ---------------- */

#[tauri::command]
pub fn get_today_queue(lib: State<Library>) -> Result<TodayQueueDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    let date_key = today_key(&conn)?;

    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM daily_queue WHERE date_key = ?1",
            params![date_key],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if count < 5 {
        build_queue(&conn, &date_key)?;
    }

    let works: Vec<WorkDto> = conn
        .prepare(
            "SELECT w.* FROM daily_queue q JOIN works w ON w.id = q.work_id
             WHERE q.date_key = ?1 ORDER BY q.queue_order",
        )
        .map_err(|e| e.to_string())?
        .query_map(params![date_key], row_to_work)
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    if works.len() < 5 {
        return Err("queue incomplete".into());
    }

    let main_viewed: bool = conn
        .query_row(
            "SELECT is_main_pick_viewed FROM daily_queue WHERE date_key = ?1 AND queue_order = 0",
            params![date_key],
            |r| Ok(r.get::<_, i64>(0)? != 0),
        )
        .map_err(|e| e.to_string())?;

    Ok(TodayQueueDto { works, main_index: 0, main_viewed, date_key })
}

#[tauri::command]
pub fn get_work(lib: State<Library>, id: String) -> Result<WorkDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    conn.query_row("SELECT * FROM works WHERE id = ?1", params![id], row_to_work)
        .map_err(|e| format!("work {id}: {e}"))
}

#[tauri::command]
pub fn get_work_state(lib: State<Library>, id: String) -> Result<WorkStateDto, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    match conn.query_row(
        "SELECT work_id, is_favorite, scroll_top_px, read_completed, last_opened_at, saved_content_hash
         FROM user_work_state WHERE work_id = ?1",
        params![id],
        |r| {
            Ok(WorkStateDto {
                work_id: r.get(0)?,
                is_favorite: r.get::<_, i64>(1)? != 0,
                scroll_top_px: r.get(2)?,
                read_completed: r.get::<_, i64>(3)? != 0,
                last_opened_at: r.get(4)?,
                saved_content_hash: r.get(5)?,
            })
        },
    ) {
        Ok(dto) => Ok(dto),
        // 无状态行 = 从未读过（user_work_state 本阶段只读接入，读不建行）
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(WorkStateDto {
            work_id: id,
            is_favorite: false,
            scroll_top_px: 0.0,
            read_completed: false,
            last_opened_at: None,
            saved_content_hash: None,
        }),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn mark_main_pick_viewed(lib: State<Library>, date_key: String) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    conn.execute(
        "UPDATE daily_queue SET is_main_pick_viewed = 1 WHERE date_key = ?1 AND queue_order = 0",
        params![date_key],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/* ---------------- Phase 4：收藏与进度持久化 ---------------- */

fn require_work(conn: &Connection, work_id: &str) -> Result<(), String> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM works WHERE id = ?1",
            params![work_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists == 0 {
        return Err(format!("unknown work {work_id}"));
    }
    Ok(())
}

/// 收藏切换（FR-06）：upsert is_favorite；favorited_at 仅在收藏态写入
pub(crate) fn db_set_favorite(
    conn: &Connection,
    work_id: &str,
    favorite: bool,
) -> Result<bool, String> {
    require_work(conn, work_id)?;
    conn.execute(
        "INSERT INTO user_work_state (work_id, is_favorite, favorited_at)
         VALUES (?1, ?2, CASE WHEN ?2 != 0 THEN datetime('now','localtime') ELSE NULL END)
         ON CONFLICT(work_id) DO UPDATE SET
            is_favorite = excluded.is_favorite,
            favorited_at = excluded.favorited_at",
        params![work_id, favorite as i64],
    )
    .map_err(|e| e.to_string())?;
    Ok(favorite)
}

#[tauri::command]
pub fn set_favorite(
    lib: State<Library>,
    work_id: String,
    favorite: bool,
) -> Result<bool, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_set_favorite(&conn, &work_id, favorite)
}

/// 滚动进度保存（FR-06）：前端 debounce ~150ms 调用。read_completed 触底时传
/// Some(true)，SQL 取 MAX 保证粘滞（回滚重读不撤销完成态）；saved_content_hash
/// 同步写入当前 works.content_hash，版本升级不匹配时由迁移安全重置滚动偏移。
pub(crate) fn db_save_scroll_progress(
    conn: &Connection,
    work_id: &str,
    scroll_top_px: f64,
    read_completed: Option<bool>,
) -> Result<(), String> {
    require_work(conn, work_id)?;
    conn.execute(
        "INSERT INTO user_work_state (work_id, scroll_top_px, read_completed, last_opened_at, saved_content_hash)
         VALUES (?1, ?2, ?3, datetime('now','localtime'), (SELECT content_hash FROM works WHERE id = ?1))
         ON CONFLICT(work_id) DO UPDATE SET
            scroll_top_px = excluded.scroll_top_px,
            read_completed = MAX(user_work_state.read_completed, excluded.read_completed),
            last_opened_at = excluded.last_opened_at,
            saved_content_hash = excluded.saved_content_hash",
        params![work_id, scroll_top_px.max(0.0), read_completed.unwrap_or(false) as i64],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn save_scroll_progress(
    lib: State<Library>,
    work_id: String,
    scroll_top_px: f64,
    read_completed: Option<bool>,
) -> Result<(), String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_save_scroll_progress(&conn, &work_id, scroll_top_px, read_completed)
}

/* ---------------- Phase 6：藏书册列表与本地检索 ----------------
 *
 * list_favorites / list_history / search_works 共用 LibraryItemDto：
 * 作品摘要 + user_work_state 左联（无状态行 = 从未读过，字段归零）。
 * 检索为 120 行级 LIKE（标题/词题/作者/朝代），毫秒响应不引入 FTS。
 */

#[derive(Serialize)]
pub struct LibraryItemDto {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub author: String,
    pub era_or_period: Option<String>,
    pub category: String,
    pub layout_tier: String,
    pub char_count: i64,
    pub is_favorite: bool,
    pub favorited_at: Option<String>,
    pub scroll_top_px: f64,
    pub read_completed: bool,
    pub last_opened_at: Option<String>,
}

const LIBRARY_ITEM_SELECT: &str = "SELECT w.id, w.title, w.subtitle, w.author, w.era_or_period,
    w.category, w.layout_tier, w.char_count,
    COALESCE(s.is_favorite, 0), s.favorited_at,
    COALESCE(s.scroll_top_px, 0), COALESCE(s.read_completed, 0), s.last_opened_at
    FROM works w LEFT JOIN user_work_state s ON s.work_id = w.id";

fn row_to_library_item(r: &rusqlite::Row) -> rusqlite::Result<LibraryItemDto> {
    Ok(LibraryItemDto {
        id: r.get(0)?,
        title: r.get(1)?,
        subtitle: r.get(2)?,
        author: r.get(3)?,
        era_or_period: r.get(4)?,
        category: r.get(5)?,
        layout_tier: r.get(6)?,
        char_count: r.get(7)?,
        is_favorite: r.get::<_, i64>(8)? != 0,
        favorited_at: r.get(9)?,
        scroll_top_px: r.get(10)?,
        read_completed: r.get::<_, i64>(11)? != 0,
        last_opened_at: r.get(12)?,
    })
}

pub(crate) fn db_list_favorites(conn: &Connection) -> Result<Vec<LibraryItemDto>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "{LIBRARY_ITEM_SELECT} WHERE COALESCE(s.is_favorite, 0) = 1
             ORDER BY s.favorited_at DESC, w.id ASC"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_library_item)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_favorites(lib: State<Library>) -> Result<Vec<LibraryItemDto>, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_list_favorites(&conn)
}

pub(crate) fn db_list_history(conn: &Connection) -> Result<Vec<LibraryItemDto>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "{LIBRARY_ITEM_SELECT} WHERE s.last_opened_at IS NOT NULL
             ORDER BY s.last_opened_at DESC"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_library_item)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_history(lib: State<Library>) -> Result<Vec<LibraryItemDto>, String> {
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_list_history(&conn)
}

/// 本地检索（FR-07）：标题/词题/作者/朝代四列 LIKE；空查询返回空集
///（藏书册全量列表走 list_favorites，检索栏只在输入时过滤）。
pub(crate) fn db_search_works(
    conn: &Connection,
    query: &str,
) -> Result<Vec<LibraryItemDto>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(vec![]); // 空查询返回空集（全量列表走 list_favorites）
    }
    let q = format!("%{trimmed}%");
    let mut stmt = conn
        .prepare(&format!(
            "{LIBRARY_ITEM_SELECT}
             WHERE w.title LIKE ?1 OR COALESCE(w.subtitle, '') LIKE ?1
                OR w.author LIKE ?1 OR COALESCE(w.era_or_period, '') LIKE ?1
             ORDER BY w.category ASC, w.char_count ASC"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![q], row_to_library_item)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn search_works(
    lib: State<Library>,
    query: String,
) -> Result<Vec<LibraryItemDto>, String> {
    if query.trim().is_empty() {
        return Ok(vec![]);
    }
    let conn = lib.conn.lock().map_err(|_| "db lock")?;
    db_search_works(&conn, &query)
}

/* ---------------- 单测：队列轮换 / 体裁均衡 / 近 14 日不重复 ----------------
 * 以随包分发库（dev 构建期路径）为准，注入连续 date_key 模拟 3 天与 12 天，
 * 不触碰真实系统时钟。 */

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::OpenFlags;
    use std::collections::HashMap;

    fn test_conn() -> Connection {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/resources/corner_read.db");
        let conn = Connection::open_in_memory().expect("open memory db");
        // 载入真实随包库内容（works 表足够）
        let src = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .expect("open bundled db");
        let load = src
            .prepare("SELECT id, category FROM works")
            .unwrap()
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect::<Vec<_>>();
        conn.execute_batch(
            "CREATE TABLE works (id TEXT PRIMARY KEY, category TEXT NOT NULL);
             CREATE TABLE daily_queue (
                 date_key TEXT NOT NULL, queue_order INTEGER NOT NULL,
                 work_id TEXT NOT NULL, is_main_pick_viewed INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY (date_key, queue_order));",
        )
        .unwrap();
        for (id, cat) in &load {
            conn.execute("INSERT INTO works VALUES (?1, ?2)", params![id, cat])
                .unwrap();
        }
        conn
    }

    fn next_day(dk: &str) -> String {
        let days = parse_date_key(dk).unwrap() + 1;
        let (y, m, d) = civil_from_days(days);
        format!("{y:04}-{m:02}-{d:02}")
    }

    fn day_categories(conn: &Connection, dk: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT w.category FROM daily_queue q JOIN works w ON w.id = q.work_id
                 WHERE q.date_key = ?1 ORDER BY q.queue_order",
            )
            .unwrap();
        stmt.query_map(params![dk], |r| r.get(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect()
    }

    #[test]
    fn queue_rotates_categories_by_day() {
        let conn = test_conn();
        let mut dk = "2026-03-01".to_string();
        let mut mains = vec![];
        for _ in 0..4 {
            build_queue(&conn, &dk).expect("build queue");
            let cats = day_categories(&conn, &dk);
            assert_eq!(cats.len(), 5, "每日 5 篇");
            mains.push(cats[0].clone());
            dk = next_day(&dk);
        }
        // 主推荐按 poem→prose→story 循环（相位锚点任意，循环顺序固定）
        let cycle = ["poem", "prose", "story"];
        let phase = cycle
            .iter()
            .position(|c| *c == mains[0])
            .expect("主推荐必属三体裁之一");
        for (k, m) in mains.iter().enumerate() {
            assert_eq!(*m, cycle[(phase + k) % 3], "主推荐循环顺序");
        }
    }

    #[test]
    fn queue_balances_three_categories_daily() {
        let conn = test_conn();
        let mut dk = "2026-03-01".to_string();
        for _ in 0..3 {
            build_queue(&conn, &dk).unwrap();
            let cats = day_categories(&conn, &dk);
            let mut c = HashMap::new();
            for k in &cats {
                *c.entry(k.as_str()).or_insert(0) += 1;
            }
            // 三体裁齐备且无体裁超过 2 篇
            assert_eq!(c.len(), 3, "三种体裁 {dk}");
            assert!(c.values().all(|&v| v <= 2), "单体裁 ≤2: {c:?}");
            dk = next_day(&dk);
        }
    }

    #[test]
    fn queue_no_repeat_within_14_days_when_pool_allows() {
        let conn = test_conn();
        let mut dk = "2026-03-01".to_string();
        for _ in 0..12 {
            build_queue(&conn, &dk).unwrap();
            // 同日不重复
            let mut ids: Vec<String> = conn
                .prepare("SELECT work_id FROM daily_queue WHERE date_key = ?1 ORDER BY queue_order")
                .unwrap()
                .query_map(params![dk], |r| r.get(0))
                .unwrap()
                .filter_map(|r| r.ok())
                .collect();
            ids.sort();
            ids.dedup();
            assert_eq!(ids.len(), 5, "同日 5 篇不重复 {dk}");
            dk = next_day(&dk);
        }
        // 主推荐不重复，在池足够的体裁上（poem 28/prose 22 ≫ 12 日用量）；
        // story 池仅 10 篇，12 日约 17 次抽取，14 日窗口必然排空触发放宽（见 build_queue）
        let mains: Vec<(String, String)> = conn
            .prepare(
                "SELECT w.category, q.work_id FROM daily_queue q JOIN works w ON w.id = q.work_id
                 WHERE q.queue_order = 0 ORDER BY q.date_key",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        for cat in ["poem", "prose"] {
            let ids: Vec<&String> = mains.iter().filter(|(c, _)| c == cat).map(|(_, id)| id).collect();
            let mut u = ids.clone();
            u.sort();
            u.dedup();
            assert_eq!(u.len(), ids.len(), "{cat} 主推荐 12 日不重复");
        }
        // 相邻日主推荐必不同（放宽档也避开近 2 日）
        for w in mains.windows(2) {
            assert_ne!(w[0].1, w[1].1, "相邻日主推荐不同");
        }
    }

    #[test]
    fn main_pick_viewed_flag_updates() {
        let conn = test_conn();
        let dk = "2026-03-01";
        build_queue(&conn, dk).unwrap();
        conn.execute(
            "UPDATE daily_queue SET is_main_pick_viewed = 1 WHERE date_key = ?1 AND queue_order = 0",
            params![dk],
        )
        .unwrap();
        let v: i64 = conn
            .query_row(
                "SELECT is_main_pick_viewed FROM daily_queue WHERE date_key = ?1 AND queue_order = 0",
                params![dk],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(v, 1);
    }

    #[test]
    fn civil_roundtrip() {
        for (y, m, d) in [(2026, 3, 1), (1970, 1, 1), (2024, 2, 29), (2026, 12, 31)] {
            let days = days_from_civil(y, m, d);
            assert_eq!(civil_from_days(days), (y, m as u32, d as u32));
        }
    }

    /* ---------------- Phase 4：收藏 / 进度持久化 ---------------- */

    fn state_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE works (id TEXT PRIMARY KEY, content_hash TEXT NOT NULL);
             CREATE TABLE user_work_state (
                 work_id TEXT PRIMARY KEY REFERENCES works(id),
                 is_favorite INTEGER NOT NULL DEFAULT 0,
                 favorited_at DATETIME,
                 scroll_top_px REAL NOT NULL DEFAULT 0,
                 read_completed INTEGER NOT NULL DEFAULT 0,
                 last_opened_at DATETIME,
                 saved_content_hash TEXT
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO works (id, content_hash) VALUES ('w1', 'h1'), ('w2', 'h2')",
            [],
        )
        .unwrap();
        conn
    }

    fn state_row(conn: &Connection, id: &str) -> (i64, f64, i64, Option<String>) {
        conn.query_row(
            "SELECT is_favorite, scroll_top_px, read_completed, saved_content_hash
             FROM user_work_state WHERE work_id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, f64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .unwrap()
    }

    #[test]
    fn favorite_toggles_and_persists() {
        let conn = state_conn();
        assert!(db_set_favorite(&conn, "w1", true).unwrap());
        assert_eq!(state_row(&conn, "w1").0, 1);
        let fav_at: Option<String> = conn
            .query_row(
                "SELECT favorited_at FROM user_work_state WHERE work_id = 'w1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(fav_at.is_some(), "收藏时刻应写入 favorited_at");
        assert!(!db_set_favorite(&conn, "w1", false).unwrap());
        let (fav, _, _, _) = state_row(&conn, "w1");
        assert_eq!(fav, 0);
        let fav_at: Option<String> = conn
            .query_row(
                "SELECT favorited_at FROM user_work_state WHERE work_id = 'w1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(fav_at.is_none(), "取消收藏应清除 favorited_at");
    }

    #[test]
    fn favorite_unknown_work_rejected() {
        let conn = state_conn();
        assert!(db_set_favorite(&conn, "nope", true).is_err());
    }

    #[test]
    fn scroll_progress_saves_hash_and_position() {
        let conn = state_conn();
        db_save_scroll_progress(&conn, "w1", 120.0, None).unwrap();
        let (_, top, done, hash) = state_row(&conn, "w1");
        assert_eq!(top, 120.0);
        assert_eq!(done, 0);
        assert_eq!(hash.as_deref(), Some("h1"), "saved_content_hash 应同步当前底本");
        // last_opened_at 写入
        let opened: Option<String> = conn
            .query_row(
                "SELECT last_opened_at FROM user_work_state WHERE work_id = 'w1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(opened.is_some());
    }

    #[test]
    fn read_completed_is_sticky() {
        let conn = state_conn();
        db_save_scroll_progress(&conn, "w1", 400.0, Some(true)).unwrap();
        assert_eq!(state_row(&conn, "w1").2, 1);
        // 回滚重读：完成态不被撤销
        db_save_scroll_progress(&conn, "w1", 10.0, None).unwrap();
        let (_, top, done, _) = state_row(&conn, "w1");
        assert_eq!(top, 10.0);
        assert_eq!(done, 1, "read_completed 粘滞（MAX）");
    }

    #[test]
    fn scroll_progress_negative_clamped() {
        let conn = state_conn();
        db_save_scroll_progress(&conn, "w2", -5.0, None).unwrap();
        assert_eq!(state_row(&conn, "w2").1, 0.0);
    }

    #[test]
    fn scroll_progress_unknown_work_rejected() {
        let conn = state_conn();
        assert!(db_save_scroll_progress(&conn, "nope", 1.0, None).is_err());
    }

    /* ---------------- Phase 6：藏书册列表 / 检索 ---------------- */

    /// 完整 works 列联测试库：三体裁样本 + 部分用户状态
    fn library_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE works (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT,
                author TEXT NOT NULL, era_or_period TEXT, category TEXT NOT NULL,
                layout_tier TEXT NOT NULL, char_count INTEGER NOT NULL,
                content_hash TEXT NOT NULL
            );
             CREATE TABLE user_work_state (
                work_id TEXT PRIMARY KEY REFERENCES works(id),
                is_favorite INTEGER NOT NULL DEFAULT 0,
                favorited_at DATETIME,
                scroll_top_px REAL NOT NULL DEFAULT 0,
                read_completed INTEGER NOT NULL DEFAULT 0,
                last_opened_at DATETIME,
                saved_content_hash TEXT
             );
             INSERT INTO works (id, title, subtitle, author, era_or_period, category, layout_tier, char_count, content_hash) VALUES
                ('p1', '静夜思', NULL, '李白', '唐', 'poem', 'S', 20, 'h1'),
                ('s1', '记承天寺夜游', '苏轼小品', '苏轼', '宋', 'prose', 'M', 85, 'h2'),
                ('g1', '狐友', NULL, '纪昀', '清', 'story', 'L', 405, 'h3');
             INSERT INTO user_work_state (work_id, is_favorite, favorited_at, scroll_top_px, read_completed, last_opened_at, saved_content_hash) VALUES
                ('p1', 1, '2026-11-15 08:00:00', 0.0, 1, '2026-11-15 08:00:00', 'h1'),
                ('g1', 0, NULL, 120.5, 0, '2026-11-14 21:00:00', 'h3');",
        )
        .unwrap();
        conn
    }

    #[test]
    fn favorites_only_and_ordered() {
        let conn = library_conn();
        let favs = db_list_favorites(&conn).unwrap();
        assert_eq!(favs.len(), 1);
        assert_eq!(favs[0].id, "p1");
        assert!(favs[0].is_favorite && favs[0].favorited_at.is_some());
    }

    #[test]
    fn history_sorted_by_last_opened() {
        let conn = library_conn();
        let hist = db_list_history(&conn).unwrap();
        // 只含打开过的作品，p1 晚于 g1 倒序在前
        let ids: Vec<&str> = hist.iter().map(|w| w.id.as_str()).collect();
        assert_eq!(ids, vec!["p1", "g1"]);
        assert_eq!(hist[1].scroll_top_px, 120.5);
        assert!(hist[1].favorited_at.is_none());
    }

    #[test]
    fn search_matches_title_subtitle_author_era() {
        let conn = library_conn();
        assert_eq!(db_search_works(&conn, "静夜").unwrap().len(), 1);
        assert_eq!(db_search_works(&conn, "苏轼").unwrap().len(), 1, "词题副标命中");
        assert_eq!(db_search_works(&conn, "宋").unwrap().len(), 1, "朝代命中");
        assert_eq!(db_search_works(&conn, "狐").unwrap()[0].id, "g1");
        // 空查询返回空集（全量列表走 list_favorites）
        assert!(db_search_works(&conn, "").unwrap().is_empty());
        assert!(db_search_works(&conn, "  ").unwrap().is_empty());
        assert!(db_search_works(&conn, "不存在").unwrap().is_empty());
    }
}
