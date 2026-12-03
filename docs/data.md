# 寸读 · Cundu — 内容数据工程与语料库规范（DATA）

> **版本**：v1.3（完备 Schema 与开源语料清洗基线版）  
> **状态**：数据基座、Schema 契约与 ETL 流水线唯一事实来源  
> **日期**：2026-11-04  
> **关联文档**：`PRD.md`、`DESIGN.md`  
> **关键词**：Curated Corpus / Rights Compliance / Deterministic Typography / Local SQLite

---

## 1. 核心定位与设计目标

「寸读」的数据工程不追求海量网文抓取，而致力于构建一套 **「策展级版本合规 + 面向自适应排印（Content-Hugging）的确定性数据基座」**：

1. **排印确定性（Zero-Reflow Guarantee）**：由于微窗在 `220ms` 展开动画前必须锁定容器档位（Tier S/M/L）与内部文本行宽，所有作品的有效字数、容器档位、单句断行、分阕留白与注疏锚点必须在入库编译期（Build-time）完成预计算与静态校验。
2. **版权与校勘可溯源（100% Compliance）**：每一篇入库作品必须具备明确的底本出处（`source_reference`）、译者署名（`translator`）与版权状态标签（`rights_status`），严禁无授权抓取现代网文或直接盗用现代学者受版权保护的“今注今译”。
3. **读写分离与本地优先（Local-First）**：静态文学作品库编译为只读 SQLite 表随安装包分发；用户的收藏状态、阅读滚动位置（`scroll_top_px`）与每日推荐队列 100% 存储于用户本地数据表。

---

## 2. 内容源获取、GitHub 开源仓库盘点与合规策略

围绕 `PRD.md` 定义的三大一级体裁（`poem` / `prose` / `story`），数据源按以下分层标准进行采集、底本核校与合规审查：

| 体裁分类 (`category`) | 适用容器档位 (`DESIGN.md`) | 推荐 GitHub 开源仓库与底本来源 | 版权合规要求 (`rights_status`) |
| --- | --- | --- | --- |
| **古诗与词 (`poem`)** | **Tier S**（`<60`字，绝句/小令）<br>**Tier M**（`60–300`字，律诗/词/古风） | • **`chinese-poetry/chinese-poetry`**（全唐诗、全宋词、《诗经》《楚辞》《花间集》《南唐二主词》《纳兰性德诗集》及 `mengxue/tangshisanbaishou.json`）<br>• 对照中华书局点校本、《唐诗三百首》权威通行本核校异文。 | 标记为 `public_domain`（公有领域）。注释必须由团队自研浓缩或引据公版古注，严禁照搬现代出版社受保护的今注译文。 |
| **古典小品与清言 (`prose`)** | **Tier S**（`<60`字，短札/清言）<br>**Tier M**（`60–300`字，山水小品） | • **`chinese-poetry/chinese-poetry`** 子库：`youmengying`（张潮《幽梦影》）、`mengxue/guwenguanzhi.json`（《古文观止》）、`mengxue/caigentan.json`（《菜根谭》）<br>• 维基文库（`zh.wikisource`）：张岱《陶庵梦忆》《西湖梦寻》。 | 标记为 `public_domain`。需剥离开源文本中混入的现代整理者角标，将古人眉批分离至 `postscript` 字段。 |
| **现代散文 (`prose`)** | **Tier M**（`60–300`字，短散文）<br>**Tier L**（`>300`字，叙事散文） | • **近现代公版名家文集归档库**：鲁迅（《野草》《朝花夕拾》）、朱自清、郁达夫、萧红、徐志摩、丰子恺、老舍等名家散文。<br>• 当代特约作者原创短章。 | • 作者逝世满 50 年（1975 年底前逝世）标记为 `public_domain`。<br>• 现当代作品须获书面授权（`licensed`）或团队原创（`original`）。 |
| **短篇故事 (`story`)** | **Tier L**（`300–3,500`字，最大高 `440px` 内连续滚动，不拆页） | • **古典志怪与笔记小说**：《世说新语》《聊斋志异》《阅微草堂笔记》叙事短章。<br>• **世界短篇经典（Standard Ebooks / Wikisource）**：契诃夫、芥川龙之介、欧·亨利、卡夫卡、王尔德极短篇。 | 外国作家虽入公版，但**中文译本受译者版权保护**：必须记录 `translator`；仅选用公版译本（`public_domain`）、团队重译精校本（`original`）或获译者授权本（`licensed`）。 |

