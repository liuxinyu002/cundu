// seed-queue.ts — 把指定作品替换进用户侧 daily_queue 的同体裁槽位（dev 工具，不参与构建）
//
// 背景：作品内容变更会在 app 启动时触发迁移并清空重洗 daily_queue（见 src-tauri/src/db.rs），
// 因此「让新收录今天出现」的流程是：
//   1. 启动一次 app（完成迁移、生成今日队列）后退出
//   2. pnpm seed:queue -- --work <work_id>
//   3. 再启动 app，今日推荐即见该作品
//
// 用法：
//   pnpm seed:queue -- --work story_world_mansifeierde_bulierxiaojie
//   选项：--slot auto|0..4   默认 auto = 今日队列中同体裁最靠前的槽位
//         --date YYYY-MM-DD  默认今日（本地时区，与 Rust today_key 口径一致）
//         --db <path>        默认 ~/Library/Application Support/<identifier>/corner_read.db
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1] ?? "";
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const workId = args.work;
if (!workId) {
  console.error("用法：pnpm seed:queue -- --work <work_id> [--slot auto|0..4] [--date YYYY-MM-DD] [--db <path>]");
  process.exit(1);
}

const dateKey =
  args.date ?? new Date().toLocaleDateString("sv-SE"); // sv-SE → YYYY-MM-DD（本地时区）

const dbPath =
  args.db ??
  join(
    homedir(),
    "Library",
    "Application Support",
    JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf-8")).identifier,
    "corner_read.db",
  );

let db: Database.Database;
try {
  db = new Database(dbPath); // 只写 daily_queue，不动 works（works 归迁移管）
} catch {
  console.error(`无法打开 ${dbPath} —— app 可能正在运行占用锁，请先退出。`);
  process.exit(1);
}

// 前置校验：作品必须在用户侧 works 里（迁移已完成），且目标日期队列已生成（5 行）
const work = db
  .prepare("SELECT id, category, title FROM works WHERE id = ?")
  .get(workId) as { id: string; category: string; title: string } | undefined;
if (!work) {
  console.error(`works 中找不到 ${workId} —— 用户库尚未迁移（works 仍为旧集）。请先启动一次 app 完成迁移，退出后再跑本脚本。`);
  process.exit(1);
}

const rows = db
  .prepare(
    "SELECT q.queue_order, q.work_id, q.is_main_pick_viewed, w.category AS occupant_cat, w.title AS occupant_title FROM daily_queue q JOIN works w ON w.id = q.work_id WHERE q.date_key = ? ORDER BY q.queue_order",
  )
  .all(dateKey) as Array<{ queue_order: number; work_id: string; is_main_pick_viewed: number; occupant_cat: string; occupant_title: string }>;
if (rows.length !== 5) {
  console.error(`${dateKey} 的队列快照为 ${rows.length} 行（需 5 行）——请先启动一次 app 生成队列，退出后再跑本脚本。`);
  process.exit(1);
}

const existing = rows.find((r) => r.work_id === workId);
if (existing) {
  console.log(`${work.title}（${workId}）已在 ${dateKey} 队列的槽位 ${existing.queue_order}，无需改动。`);
  process.exit(0);
}

let slot: number;
if (args.slot && args.slot !== "auto") {
  slot = Number(args.slot);
  if (!Number.isInteger(slot) || slot < 0 || slot > 4) {
    console.error("--slot 需为 auto 或 0..4");
    process.exit(1);
  }
} else {
  const hit = rows.find((r) => r.occupant_cat === work.category);
  if (!hit) {
    console.error(`今日队列 5 个槽位中没有 ${work.category} 槽位（不应发生），可改用 --slot 0..4 强制指定。`);
    process.exit(1);
  }
  slot = hit.queue_order;
}

const target = rows[slot];
const replaced = db
  .prepare(
    "UPDATE daily_queue SET work_id = ? WHERE date_key = ? AND queue_order = ?",
  )
  .run(workId, dateKey, slot);
if (replaced.changes !== 1) {
  console.error("更新失败（changes != 1）");
  process.exit(1);
}

console.log(
  `${dateKey} 槽位 ${slot}（原：${target.occupant_title}，${target.occupant_cat}）→ ${work.title}（${work.category}）。重新启动 app 即生效。`,
);
if (slot === 0) console.log("注：该槽位为主推荐位。");