---

## 3. 完备数据模型与编译期扩展 Schema（v1.3）

### 3.1 单篇作品完整 JSON 结构示例
以下以苏轼《水调歌头·丙辰中秋》为例，展示包含**小序注疏锚定、上下阕分阕留白、独立注音与编译期预计算字段**的完整数据结构：

```json
{
  "id": "poem_song_sushi_002",
  "title": "水调歌头",
  "subtitle": "丙辰中秋",
  "author": "苏轼",
  "era_or_period": "宋",
  "translator": null,
  "category": "poem",

  "preface": "丙辰中秋，欢饮达旦，大醉，作此篇，兼怀子由。",
  "paragraphs": [
    "明月几时有？把酒问青天。",
    "不知天上宫阙，今夕是何年。",
    "我欲乘风归去，又恐琼楼玉宇，高处不胜寒。",
    "起舞弄清影，何似在人间。",
    "转朱阁，低绮户，照无眠。",
    "不应有恨，何事长向别时圆？",
    "人有悲欢离合，月有阴晴圆缺，此事古难全。",
    "但愿人长久，千里共婵娟。"
  ],
  "stanza_breaks": [3],
  "postscript": "胡仔《苕溪渔隐丛话》评：「中秋词自东坡《水调歌头》一出，余词尽废。」",

  "estimated_read_minutes": 1,
  "annotations": [
    {
      "target": "preface",
      "paragraph_index": null,
      "term": "子由",
      "occurrence": 1,
      "phonetic": null,
      "explanation": "苏轼之弟苏辙，字子由，时任齐州掌书记。"
    },
    {
      "target": "body",
      "paragraph_index": 4,
      "term": "绮户",
      "occurrence": 1,
      "phonetic": "qǐ hù",
      "explanation": "雕饰华美的门窗。"
    },
    {
      "target": "body",
      "paragraph_index": 7,
      "term": "婵娟",
      "occurrence": 1,
      "phonetic": "chán juān",
      "explanation": "本义姿态美好，此处指代明月。"
    }
  ],
  "source_reference": "《东坡乐府笺》卷一 · 龙榆生校笺本",
  "rights_status": "public_domain",

  "_computed": {
    "char_count": 148,
    "layout_tier": "M",
    "target_width_px": 340,
    "content_hash": "7c8e910a"
  }
}
```

### 3.2 v1.3 Schema 关键字段工程设计说明

1. **`target` 解决标题与小序生僻字锚定盲区**：
   * 许多古典作品最需注疏的字词位于标题（如王维《鹿柴》的“鹿柴”）或小序（如《水调歌头》的“子由”）。
   * `annotations[].target` 支持 `"body"`（默认，配合 `paragraph_index: 0..N`）、`"title"` 与 `"preface"`（此时 `paragraph_index` 为 `null`），实现全卡片任意位置精准注疏。
2. **`stanza_breaks` 实现零污染分阕与场景隔断**：
   * 宋词上下阕之间、现代短故事场景切换处需要额外视觉空行。通过 `stanza_breaks: number[]` 声明在指定 `paragraph_index` 下方插入 `0.85em` 呼吸间距，避免在 `paragraphs` 中掺入空字符串 `""` 导致段落索引偏移。
3. **`phonetic` 赋能字典级紧凑气泡排印**：
   * 将生僻字注音从 `explanation` 正文中剥离为独立的 `phonetic` 字段，前端可使用 `--cr-font-meta`（等宽字体栈）在 `180px` 深墨气泡首行渲染紧凑的 **`【词条】phonetic`**，大幅节省气泡字数空间。
4. **`subtitle` / `preface` / `postscript` / `translator` 完善文体层次**：
   * `subtitle` 承载词题或章节副标；`preface` 承载诗词小序（前端以 `--cr-ink-secondary` 小字号排印）；`postscript` 承载《幽梦影》式的古人眉批或尾评；`translator` 确保外国公版短篇小说的译本版权可追溯。

---

## 4. 开源语料入库 6 道清洗与校验流水线（ETL Pipeline）

从 GitHub 开源仓库（如 `chinese-poetry`）采集原始数据后，必须通过 `scripts/validate-and-build-db.ts` 执行以下 6 道自动化与半自动化工序：

### 工序 1：诗词断行粒度重切（「一联一行」拆为「一句一行」）
* **问题根源**：`chinese-poetry` 中的绝句与律诗普遍按“一联（两句）”存放为一个数组元素（如 `"床前明月光，疑是地上霜。"` 共 12 个全角字符）。而在 `DESIGN.md` 中，**Tier S 卡片总宽仅 `240px`**（扣除左右内边距 `20px × 2` 后净宽 `200px`，正文字号 `15px`），若一行塞入七言一联（16 个字符需 `240px`），必然触发丑陋的句尾单字折行。
* **清洗规则**：对五言/七言绝句与律诗，按句中逗号、句号、问号将“一联一行”拆分为标准的“一句一行”（绝句 4 行、律诗 8 行），确保在 `240px` / `340px` 容器内单句绝不意外折行。

### 工序 2：繁简转换的「古汉语错别字消歧」
* **问题根源**：开源仓库现成的简体版存在大量机械繁简转换错误（如把王维《鹿柴》“返景”的“景〔古同影〕”错转为“影”，把“云鬟〔髮〕/千钧一发〔發〕”、“故里〔里〕/花里〔裡〕”混淆）。
* **清洗规则**：以繁体底本为唯一信源，通过 `OpenCC-js` 挂载**古汉语保护词表（Protected Lexicon）**执行转换；对保留原字的通假字、古音字自动标记并生成 `annotations` 待审词条。

### 工序 3：剥离内嵌角标、残卷过滤与古人评点分离
* **清洗规则**：
  1. 自动扫描并剔除任何含 `□`（残卷缺字）或乱码字符的篇目；
  2. 正则剥离开源文本内嵌的 `①②③` 角标与 `（一作“某”）` 校勘夹注；
  3. 将《幽梦影》等清言笔记中附带的清人眉批（如 `某氏曰：……`）从正文 `paragraphs` 中剥离，转入 `postscript` 字段。

### 工序 4：词牌、词题（`subtitle`）与小序（`preface`）归一化
* **清洗规则**：将宋词库中的 `rhythmic`（词牌）映射为 `title`，将原词题映射为 `subtitle`，并将混在首段的题记小序提取至独立的 `preface` 字段。

### 工序 5：注疏气泡「微窗级浓缩重铸」（`15–48` 字门禁）
* **清洗规则**：由于 `DESIGN.md` 规定注释气泡最大宽度仅 `180px`（`shadcn/ui Tooltip`），严禁直接导入长篇教材译文。通过 LLM 批处理脚本将词条释义浓缩为 **15–48 字的字典级精炼释义**（硬门禁 `min(2).max(48)`，见第 6 节 Zod 契约），独立提取 `phonetic` 注音，并执行静态锚点断言。

### 工序 6：字数上限门禁与中文排印标点规整
* **清洗规则**：
  1. **字数门禁**：剔除总字数 `> 3,500` 字的中长篇作品，确保 Tier L 短故事在 `≤ 440px` 视口内可在约 10 分钟内完整读完；
  2. **标点规整**：移除段首硬编码全角空格 `　　`，统一将直引号 `""` `''` 转换为中文弯引号 `“”` `‘’`，规范破折号 `——` 与省略号 `……`。

---

## 5. 客户端 SQLite 数据库表结构与推荐调度

客户端内置单个 SQLite 数据库 `corner_read.db`，采用**静态内容表与用户状态表分离**设计：

```sql
-- 1. 静态文学作品主表（随应用版本只读分发，對應 v1.3 Schema）
CREATE TABLE works (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT,
    author TEXT NOT NULL,
    era_or_period TEXT,
    translator TEXT,
    category TEXT NOT NULL CHECK(category IN ('poem', 'prose', 'story')),
    preface TEXT,
    paragraphs_json TEXT NOT NULL,       -- JSON Array: string[]
    stanza_breaks_json TEXT,             -- JSON Array: number[] | null
    postscript TEXT,
    annotations_json TEXT NOT NULL,      -- JSON Array: Annotation[]
    estimated_read_minutes INTEGER NOT NULL,
    source_reference TEXT NOT NULL,
    rights_status TEXT NOT NULL CHECK(rights_status IN ('public_domain', 'licensed', 'original')),
    -- 编译期预计算字段 (_computed)
    char_count INTEGER NOT NULL,
    layout_tier TEXT NOT NULL CHECK(layout_tier IN ('S', 'M', 'L')),
    target_width_px INTEGER NOT NULL,    -- 240 | 340 | 380
    content_hash TEXT NOT NULL
);

-- 2. 本地用户阅读状态与收藏表（100% 本地持久化，对应 FR-06）
CREATE TABLE user_work_state (
    work_id TEXT PRIMARY KEY REFERENCES works(id),
    is_favorite INTEGER NOT NULL DEFAULT 0,   -- S 键切换收藏
    favorited_at DATETIME,
    scroll_top_px REAL NOT NULL DEFAULT 0,    -- 实时保存滚动位置，再次展开自动恢复
    read_completed INTEGER NOT NULL DEFAULT 0,
    last_opened_at DATETIME,
    saved_content_hash TEXT                   -- 若版本更新导致底本大改，安全重置滚动偏移
);

-- 3. 每日推荐与有限队列快照表（对应 PRD 3.1）
CREATE TABLE daily_queue (
    date_key TEXT NOT NULL,                   -- 格式 'YYYY-MM-DD'
    queue_order INTEGER NOT NULL,             -- 0 为今日主推荐，1~4 为有限队列后续作品
    work_id TEXT NOT NULL REFERENCES works(id),
    is_main_pick_viewed INTEGER NOT NULL DEFAULT 0, -- 0 时微点展示静态朱砂细外圈
    PRIMARY KEY (date_key, queue_order)
);
```

### 5.1 用户侧合集与自存文字（change `add-collections`，2026-11-30）

三张用户表随 `init()` 幂等建表（`CREATE TABLE IF NOT EXISTS`），**仅存于本地 `app_data_dir`，不进随包分发的 `corner_read.db`、不进 `daily_queue` 推荐流，升级重建 `works` 时保留**：

```sql
-- 4. 用户自存文字：粘贴创建无旁文；导入路径（change add-user-doc-import）带注疏/旁文/底本
CREATE TABLE IF NOT EXISTS user_docs (
    id TEXT PRIMARY KEY,                      -- 'ud_' 前缀，时间戳 + 进程内序号
    title TEXT NOT NULL,                      -- 上限 200 字
    subtitle TEXT,                            -- 副标题 / 词题（旧行 NULL）
    author TEXT NOT NULL,                     -- 上限 100 字（可填「佚名」）
    era_or_period TEXT,                       -- 朝代 / 时期
    translator TEXT,                          -- 译者
    category TEXT,                            -- poem | prose | story（旧行 NULL，读取回落 prose）
    preface TEXT,                             -- 小序 / 题记（朱砂竖线样式）
    paragraphs_json TEXT NOT NULL,            -- JSON Array: string[]（粘贴按空行拆段；导入即契约 paragraphs）
    stanza_breaks_json TEXT,                  -- JSON Array: number[]，分阕段索引（0 基，< 段数-1）
    postscript TEXT,                          -- 尾评 / 后记（暖纸底块样式）
    annotations_json TEXT,                    -- JSON Array: Annotation[]（契约同 §6，导入时 Rust 校验锚定）
    source_type TEXT,                         -- 导入源类型（url / book / document / text）
    source_reference TEXT,                    -- 底本信息（卡片底部小字；URL 或版本）
    series TEXT,                              -- 系列名/书名（≤200 字）；NULL = 单篇，不参与系列排序
    sort_key INTEGER,                         -- 组内序号（切书时的篇界顺序 1..N）；NULL 排在该系列末尾
    char_count INTEGER NOT NULL,              -- 非空白字符数（含标点），与 ETL 同口径
    layout_tier TEXT NOT NULL CHECK(layout_tier IN ('S', 'M', 'L')),
    target_width_px INTEGER NOT NULL,         -- 310 | 376 | 400
    scroll_top_px REAL NOT NULL DEFAULT 0,    -- 滚动位置（再次展开恢复；save_user_doc_progress 覆盖写）
    read_completed INTEGER NOT NULL DEFAULT 0,-- 完成态（MAX 粘滞）：Tier S 打开即 1；M/L 触底/一屏放得下时写 1
    created_at TEXT NOT NULL,
    last_opened_at TEXT                       -- 打开即记录（阅读历史），重复打开刷新
);

-- 5. 用户自建合集（系统合集「诗/文/故事/收藏/我的」为计算视图，不落表）
CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,                      -- 'col_' 前缀
    name TEXT NOT NULL,                       -- 允许重名（id 消歧），上限 100 字
    created_at TEXT NOT NULL
);

-- 6. 合集成员关系（多态引用 works.id 或 user_docs.id；无外键，完整性由 Rust 事务校验）
CREATE TABLE IF NOT EXISTS collection_items (
    collection_id TEXT NOT NULL,              -- → collections.id
    item_kind TEXT NOT NULL CHECK(item_kind IN ('work', 'user_doc')),
    item_id TEXT NOT NULL,
    position INTEGER NOT NULL,                -- 合集内升序，加入时 max+1
    PRIMARY KEY (collection_id, item_kind, item_id)
);
```

- **收藏为合集子集（轻量方案）**：收藏 = `user_work_state.is_favorite = 1` 的查询视图，不落 `collection_items` 行；S 键语义不变。
- **删除语义**：删自建合集仅删合集与成员关系（作品/文字留存）；删自存文字在事务内级联清成员关系后删正文；`works` 只读。
- **系列排序**（change `add-user-doc-ordering`）：「我的」（`db_list_collection_items` 的 `SYS_MINE` 分支与 `db_list_user_docs`）按 `(series IS NOT NULL) DESC, series ASC, (sort_key IS NULL) ASC, sort_key ASC, created_at DESC, rowid DESC`；自建合集按 `(d.series IS NOT NULL) DESC, d.series ASC, (d.sort_key IS NULL) ASC, d.sort_key ASC, ci.position ASC`。即带系列的条目成组排前、同系列按序号升序（空序号垫底），无系列条目（含策展作品）回落原排序。
- **防御性硬上限**：正文 200,000 字，超出拒绝提交（不做业务性字数限制，不足 S/M/L 阈值时仅软提示）。
- **阅读历史**：`list_history` = `works ⨝ user_work_state WHERE last_opened_at IS NOT NULL` **UNION ALL** `user_docs WHERE last_opened_at IS NOT NULL`，按打开时间倒序（未打开条目不入列）。记录时机是「打开」而非「滚动」——Tier S 短诗无滚动容器，若只靠 `save_scroll_progress` 永不入历史。**完成态**三条判据（共用 `MAX` 粘滞，不回退）：① Tier S（<60 字）打开即写 `read_completed=1`；② M/L 档正文高度未超出可视区（无需滚动，前端实测 `bodyNat ≤ avail`）时打开即写；③ 正文超出可视区时读到触底写入。**自存文字同口径**（change `add-user-doc-read`）：`user_docs.read_completed` 同为 `MAX` 粘滞，Tier S 打开即写、M/L 由前端 `save_user_doc_progress(id, scroll_top_px, read_completed?)` 在触底/一屏放得下时写 true；历史查询 `CASE WHEN layout_tier='S' THEN 1 ELSE COALESCE(read_completed,0) END`。**滚动位置**：自存文字同样经 `save_user_doc_progress` 实时落 `user_docs.scroll_top_px`，再次展开经 `get_user_doc_state` 回读恢复（内容不可编辑，无需内容哈希重置）。已在用的旧库由 `init()` 的 `ensure_column` 幂等补 `user_docs.last_opened_at`、`read_completed`、`scroll_top_px`。

### 5.2 自存文字导入契约（change `add-user-doc-import`，2026-12-01）

「我的 → 导入文件」（`tauri-plugin-dialog` 选文件）→ IPC `import_user_doc(path)`：Rust 侧 `std::fs` 读文件 → 解析 JSON → 校验 → 计算 `char_count`/`layout_tier`/`target_width_px` → 落 `user_docs`（新旧共 23 列）。旧库由 `ensure_schema()` 幂等 `ensure_column` 补 14 列（12 列扩展 + `read_completed` + `scroll_top_px`），旧行 NULL，渲染层回落默认（`category="prose"`、无注疏/旁文/底本、不参与系列排序）。

JSON 形状（与 `docs/data.md` §6 `WorkCorpusSchema` 同源裁剪，无 `id`/`rights_status`/`_computed`）：

| 字段 | 必填 | 校验口径 |
|---|---|---|
| `title` / `author` | ✓ | 非空；分别 ≤200 / ≤100 字 |
| `paragraphs` | ✓ | 非空数组，每段非空；总字数 ≤200,000 |
| `category` | | `poem`/`prose`/`story`，缺省 `prose` |
| `subtitle` / `era_or_period` / `translator` / `preface` / `postscript` | | 可选文本 |
| `stanza_breaks` | | 索引 0 基，每条 < `paragraphs.length - 1` |
| `source` | | `{type, reference, retrieved_at}`；仅 `type`/`reference` 落库（`retrieved_at` 不入库） |
| `series` | | 系列名/书名，≤200 字；可空（`null`/空串 = 单篇，不参与系列排序） |
| `sort_key` | | 组内序号，整数；可空（非整数拒绝导入） |
| `annotations[]` | | 每条 `{target, paragraph_index, term, occurrence, phonetic, explanation}`：`target` ∈ `body`/`title`/`preface`；`body` 必带有效 `paragraph_index`；`term` 非空且在锚定文本（`body`=段文本 / `title`=`title + " " + subtitle` / `preface`=小序）中非重叠出现次数 ≥ `occurrence`；`explanation` 2–48 字 |

任何一条不通过 → 整单拒绝，不产生半篇落库；错误信息指明第几条注疏/哪个字段。导入内容与本表其余行同策略：**仅存本地、不进 `works`/`daily_queue`、升级保留**。

---

## 6. 入库静态校验契约（Zod Schema & CI 断言）

所有 JSON 语料在编译进 `corner_read.db` 之前，必须通过以下 TypeScript `Zod` 契约与锚点存在性断言（任何一项断言失败即阻断构建）：

```typescript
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
            code: z.ZodIssueCode.custom,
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
            code: z.ZodIssueCode.custom,
            message: `[${work.id}] 词条「${ann.term}」的 paragraph_index (${ann.paragraph_index}) 越界`,
          });
          continue;
        }
        sourceText = work.paragraphs[ann.paragraph_index];
      }

      const matches = sourceText.split(ann.term).length - 1;
      if (matches < ann.occurrence) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `[${work.id}] 词条「${ann.term}」在 ${ann.target} 中仅出现 ${matches} 次，无法锚定第 ${ann.occurrence} 次`,
        });
      }
    }
  });
```

---

## 7. MVP 冷启动「120 篇精品策展包」配比方案

为保障首期上线的排印美感与文学调性，MVP 不采取全量粗放导入，而是优先构建经人工与脚本双重精校的 **120 篇种子策展库**：

* **Tier S 精品包（45 篇，`<60` 字，`240px` 完全包裹）**：
  * 25 首唐宋五七言绝句（王维、孟浩然、柳宗元、韦应物、苏轼等清旷幽静之作，全部切分为一句一行）；
  * 10 首宋代小令（如李清照、辛弃疾、晏几道短调，配置 `stanza_breaks`）；
  * 10 则《幽梦影》《菜根谭》《陶庵梦忆》极短清言小品（附带 `postscript` 评点）。
* **Tier M 精品包（45 篇，`60–300` 字，`340px` 单屏优先）**：
  * 20 首唐宋律诗与中长调宋词（含 `preface` 题记小序与词牌 `subtitle`）；
  * 15 篇古典山水小品（苏轼《记承天寺夜游》、张岱《湖心亭看雪》、柳宗元《小石潭记》、陶弘景《答谢中书书》等）；
  * 10 篇近现代公版名家短章（朱自清、鲁迅《立论》、丰子恺等）。
* **Tier L 精品包（30 篇，`300–3,500` 字，`380px` 连续滚动）**：
  * 12 篇近现代经典叙事散文（鲁迅《社戏》选段、《好的故事》、郁达夫《故都的秋》、萧红《呼兰河传》选段）；
  * 10 篇世界公版极短篇小说（契诃夫、芥川龙之介、欧·亨利、王尔德公版或重译精校本，明确标注 `translator`）；
  * 8 篇《世说新语》《聊斋志异》叙事短故事。