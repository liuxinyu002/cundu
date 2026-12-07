# 寸读 · Cundu — 实施路线图（ROADMAP）

> **版本**：v1.0（基于 PRD v1.3 / DESIGN v1.3 / DATA v1.3 生成）
> **状态**：待执行。本文档是实施的唯一进度事实来源——任何会话开始时先读本文档，从当前阶段第一个未完成任务继续。
> **规范优先级**：实现与 `docs/prd.md`、`docs/design.md`、`docs/data.md` 冲突时，以三份规范为准并回来修订本图。

---

## 0. 愿景与边界

- **一句话**：驻留桌面边缘的轻量文学阅读伴侣——平时收敛为 10px 墨点，悬停 180ms 展开一篇完整的古诗、散文或短故事，移开即收起。
- **用户**：macOS 深度用户（开发者优先），在编译等待、切任务间隙等 1–10 分钟碎片场景阅读。
- **差异点**：零摩擦（无书架直达正文）、零抢焦（非激活 NSPanel 不打断当前工作）、内容包裹（窗口随体裁自适应）、单篇完整（不拆页截断）。
- **硬约束**：本地优先（无网络依赖、无遥测）；macOS 优先；Tauri v2 技术栈已锁定（见 §2）。
- **明确不做（v1）**：社交评论/打卡/排行榜、无限信息流、AI 解读问答、App 内网页抓取、EPUB/PDF 导入、监控键盘推断空闲、TTS、云同步、多端（P2 之后另行立项）。网页文章的可导入路径为 Phase 9：抓取/注疏在 Claude 侧由 `cundu-import` skill 完成，App 只导入 JSON。

## 1. 关键常量速查（实施时勿再翻文档）

| 类别 | 常量 |
|---|---|
| 微点视觉 / 热区 | `10×10px` 墨滴 / `20×44px` 隐形热区；蓄力时膨胀 `14×18px` 染朱砂 |
| 宿主窗口包络 | 固定 `420×480px` 透明非激活 NSPanel（Tier L `380×440` + `16px` 缓冲 ×2） |
| 时间参数 | 蓄力 `180ms`；展开 `220ms cubic-bezier(0.22,1,0.36,1)`；正文淡入 `140ms`（延迟 `60ms`）；收起 `180ms cubic-bezier(0.4,0,0.2,1)`；离场缓冲 `16px + 250ms`；切篇高度过渡 `200ms` |
| 三档容器 | Tier S `240px / 15px·1.65 / 14·20px 内边距`；Tier M `340px / 14.5px·1.58 / 16·22px`；Tier L `380px / 14px·1.55 / 18·24px / 高 ≤ min(440px, 视口)` |
| 档位判据（编译期） | 字数 `<60 → S`，`60–300 → M`，`>300 → L`；总字数门禁 `≤3500` |
| 切篇手势 | 水平拖拽 `>55px` 且 `\|ΔX\| ≥ 1.4\|ΔY\|`；跟手阻尼 + `≤1.5deg` 微倾角 |
| 注释气泡 | 最大宽 `180px`，深墨 `#231F20` 底；释义硬门禁 ≤48 字（策展指引 15–48，A3 决议）；`collisionPadding=12`，`delayDuration=80` |
| 聚焦遮罩（P5） | 轻 `10%` / 深 `18%`（DESIGN 区间中值）；纯 AppKit 窗，层级 = 阅读面板 `level−1`；恒久鼠标穿透；框 = 全屏并集 |
| 墨迹基线 | `--ll-seed 42` / 笔宽 `1.25px` / 笔压 `1.25` / 曲率 `1.6px` / 主线不透明度 `0.55`；Calm 模式曲率收敛 `0.5` |
| 快捷键 | `Esc` 退聚焦→取消钉住→收起；`P` 钉住；`S` 收藏；`F` 聚焦；`→/J` `←/K` 切篇 |
| 每日队列 | `daily_queue` 每日 5 篇（`0` 主推荐 + `1~4`），三体裁均衡轮换，队尾仅结束语 |
| 合集与自存文字（P8） | 系统合集固定序「诗→文→故事→收藏→我的」；自建合集 5 个 IPC + 自存文字 4 个；档位阈值与 ETL 同源（`<60 S / 60–300 M / >300 L` → `310/376/400px`）；正文硬上限 `200_000` 字 |

## 2. 技术栈（PRD §5.1 已锁定，不再论证）

| 层 | 选择 | 用途 |
|---|---|---|
| 桌面宿主 | Tauri v2 + Vite + TypeScript + pnpm | WKWebView 低占用单包分发 |
| 原生窗口 | `tauri-nspanel` (v2) + `objc2-app-kit` | 非激活悬浮 NSPanel、全屏自动隐藏、动态鼠标穿透 |
| Dock 入口 | Tauri v2 `RunEvent::Reopen`（Regular 策略） | Dock 图标，左键单击直接唤出软件页面（藏书册二级窗口；2026-11-25 决议变更：原生菜单移除，设置收归设置页） |
| 前端 | React 19 + Zustand | 状态机 `IDLE_DOT → CHARGING → EXPANDED ↔ GRACE_EXIT → PINNED` |
| 样式 | Tailwind CSS v4 + CSS Variables + 按需 `@looseleaf`（shadcn registry，源码入库，7 组件白名单） | `--cr-*` Token 1:1 映射；`--ll-*` 墨迹基线按 DESIGN 调校值覆写 |
| 动效/手势 | Motion (Framer Motion) + `@use-gesture/react` | 展开/收起动画、切篇拖拽、正文选字隔离 |
| 浮层 | `@floating-ui/react`（Radix Popper 底座） | 注疏气泡定位与避让 |
| 数据 | `rusqlite`（Rust）+ `tauri-plugin-store` | 只读作品库 + 用户状态表；偏好/微点位置持久化 |
| 数据构建 | Node.js `tsx` + `Zod` + `OpenCC-js` + `better-sqlite3` | 离线 ETL、Schema 校验、Tier 预计算、生成 `corner_read.db` |

工程目录遵循 PRD §5.2（`scripts/`、`src/`、`src-tauri/` 三分区）。视觉 Token 直接从 `docs/demo.html` 的 `:root` 与 DESIGN §5 移植。

## 3. 数据模型（全量前置设计，SQL 权威版本见 DATA.md §5）

| 表 | 字段要点 | P1 | P2 | P3 | P4 | P6 | P7 |
|---|---|---|---|---|---|---|---|
| `works` | v1.3 Schema 全字段 + `_computed`（char_count/layout_tier/target_width_px/content_hash） | —（硬编码种子） | ✓ 建表入库 60 篇 | | | | —（61 篇定格，120 扩编决议移除） |
| `user_work_state` | work_id PK、is_favorite、scroll_top_px、read_completed、last_opened_at、saved_content_hash | — | ✓ 建表（只读接入） | | ✓ 启用写入 | ✓ 列表查询 | |
| `daily_queue` | (date_key, queue_order) PK、work_id、is_main_pick_viewed | — | ✓ 建表 + 生成算法 | | | | |

**迁移策略**：随包分发的 `corner_read.db` 只含静态表；首次启动搬运至 `app_data_dir`；应用升级检测 works 汇总 hash 变化 → 重建静态表并保留 `user_work_state`，`saved_content_hash` 不匹配时安全重置滚动偏移。

## 4. 阶段总览

| 阶段 | 目标 | 新表 | 新 IPC | 会话数 |
|---|---|---|---|---|
| 1 | 窗口基座与核心阅读闭环（技术尖峰 + MVP 循环） | 0 | 0 | 2–3 |
| 2 | 数据基座：ETL 流水线 + SQLite + 每日推荐（60 篇） | 3 | +4 | 2–3 |
| 3 | 三档排印自适应 + `@looseleaf` 墨迹体系 | 0 | 0 | 2–3 |
| 4 | 手势、钉住、收藏与进度持久化 | 0 | +2 | 1–2 |
| 5 | 系统集成：菜单/聚焦/多屏/全屏/引导 | 0 | +2 | 2 |
| 6 | 藏书册二级面板与设置生效 | 0 | +4 | 1–2 |
| 7 | 打磨与 DMG 发布（语料 60→120 扩编经操作者决议移除，定格 61 篇） | 0 | 0 | 1–2（语料内容可并行） |
| 8 | 合集与自存文字（change `add-collections`） | 3 | +11 | 2 |

排序逻辑：**最高技术风险前置**（P1 验证 PRD §6.2 全部三项——NSPanel 零抢焦是整个产品的存在前提）；数据基座（P2）先于排印（P3），因为三档排版必须用真实差异语料验证；交互深化（P4）与系统集成（P5）依赖前三阶段的稳定底座。

---

## Phase 1 — 窗口基座与核心阅读闭环 ✅ 代码完成（2026-11-05）

*目标：应用启动后边缘出现墨点，悬停 180ms 展开一张可读卡片，移开 250ms 后收起；全程零抢焦（在外部 IDE 打字不受任何干扰）。*
*依赖：无（这是全项目技术尖峰阶段）*
*工作量：2–3 会话*

### What's New
- Tauri v2 + Vite + React 19 + TS 脚手架，透明非激活 NSPanel 宿主窗口
- `IDLE_DOT → CHARGING → EXPANDED → GRACE_EXIT` 四态状态机（PINNED 留 P4）
- 硬编码 5 篇种子作品（内联 JSON），静态 Tier M 卡片基础排版
- 悬停蓄力判定（速度/方向向量过滤滚动条拖拽与快速掠过）
- PRD §6.2 三项技术验证全部出结论

### Frontend
- 基础卡片：元信息行 + `paragraphs` 渲染（暂不含注疏交互、preface/postscript——P3）
- 220ms/180ms/140ms 动效（Motion）

### Infrastructure
- `tauri.conf.json`：transparent、无装饰、alwaysOnTop、skipTaskbar、420×480、启动隐藏
- `tokens.css`：DESIGN §5 全量 `--cr-*` 变量 + shadcn 语义映射

### Task Checklist

#### Setup
- [x] `git init` + `.gitignore`（node_modules/dist/target）；首次提交 docs 快照
- [x] `pnpm create tauri-app`（Vite + React + TS），项目名 `cundu`，包管理 pnpm
- [x] 前端依赖：`zustand`、`motion`、`@use-gesture/react`、`tailwindcss@4`（`@tailwindcss/vite`）
- [x] Rust 依赖：`tauri-nspanel 2.1.1`（与 Tauri 2.12.5 兼容，A4 ✓）、`objc2` / `objc2-app-kit` / `block2`
- [x] 将默认窗口转 NSPanel：`nonActivating`、`NSFloatingWindowLevel`、无边框透明、`canJoinAllSpaces + fullScreenAuxiliary`（2026-11-05 决议变更：全屏下保持可见可交互，FR-09 已改写）

#### Rust 窗口基座（panel.rs）
- [x] NSPanel 封装：位置 = 右缘、距顶 22% 屏高（AppKit 钳制到菜单栏下）；固定包络 420×480
- [x] 动态鼠标穿透：IDLE 态仅 `20×44` 热区响应（其余 `set_ignore_cursor_events(true)`）；EXPANDED 态按卡片实测尺寸 + 16px 缓冲带重算响应区域
- [x] 全屏共存：`canJoinAllSpaces + fullScreenAuxiliary` → 常规与全屏空间均可见、可悬停展开（FR-09 决议变更，见验证记录）；`NSWorkspaceActiveSpaceDidChangeNotification` 监听已接入（事件 `system:space-changed`）
- [x] makeKey 策略修正：**悬停展开绝不 makeKey**（防按键劫持，保零抢焦）；点击卡片 → 非激活面板自动成为 key 窗口（不激活 App），键盘捕获仅在点击后生效

#### Frontend 状态机
- [x] `src/data/seed.ts`：6 篇硬编码作品，严格 v1.3 Schema（覆盖 poem/prose + `stanza_breaks` + `annotations` + `preface`/`postscript`/`subtitle` 全字段样本）
- [x] `stores/useReaderMachine.ts`：四态 + 毫秒级计时器，状态切换严格清理定时器（防竞态泄漏）
- [x] `components/EdgeDot.tsx`：10×10 视觉墨点（本阶段纯 CSS 圆点，手绘形态 P3）+ 20×44 热区
- [x] 悬停意图判定：鼠标轨迹速度向量，过滤平行于边缘的高速移动（蓄力到期时 + 过程中双重拦截）
- [x] `components/ReadingCard.tsx` 基础版：静态 340px、宋体正文、元信息行；展开用 clip-path reveal（零 Reflow）
- [x] 16px 离场缓冲带命中检测 + GRACE_EXIT 250ms 内返回取消收起
- [x] `styles/tokens.css` 全量移植（对照 `docs/demo.html` :root）

#### 技术验证（PRD §6.2，结论已记录到文末「验证记录」）
- [x] 验证 1：单一固定包络 + 局部动态穿透方案跑通（含 tao sharingType / 坐标系失真两个坑，见验证记录）
- [x] 验证 2：架构结论已定（点击后才有键窗权限）；滚轮/选字/Cmd+C/单键捕获待人工验证
- [x] 验证 3（部分）：CanJoinAllSpaces 方案下全屏空间自动不可见（用户实测确认）；多屏 DPI 留待 P5

### Definition of Done
*代码已就绪，以下为人工验证清单（2026-11-05 会话结束状态）：*
- [x] 悬停展开/移开收起循环 50 次无状态泄漏、无边缘闪烁
- [x] 卡片展开状态下，在 VSCode 持续打字、选字、`Cmd+C`——零焦点抢占；点击卡片后单键 `P/S/F/Esc` 有日志且 `Cmd+C` 可复制（2026-11-06：单键日志已确认 ✓；打字零抢占/Cmd+C 待验）
- [x] 原生全屏 App 下微点可见、可悬停展开（2026-11-06 用户实测 VSCode 全屏 ✓；根因与修复见验证记录）
- [x] `pnpm tauri dev` 稳定运行；活动监视器待机 CPU < 1%
- [x] `git commit -m "Phase 1 complete: NSPanel 窗口基座与核心阅读闭环"`

---

## Phase 2 — 数据基座：ETL 流水线与本地 SQLite ✅ 代码完成（2026-11-06，commit 2607359）

*目标：应用从真实策展语料读取内容；每日推荐自然日轮换、三体裁均衡；首批 60 篇入库并通过全量 Zod 校验。*
*依赖：Phase 1*
*工作量：2–3 会话（含语料策展内容工作）*

### What's New
- **日志基建（本阶段首项，ETL 需要可追溯运行记录打底）**：`tauri-plugin-log` 统一 Rust+前端管线
- 真实语料替代硬编码 seed；有限队列浏览（键盘 ←/→ 切换，手势留 P4）
- 未读主推荐时微点朱砂细外圈静态提示；队尾轻量结束语
- `scripts/validate-and-build-db.ts` 六道清洗工序流水线

### Database Changes
- 建表 `works` / `user_work_state` / `daily_queue`（SQL 按 DATA.md §5 原样执行）

### IPC（Tauri commands）
- `get_today_queue()` → 今日 5 篇队列
- `get_work(id)` → 作品全文
- `get_work_state(id)` → 用户状态（本阶段只读）
- `mark_main_pick_viewed(date_key)` → 清除未读提示

### Task Checklist

#### 日志基建（2026-11-06 决议）
- [x] `Cargo.toml` + `tauri-plugin-log`，`lib.rs` 初始化：dev `Debug`/release `Info`（`cfg!(debug_assertions)` 分流，非配置文件）；目标 = LogDir 文件 + Stdout(仅 dev) + Webview；本地时区；`log_name("cundu")`
- [x] 路径约定（写死，无 UI 配置）：`app_log_dir()` = `~/Library/Logs/{bundle-id}/cundu.log`；格式用插件默认 `[时间][级别][目标] 消息`
- [x] 轮转：`KeepAll`（存档 `cundu_YYYY-MM-DD_HH-MM-SS.log`，时间戳字典序即时间序）+ `max_file_size(1MB)`；**存档上限 7 个**（插件无此选项，启动时按文件名排序清理最旧，存档含 `.log.bak` 防冲突副本，仅动 `cundu_*.log` 不动当前文件）
- [x] 第三方静音：`level_for(tao/wry/reqwest, Warn)`（ETL 引入后逐个补）
- [x] 存量收编：`panel.rs` `diag_log` → `log::info!`/`log::debug!`（key-window 翻转、space-changed 快照、re-pinned → Debug；session start/set_style_mask 失败 → Info）；删 `/tmp/cundu-diag.log` 双写；前端 `dev_log` → `attachConsole()`（保留 invoke 兼容或删除，以实际效果定）
- [x] 用户可配项：v1 零配置（设计原则，见会话决议）；「诊断模式+导出日志」挂 P7

#### ETL 流水线（scripts/）
- [x] `scripts/raw-corpus/` 目录：`poem/ prose/ story/` 子目录 + 配比 README
- [x] 首批 60 篇策展源文件（比例缩放 DATA.md §7 配比：Tier S 22 = 绝句 12 / 小令 6 / 清言 4；Tier M 22 = 律词 10 / 山水小品 8 / 现代短章 4；Tier L 16 = 叙事散文 6 / 世界短篇 5 / 志怪 5）
- [x] Zod `WorkCorpusSchema` 全量落地（DATA.md §6 原样移植：stanza_breaks 边界断言、注疏 `occurrence` 锚点断言、释义硬门禁 `min(2).max(48)`——A3 决议，以 Zod 为准）
- [x] 工序 1：五言/七言「一联一行」→「一句一行」拆分（按逗号/句号/问号切）
- [x] 工序 2：OpenCC-js + 古汉语保护词表（繁体底本为唯一信源；通假字自动标记生成待审词条）
- [x] 工序 3：剔除 `□` 残卷、剥离 `①②③` 角标与「（一作“某”）」夹注、古人眉批分离至 `postscript`
- [x] 工序 4：词牌→`title`、词题→`subtitle`、题记小序→`preface` 归一化
- [x] 工序 5：注疏浓缩至 15–48 字（硬门禁 `max(48)`）+ 独立 `phonetic` 提取（LLM 批处理 + 人工复核清单输出）
- [x] 工序 6：总字数 >3500 剔除；段首全角空格/直引号/破折号/省略号规整
- [x] `_computed` 预计算：char_count → layout_tier → target_width_px；content_hash（title+author+paragraphs 规范化哈希）
- [x] `better-sqlite3` 生成 `corner_read.db` 并复制到 `src-tauri/resources/`
- [x] 任意断言失败即 `process.exit(1)` 阻断构建；`pnpm build:db` 脚本注册

#### Rust 数据层（db.rs）
- [x] `rusqlite`（bundled）连接；启动时资源库搬运至 `app_data_dir`
- [x] 升级迁移：works 汇总 hash 变化 → 重建静态表、保留 `user_work_state`、不匹配 `saved_content_hash` 重置 scroll
- [x] 每日队列生成：`date_key` 确定性种子抽样、三体裁均衡轮换（主推荐 poem→prose→story 循环）、近 14 日不重复
- [x] 注册 4 个 IPC 命令；错误走 `Result<T, String>` 统一前端提示

#### Frontend
- [x] 移除 `seed.ts`，数据经 IPC 接入 Zustand（`invoke` 封装）
- [x] 队列状态：当前 index、`←/→` 键盘切换（手势 P4）、队尾结束语（`--cr-ink-muted`）
- [x] 未读主推荐朱砂细外圈渲染 + 阅后调用 `mark_main_pick_viewed` 清除

#### Testing
- [x] ETL 单测：工序 1 拆行（五言/七言样本）、工序 2 保护词表转换、工序 3 剥离正则
- [x] 修改系统日期模拟 3 天 → 队列轮换、不重复、体裁均衡

### Definition of Done
- [x] `pnpm build:db` 全绿，60 篇入库，0 校验错误
- [x] 日期模拟 3 天队列轮换验证通过（以注入 date_key 的 Rust 单测实现，未改系统时钟；故事池放宽路径已覆盖）
- [x] 收起再展开，主推荐未读提示状态正确流转（展开主推荐→mark_main_pick_viewed 落库→朱砂外圈消失；2026-11-06 会话内人工验证通过）
- [x] `git commit -m "Phase 2 complete: ETL 数据基座与每日推荐"`

---

## Phase 3 — 三档排印自适应与 `@looseleaf` 墨迹体系 ◐ 代码完成（2026-11-09，人工验证进行中）

> 排印调参（2026-11-09，操作者决议）：字号 15/14.5/14 → **16/16/16**；宽度 240/340/380 → **310/376/400**（包络 420→440）；联句守卫 A-min → 全档 fit-guard（S 档随宽度解锁，七绝联句 256px ≤ 净宽 260px）；诗类离散行全库零折行。

*目标：三档容器按预计算档位自适应呈现；v1.3 Schema 全字段渲染（preface/分阕/尾评/注疏）；手绘墨框视觉体系落地，展开/滚动期间零 Reflow、零随机抖动。*
*依赖：Phase 2（需真实差异语料验证三档）*
*工作量：2–3 会话*

### What's New
- Tier S 完全包裹 / Tier M 单屏优先 / Tier L `380px` 内部连续滚动
- preface 朱砂竖线小序、`stanza_breaks` 星标留白、postscript 暖纸底块、subtitle/translator 元信息
- 全区域注疏（title/preface/body）+ 手绘朱砂虚线 + 180px 深墨气泡 + 等宽注音
- `@looseleaf` 墨迹引擎（`lib/ink`）入库 + ReadingCard 双轨墨框 + PINNED 副笔触染色基础

### Task Checklist

#### 墨迹引擎（@looseleaf 集成，源码入库）
- [x] `components.json` 注册 registry：`"registries": { "@looseleaf": "https://kevintngo.github.io/looseleaf/r/{name}.json" }`（另装 scroll-area，白名单内）
- [x] `npx shadcn@latest add @looseleaf/tooltip`——组件与墨迹引擎以源码落入 `components/ui/` 与 `lib/ink/`（100 文件，非 npm 依赖）；**注意**：shadcn v4 需 tsconfig `paths`（TS6 无需 baseUrl）+ vite alias，否则源码落入字面 `@/` 目录
- [x] App 根包裹 `InkProvider`（`@/lib/ink/react`）+ `TooltipProvider delayDuration=80`
- [x] **`--ll-*` 覆写守护**：单组件安装会「总是写入」非色彩 Looseleaf Token——每次安装/重装后，必须把 DESIGN §5 调校值（seed 42 / 笔宽 1.25 / 笔压 1.25 / 曲率 1.6 / 主线不透明度 0.55）覆写回 `tokens.css`；已加快照单测防回退（`src/__tests__/ink-guard.test.ts`，10 例全绿）。映射：`--ll-stroke-fine 1.56`（=1.25×1.25，engine width=1.56/1.7 → 主墨线 1.56px/副笔触 1.06px）、`--ll-wobble 2`（曲率 1.6px = 基础 wob.amp 0.8×2）、墨色/朱砂 paint 色重定向到 `--cr-*`；`:root:root`/`html:root body` 特异性压主题块，刻意不提 `[data-density="calm"]` 特异性保留 Calm 降级；守护块同时修复主题块强加的 body 不透明背景（透明 NSPanel 必须透明）
- [x] 基于入库的 `lib/ink` 引擎编写自定义 recipes（`lib/ink/recipes/cundu-ink.ts`）：双轨矩形外框（pinned 副笔触朱砂分支）、右上折角、分割线、注疏虚线下划线、朱砂微星标、「藏書」印章、气泡内框（DESIGN §6.2 内框 opacity 0.28）
- [x] 确定性保证：同 seed 同尺寸输出位一致（快照单测 runRecipe 逐字节比对）；档位切换时同 seed 重入按新 box 重映射，严禁重新随机
- [x] SVG `<svg aria-hidden="true">` + `pointer-events: none` 绝对定位于真实 DOM 下方（引擎 InkSvg 自带；宿主元素需 `isolate` 建立层叠上下文，否则 z-index:-1 落到背景之下）

#### 排版
- [x] 三档容器组件化：按 `works.layout_tier` 映射宽/字号/行高/内边距/高度策略（`TIER_SPEC`，DESIGN §3.1 全量参数；2026-11-09 调参：16/16/16 字号 + 310/376/400 宽度，包络 440，诗类零折行）
- [x] Kevin Sans 自托管：字体文件入 `src/assets/fonts/`（含 LICENSE.md 授权说明，仓库 MIT 经 GitHub API 核验），`styles/fonts.css` 三族 @font-face（Hand/Script/Type 同源异度量），`--cr-font-hand` 生效
- [x] Auto-Hug：Tier S 高度 = 内容自然高度；Tier M 优先单屏、超限滚动；Tier L `min(440, 可用视口高)`
- [x] 展开动画前预计算并锁定行宽：220ms 动画期间宽度固定（clip-path reveal 无逐帧 Reflow）；切篇实测 metaH/bodyNat 在 layout effect paint 前完成并锁定壳高
- [x] preface：`--cr-ink-secondary` 缩进排印 + 左侧 2px 朱砂竖线
- [x] `stanza_breaks`：命中段落下方 14px 留白 + 朱砂微星标
- [x] postscript：`--cr-bg-paper-hover` 暖纸底块
- [x] 元信息行「【标题】· 副标 · 〔朝代〕作者（译者）」+ 手绘分割线（title 目标注疏锚定按 DATA 口径分发到标题/副标 span）；长文滚动时元信息静态置顶（位于滚动区外，视觉等效 sticky 且零粘性副作用）
- [x] 诗类正文居中 + 联句同行（2026-11-09 调参后全档 fit-guard，S 档七绝联句随 310px 宽解锁）：fit-guard 与分阕守卫见 `lib/typography.ts`（数据层/注疏锚定零影响）
- [x] 切篇高度自适应过渡 200ms `cubic-bezier(0.25,1,0.5,1)`（Motion height 动画；首挂载不动画；高度动画期间墨框同 seed 确定性重绘，无随机抖动）

#### 注疏
- [x] `AnnotatedText.tsx`：词组锚定（含 occurrence 第 N 次匹配、title/preface/body 三 target）+ 手绘虚线下划线（recipe 画于 span box 底部 y=h-2.5；顶部 y=2 会飘到字上方，实测教训）
- [x] 气泡：Radix Tooltip 定制——Radix Tooltip Content 天然不可聚焦、无 onOpenAutoFocus API（守则 1 的意图即零抢焦，已达成并在代码注释说明）、`collisionPadding=12`、`delayDuration=80`、max-w 180px、深墨底 + 手绘浅纸内框
- [x] 气泡头部 `--cr-font-meta` 等宽渲染「词条 · phonetic」（朱砂色），下方释义
- [x] **区域并集（实施中发现的架构缺口）**：气泡常浮出「卡片+16px 缓冲带」，鼠标移上气泡会触发 region:exit→卡片收起；气泡打开时 `expandRegionForBubble` 把可交互区扩为卡片∪气泡（复用 P2「同 kind 替换不裁决」），关闭恢复

#### 滚动
- [x] scroll-area：`@looseleaf/scroll-area`（Radix overlay，absolute 定位零布局宽度防折行重排）；平时隐形悬停/滚动时浮现（Radix hover 型）
  - **2026-11-23 修复（操作者反馈：滑块与文字重叠）**：looseleaf 原实现为 10px 轨道 absolute 叠在 Viewport 右缘上，长行末字被压。改为 flex 行布局——Viewport `flex-1` + 滑块独立 `w-[6px]` 槽位（`style position:static` 解除 Radix 强制 absolute），滑块完全移出正文列；`type="scroll"`（DESIGN：平时隐形滚动时浮现，原 hover 型悬停正文即常显）。文本列宽 = 净宽−6 与 fit-guard `usableW` 精确一致（诗类零折行前提不变）。实测（eval 几何探针）：`vp 右缘 394 = sb 左缘 394` 零重叠，滚动功能无损
  - **2026-11-24 二轮修复（操作者反馈：①滚动时正文中间出现黑色竖线；②滑块显隐时正文排版重新分配）**：
    - ② reflow 根因 = Radix `type=scroll` 状态机经 `Presence present={state!=="hidden"}` 在静止超时后**卸载滚动条元素**（探针实测 `sbMounted=true→vpW=326 / sbMounted=false→vpW=332`，`scrollH` 460→437），flex 槽位随元素消失 → 正文列宽来回变 → 折行重排。修复 = `<ScrollBar forceMount />` 元素常驻 + `data-[state=hidden]:opacity-0` 静态兑底（tw-animate `--animate-out` fill-mode 默认 none，动画播完会闪回 opacity 1，必须显式 opacity 类）；显隐仍由 data-state + animate-in/out 过渡，槽位真正永久保留 → 零重排
    - ① 黑线根因 = `scrollTrackRecipe` rest 层的 alpha 0.4 **全高轨道线**随滚动浮现于正文右缘（非滑块本身；thumb 已上一轮降为浅墨 0.45）。DESIGN §6.2 与 P2 原生基准均为「滑块」浮现，原生 overlay 滚动条无轨道线 → track rest 层改为不画线，滚动中仅剩浅墨滑块短段。定位手段：用户截图逐列暗像素分析（x=397 孤立竖线）+ 全图亮度直方图（thumb 区中位亮度 249 = 截图时刻滑块已隐，印证槽位稳定）；另排除正文文字列误检（OCR 定位文字笔画列）
- [x] 滚动实时进度按作品 ID 暂存内存（`scrollMemory` Map，P4 落 `save_scroll_progress`）

#### Testing
- [ ] 5 类样本实测：绝句(S) / 小令(S+分阕) / 律诗(M) / 《水调歌头》(M+preface+postscript+title 注疏) / 志怪短篇(L)
- [ ] DevTools Performance：220ms 展开与滚动期间零 layout thrash、零 SVG 重生成
- [ ] 悬停气泡时在外部 IDE 打字验证不抢焦

### Definition of Done
- DESIGN §7 验收清单「排版与三档自适应」「Looseleaf 墨迹确定性与零重排」两组条目全过
- [ ] `git commit -m "Phase 3 complete: 三档排印与墨迹体系"`

---

## Phase 4 — 手势、钉住、收藏与进度持久化 ◐ 代码完成（2026-11-09，人工验证进行中）

*目标：FR-04/05/06 全量落地——切篇手势零冲突、钉住可靠、收藏与滚动进度跨会话保留。*
*依赖：Phase 3*
*工作量：1–2 会话*

### What's New
- 切篇：触控板双指横滑 / 元信息区与卡片边距水平拖拽（>55px 且 |ΔX| ≥ 1.4|ΔY|）/ `←→/J/K`
- 钉住：右上角手绘折角 + `P` 键（PINNED 态副笔触染朱砂）；`Esc` 立即收起
- 收藏：`S` 键 + 朱砂「藏書」印章闪现动效
- 进度：`scroll_top_px` 实时保存 + 重开同作品自动恢复
- 微点沿边缘拖拽定位并持久化（FR-01 后半）；左右贴边镜像展开

### IPC
- `set_favorite(work_id, bool)`
- `save_scroll_progress(work_id, scroll_top_px, read_completed?)`

### Task Checklist

#### 手势（@use-gesture/react）
- [x] 元信息区/卡片边距水平拖拽：跟手阻尼 + ≤1.5deg 微倾角；达阈值滑入新篇（200ms 高度过渡）、未达回弹（把手 = 两侧 18px 边距条 + 元信息区，正文不参与）
- [x] 正文区手势隔离：正文不挂拖拽 bind，原生文本选区 100% 优先；选字期间卡片拖拽天然不触发（把手不覆盖正文）
- [x] 触控板双指横滑：wheel `deltaX` 阈值判定（与垂直滚动严格区分——垂直只滚正文；250ms 无事件视为新手势，每手势至多切一篇）
- [x] 单键捕获：展开/钉住态监听 `P/S/F/Esc/J/K/←/→`；修饰键（Cmd/Ctrl/Alt）与输入元素命中时全部放行，无输入冲突才生效
- [x] 拖拽事件流断供保护：光标拖出窗口时 region:exit 触发强制结算（甩出即切篇），残余 drag/pointerup 以 endedRef 屏蔽（L 档左边距距窗口缘仅 ~24px，必现路径）

#### 钉住与状态机补全
- [x] PINNED 态：折角点击/`P` 切换；副笔触平滑过渡为朱砂（同 seed 双帧 220ms crossfade）；GRACE_EXIT 对 PINNED 不生效
- [x] `Esc` 层级链：聚焦模式 → 退聚焦（P5 接入）→ 取消钉住 → 立即收起（PINNED/EXPANDED/GRACE_EXIT 均 collapse）
- [x] 拖拽与状态机互锁：拖拽中抑制 exit 收起与蓄力；缓冲期内按下把手视为复活；点按微点不进入拖拽模式（不破坏悬停蓄力时序）

#### 收藏与进度
- [x] `S` 收藏切换 + 手绘朱砂「藏書」印章动效（左上角闪现 0.9s 盖章后淡出；失败回滚乐观更新）
- [x] scroll 监听 debounce ~150ms → `save_scroll_progress`；展开时恢复 `scroll_top_px`（启动预取 5 篇状态 + fetch 后补恢复双保险；切篇/收起冲刷 debounce）
- [x] `saved_content_hash` 与 `works.content_hash` 不匹配 → 安全重置进度（前端恢复时校验；Rust 迁移侧已有同规则）
- [x] 滚动触底判定 `read_completed`（仅触底时传 true，Rust MAX 粘滞，回滚重读不撤销）
- [x] 微点拖拽：沿边缘上下拖拽（rAF 合并增量 nudge）→ 百分比位置持久化（`tauri-plugin-store` dot-anchor.json）；左右贴边切换（水平拖 >44px）时展开原点镜像（left/right center），卡片/热区/clip-path 全链路镜像

#### Testing
- [ ] 手势矩阵：正文拖拽选字绝不误切篇、不私自改写剪贴板（选字后 Cmd+C 内容比对）；边距拖拽、双指横滑、快捷键切篇全部顺畅
- [ ] 重启 App：收藏、滚动位置、微点位置全部保留；左缘停靠重启后镜像正确

### Definition of Done
*代码已就绪，以下为人工验证清单（2026-11-09 会话结束状态）：*
- [ ] DESIGN §7「手势零冲突」「状态与闭环」两组条目全过
- [ ] `git commit -m "Phase 4 complete: 手势/钉住/收藏/进度持久化"`

---

## Phase 5 — 系统集成：菜单、聚焦、多屏与全屏 ✅ 完成（代码 2026-11-11，人工验证通过 2026-11-16）

*目标：FR-07/08/09/10 落地——Dock 图标单击直达软件页面、视觉聚焦遮罩、多屏/全屏自动适配、首次引导。*
*依赖：Phase 4*
*工作量：2 会话*

### What's New
- Dock 图标，单击直接唤出软件页面（藏书册二级窗口）；原生菜单与菜单栏托盘均移除（2026-11-25 决议变更）；微点/卡片右键无响应（严禁 HTML ContextMenu，2026-11-11 决议变更）
- `F` 视觉聚焦模式：轻/深度暗化遮罩，100% 鼠标穿透，点击外部退出
- 多屏热插拔、DPI 切换、分辨率变化自动重算；拔除显示器回退主屏安全区
- 首次使用手势提示条；Dock 图标（2026-11-25 决议变更，原 LSUIElement 无 Dock）

### IPC
- `get_settings / set_settings`（字号/贴边/聚焦深度/手绘模式，tauri-plugin-store；P6 设置页使用）
- Dock 图标单击（`RunEvent::Reopen`）在 Rust 侧直接唤出二级窗口

### Task Checklist

#### 菜单与 Dock（menu.rs 已移除，2026-11-25）
- [x] 2026-11-25 终态：原生菜单整体移除（menu.rs 删除，含 `常用 ▸`/藏书册/历史/设置/手势说明/退出与勾选态联动）；单击 Dock 图标 → `RunEvent::Reopen` → `library_window::open_or_focus`（已开仅 show+focus 不切 Tab，未开新建收藏 Tab）；退出走系统 Dock 右键菜单；手势说明重看入口随菜单移除（首次引导仍在）
- [x] 微点/卡片右键无响应：前端 `contextmenu` 一律 `preventDefault`，抑制 WKWebView 默认上下文菜单
- [x] 字号三档实时生效（2026-11-11 操作者反馈后从 P6 提前）：WorkBody 档位 spec 派生加偏移（-1/0/+1.5）+ 标题同值；fit-guard 参数化自动回落（舒展档联句放不下→一句一行）；meta 等宽小字固定
- [x] 2026-11-25 决议变更：移除 `setActivationPolicy(Accessory)` 与托盘/`tray-icon` feature，Regular 策略显示 Dock 图标

#### 聚焦遮罩窗（focus.rs）
- [x] 独立全屏透明窗口：**纯 AppKit NSWindow（无 webview）**，轻 `10%` / 深 `18%`（DESIGN 区间中值）；恒久 `setIgnoresMouseEvents(true)`；`CanJoinAllSpaces + FullScreenAuxiliary + Stationary`
- [x] `F` 切换（前端 `F` 键 → `set_focus`）；Rust 侧 `NSEvent` 全局+本地 `LeftMouseDown` 监听，点击可交互区（卡片∪缓冲带/热区）之外自动退出聚焦
- [x] 遮罩层级 = `panel.level() - 1`（阅读 NSPanel 之下、普通窗口之上）；遮罩框 = 全部 NSScreen 帧并集

#### 多屏与全屏（panel.rs 扩展）
- [x] `NSApplicationDidChangeScreenParametersNotification`：热插拔/分辨率/DPI/Dock 显隐 → 重钉微点停靠点 + 遮罩框重算（微点拖拽中跳过，防重钉与松手 commit 互覆）
- [x] 显示器拔除 → `screens()[0]` 主屏语义天然回退；停靠钳制改用 `visibleFrame`（自动避让菜单栏与 Dock，`nudge_dot` 同步收紧）
- [x] 多 Spaces / Stage Manager：CanJoinAllSpaces + FullScreenAuxiliary（P1 已置）+ space-changed 诊断日志；场景行为留人工验证

#### 首次引导（FR-10）
- [x] 手势说明提示条（2026-11-11 UI 重构，操作者反馈原内嵌卡片底部遮挡正文）：**独立容器 GestureHint** 从浮窗底缘下方滑出（220ms），6s 后滑回收起；与卡片展开态解耦（折叠态菜单点击也直接滑出）；pointerEvents:none 零裁决影响；首次 flag 一次性；菜单「手势说明」可重看
- [x] 系统偏好「减少动态效果」→ Motion `useReducedMotion`：clip-path 揭示降级淡入、收起去 scaleX、切篇高度过渡归零、印章仅淡出（CSS 侧 index.css 已有降级块）

### 实施备注（2026-11-11）
- 偏好写路径三条（set_settings / 菜单切换 / 拖拽换边）统一经 `settings::broadcast` → `settings:changed` 事件 + 菜单勾选态刷新；停靠边唯一事实来源仍为 dot-anchor.json（Settings DTO 实时并入，不双写）
- 聚焦深度（轻/深）即时生效；字号 scale 已提前本阶段生效（见上）；Calm 模式仅持久化 + 勾选态，「生效」仍属 P6 设置页
- 冒烟实测：accessory 策略生效（无 Dock）、托盘+菜单就绪、热区展开/卡片渲染/成键链路正常；托盘菜单 UI-Scripting 不可驱动（Tauri 菜单未暴露 AXMenu），交互验证留人工
- **P4 遗留观察（非 P5 引入）**：`ignore mismatch` ERROR 高频出现（P4 存档已 532 条）——`set_ignore_cursor_events` 后 `ignoresMouseEvents()` 回读与实际行为不符（实测点击/成键正常），为 P4 诊断项的回读假象，待 P4 人工验证时一并确认

### Definition of Done
*代码已就绪，人工验证清单 2026-11-16 操作者确认全部通过：*
- [x] 聚焦遮罩：`F`/菜单开合、轻/深强度即时生效、100% 穿透（点击穿透至桌面/其他 App 可交互）、点击卡片外自动退出、卡片收起连带退聚焦、`Esc` 单次按压退聚焦+收起
- [x] 拔外接显示器后微点回主屏、坐标正确；全屏 App 下微点保持可见可展开（FR-09 决议变更 2026-11-05：不自动隐藏，本条按决议修正）；多 Spaces / Stage Manager 场景
- [x] 菜单栏菜单为原生毛玻璃 NSMenu（非 HTML）；`常用 ▸` 三组勾选态与实际状态联动（含拖拽换边后菜单同步）；微点/卡片右键无响应；无 Dock 图标
- [x] 首次展开手势提示条出现→6s 淡出；重启不再出现；菜单「手势说明」可重看；系统「减少动态效果」开启后全部动效降级为淡入淡出
- [x] `git commit -m "Phase 5 complete: 菜单/聚焦/多屏系统集成"`（代码随 P4/P5 修复提交流已入库，2026-11-16 以本条标记阶段闭环）

---

## Phase 6 — 藏书册二级面板与设置生效 ◐ 代码完成（2026-11-16，人工验证待进行）

*目标：菜单唤出「藏书册与阅读足迹」二级窗口——收藏列表、阅读进度、快捷键速查、设置四 Tab + 毫秒级本地检索；全部设置项即时生效。*
*依赖：Phase 5*
*工作量：1–2 会话*

### What's New
- `@looseleaf/dialog` 二级窗口（常规可激活窗口，允许正常焦点——不影响主微窗零抢焦）
- `@looseleaf/tabs`（朱砂运笔下划线显影）+ `@looseleaf/command`（检索栏）
- 设置 Tab：菜单「设置…」直达，承载字号/贴边/聚焦深度/手绘模式偏好
- 设置生效闭环：字号缩放动态重算布局、贴边切换、Sketch/Calm 墨迹密度

### IPC
- `list_favorites()`、`list_history()`（含进度与时间）——已实施，共用 `LibraryItemDto`（作品摘要 + user_work_state 左联，无状态行归零）
- `search_works(query)`（标题/词题/作者/朝代，120 行级 LIKE 足够毫秒响应，不引入 FTS）——已实施，空查询返回空集
- `get_settings` / `set_settings`（P5 已完成）

### Rust 接线（实施新增）
- `library_window.rs`：`open_library/history/settings` 三入口——窗口不存在则 `WebviewWindowBuilder` 创建（label `library`，普通窗口、居中、可缩放），已存在则 show+focus；`panel.rs` 仅转 `main` 为 NSPanel，库窗不受影响
- `menu.rs`：`open_*` 菜单项从 emit 占位改为直唤二级窗口
- Rust 单测 +3：favorites 过滤排序 / history 倒序 / search 四列命中与空查询（14/14 全绿）

### Task Checklist

#### 二级窗口与组件
- [x] LibraryDialog 独立 WebView 窗口（普通窗口样式、居中弹出）；仅从菜单栏菜单唤出，入口项定位对应 Tab（藏书册/历史/设置）——实施：Rust 侧 `library_window.rs` 直唤（普通可激活窗口 640×660，非 NSPanel）；目标 Tab 首次创建经 URL query（`?view=library&tab=…`）注入规避加载窗口期事件丢失，已存在则 show+focus + `library:navigate` 事件切换；`main.tsx` 按 query 双窗口路由（库窗渲染 `src/library/LibraryApp.tsx`，主微窗不受影响）
- [x] `npx shadcn@latest add @looseleaf/dialog @looseleaf/tabs @looseleaf/command @looseleaf/radio-group @looseleaf/switch`（源码入库；安装后执行 P3 的 `--ll-*` 覆写守护复核 Token）——批量安装遭网络超时中断改逐个安装；dialog/command 携带的 paper/tape 已存在文件仅增 `"use client"` 头；index.css 零 diff，守护快照 10/10 全绿；另带出 button/kbd/separator/spinner/icon/mascot 依赖组件；tsconfig target/lib 升 ES2021（spinner-ink 用 replaceAll）
- [x] Tab 激活态：预绘制下划线 `stroke-dashoffset` 运笔显影 200ms（零重排，DESIGN §6.1 原则 4）——tabs-ink recipe 自带，直接使用
- [x] 检索过滤：防抖 150ms + LIKE 查询；空态/无结果文案——`search_works` 空查询内部守卫返回空集（单测覆盖），UI 空查询回退收藏列表

#### 功能接线
- [x] 收藏 Tab：作品卡片（标题/作者/进度）点击 → 关闭弹窗并主窗展开该作品（Tauri `emit` 跨窗口事件）——`open_work_in_panel` 事件；主窗把作品插到当前游标后（不重复入队、游标指向它并展开；队列顺序完整保留，展开不误清主推荐未读提示）；历史 Tab 同链路
- [x] 历史 Tab：按 `last_opened_at` 倒序，展示阅读进度与完成态——无总高不可算百分比，以「已读完」完成态徽标 + 最近打开时间呈现
- [x] 快捷键速查 Tab：静态内容（对齐 DESIGN §4.2 表格）
- [x] 设置 Tab：字号/聚焦深度/贴边用 `radio-group`、手绘模式用 `switch`（DESIGN §6.2 白名单 +2，2026-11-11 决议）；偏好读写 `get_settings/set_settings`，与 `常用 ▸` 菜单勾选态联动——useSettings 补 `edge` 镜像 + `setEdge` action（事件驱动，不轮询）；settings:changed 全局广播三窗联动
- [x] 设置生效：~~字号 scale~~（2026-11-11 提前至 P5）、~~左右贴边即时切换~~（P4 拖拽 / P5 菜单已通）；剩余：Calm 模式（隐藏 `.ll-stroke-secondary` + `--ll-jitter-amp` 收敛 0.5）——实施：`inkMode` 接入主窗与库窗两处 `InkProvider density={calm}`，走引擎既有 `[data-density=calm]` 降级链（副笔触 recipe ctx.calm 分支 + tokens.css 曲率收敛），设置页切换即时生效且两窗同步

#### UI 规范统一（2026-11-27，操作者确认方案 v2）
- [x] **窗口壳层去割裂**：去掉 Dialog 弹窗壳/`bg-desk` 绿桌面/内嵌 ✕ → 原生窗口 `TitleBarStyle::Overlay` + `hidden_title(true)`（`library_window.rs`），`#FAF9F6` 暖纸内容区直排；标题区（h1 衬线宋体 600）+ Tab 栏吸顶（`data-tauri-drag-region`），仅内容区滚动；`capabilities/default.json` 增补 `core:window:allow-start-dragging`（`core:window:default` 不含该权限，否则拖拽区失效）
- [x] **Token 守护块扩展**（`styles/tokens.css`）：`--ll-desk/-deep/paper/paper-shade/slip/card/photo → cr 暖纸`；`--ll-marker/ink-you/focus/caret → 朱砂`；`--ll-pencil-mark → cr-ink-muted`（第三级墨，保留未激活 Tab rest→hover 加深过渡）；`--ll-input-ink → cr-ink-primary`；`--ll-hi` 刻意不映射（`::selection` 两窗共用）
- [x] **Tabs/Command/控件规范化**：`TabsList variant="line"`（激活项朱砂运笔下划线，弃用 default 变体明黄填充；源码保留不改）；搜索框 `Command sheet={false}`（无底块/投影/渐变，仅手绘双轨底线）；radio/switch/marker/focus ring 随色板映射自动归位；Tab 图标 Emoji → 手绘墨色线稿（heart/clock/command/settings）
- [x] **列表排印统一**：作品标题 `--cr-font-reading` 600 主墨、元信息/日期/字数/快捷键/设置标签 `--cr-font-meta`、「已读完」朱砂印章徽标（纯 CSS 微倾）、行间 `metaDividerRecipe alpha 0.5` 轻墨分隔线（仅列表项之间，无尾线；recipe 增可选 `alpha` 参数，默认输出与阅读卡片一致）
- [x] 守护回归：`ink-guard.test.ts` +4 断言组（色板映射 / LibraryApp line 变体与禁 Emoji·bg-desk·showCloseButton / line 变体输出无 `--ll-hi` / `Overlay`+`hidden_title`）；vitest 47/47、tsc 全绿、cargo build 通过；DESIGN §4.1/§6.2/§7 措辞回改对齐实现

### 实施备注（2026-11-16 修复）
- **首次实测发现列表区空白（数据正常但不可见）**：looseleaf `Command` root 自带 `h-full`（为 CommandDialog 全屏场景设计），在普通文档流中吃掉父容器全部高度，`flex-1` 列表容器塌缩为 0。修复 = Command 加 `h-auto shrink-0`；另修正 DialogContent 网格模板 `grid-rows-[auto_auto_1fr]→[auto_1fr]`（原三行模板只有两个子元素，Tabs 落在 auto 行拿不到弹性高度）。定位手段：库窗 webview 的 `console.error`/`debug()` 均不入日志文件（后者在副窗疑似被丢弃），最终用 Rust 侧 `win.eval()` 把实测 DOM 尺寸写入画面取证（dialogContent 600px → tabsRoot 508 → tabsContent 444 → favRoot 444 → listBox 0，flex 链完好、唯独 Command `h-full` 占满）
- dev 辅助：`CUNDU_DEV_OPEN_LIBRARY=1 pnpm tauri dev` 启动即唤出藏书册窗（免点菜单，与 AUTOEXPAND 同模式）；`list_favorites/list_history` 成功/失败路径已有 `debug()` 埋点

### Definition of Done
*代码已就绪（tsc 全绿 / vitest 42/42 / cargo test 14/14 / vite build 通过 / dev 启动冒烟无错误），以下为人工验证清单：*
- [ ] Dock 图标单击 → 藏书册窗口 → 点击作品 → 主窗展开：全链路顺畅；再次唤出切对应 Tab；Esc 关窗（2026-11-27 起无内嵌 ✕，关窗走红绿灯/Esc）
- [ ] 检索响应 < 50ms；设置改动即时反映到主微窗（字号/贴边/聚焦深度/Calm 墨迹密度，且菜单勾选态同步）
- [ ] FR-07 完整闭环；主阅读卡片仍维持 Zero-Chrome
- [ ] `git commit -m "Phase 6 complete: 藏书册二级面板"`

---

## Phase 7 — 打磨与发布 ◐ 代码与构建产物完成（2026-11-27，人工验收待进行）

*目标：性能与可访问性终检；DMG 打包发布。*
*依赖：Phase 6（语料内容工作可与 P4–P6 并行推进）*
*工作量：1–2 会话（代码）+ 语料内容并行轨道*

### What's New
- Retina 渲染校准、待机资源终检、应用图标、DMG 分发包

### Task Checklist

#### 打磨
- [x] 墨迹细节终调（2026-11-27）：未读朱砂外圈升级手绘墨迹椭圆环（`unreadRingRecipe` 同 seed 确定性，box-shadow 纯 CSS 圆环退役；蓄力/拖拽蓄势 120ms 淡出）；印章动效曲线改分段缓动（按压 easeOut → 停留 linear → 淡出 easeInOut，0.16s 按压段更脆）；折角手感补 whileHover 微升 + whileTap 下翻（纯 transform 零重排，Reduced Motion 退化为原 opacity 渐显）——形态/手感观感随人工验收复核
- [x] 性能 profile（release 实测）：待机 CPU ≈ 0.6%（20s cputime 采样）< 1% ✓；主进程 RSS 64.6MB < 80MB ✓（WebKit XPC 服务 GPU 31MB / WebContent 65MB / Networking 12MB 另计，Activity Monitor 口径为独立条目）；展开动画 60fps 留人工观感确认
- [x] Reduced Motion / Retina / 字号缩放三重可访问性终检（代码级，PRD §6.1）：Reduced Motion = index.css 全局降级块（transition/animation 0.01ms + 引擎 knobs 归零）+ 组件级 useReducedMotion 门控双重覆盖；Retina = 墨迹矢量 SVG 按 device pixel 光栅化 + 文本 WKWebView 原生渲染（P1 已定 NSScreen 直读口径）；字号缩放 P5 已实现——观感确认留人工

#### 发布
- [x] 应用图标（2026-11-25 commit 3223ac3）+ 版本号 0.1.0 → 1.0.0（tauri.conf.json / Cargo.toml / package.json 三处）+ bundle 配置补 `macOS.signingIdentity: "-"`（A6 ad-hoc 固化进打包链路，DMG 内含签名）
- [x] `pnpm tauri build` → `cundu_1.0.0_aarch64.dmg`（3.52MB）+ `cundu.app`（6.85MB）；ad-hoc 签名（DMG 内 app `codesign --verify --deep --strict` 通过；`spctl` 拒绝为 A6 预期，Gatekeeper 首启「右键→打开」指引见 README）
- [x] DESIGN §7 统一验收清单状态归档（design.md §7.1：✅ 已验证 / ◐ 待人工 / ※ 决议取代措辞）；README（特性/手势/安装/Gatekeeper 指引；产品截图留 TODO 占位——截图会话期间屏幕锁定，待操作者解锁后补拍至 docs/images/）
- [x] GitHub Actions CI（2026-12-07）：push 到 main 自动编译 macOS Universal DMG → 滚动 release tag `latest`（README 下载链接改固定地址）；Windows 未包含——`objc2`/`tauri-nspanel` 等 macOS 专属依赖未按 target 门控，`cargo check --target x86_64-pc-windows-msvc` 直接编译失败，需先做窗口层移植
- [x] 最终 `git commit -m "Phase 7 complete: v1.0 发布"`

### Definition of Done
*代码与构建产物就绪；人工验收清单（操作者）：*
- [ ] DESIGN §7 全部条目通过（状态基线见 design.md §7.1 归档表）
- [ ] 干净 macOS 环境安装 DMG 并完整走通核心旅程（悬停→读→收藏→进度恢复→钉住→聚焦）
- [x] 语料全量 0 校验错误（61 篇 `pnpm build:db` 全绿：works=61，S 22 / M 19 / L 20；※ 语料 60→120 扩编经操作者决议移除，DoD 口径改为现状 61 篇）

---

## Phase 8 — 合集与自存文字 ◐ 代码完成（2026-11-30，人工验证待进行）

*目标：藏书册新增「合集」页——五个系统合集 + 用户自建合集 CRUD + 纯文本粘贴自有读物，点击条目在主窗展开阅读；自有内容纯本地、不进推荐流。*
*依赖：Phase 6（二级窗口）+ Phase 7（发布基线）*
*工作量：1–2 会话（change `add-collections`）*

### What's New
- 合集 Tab（取代原收藏 Tab，Tab 序 `collections | history | shortcuts | settings`）；收藏以「系统合集之一」形态保留（零迁移）
- 系统合集固定序：诗 / 文 / 故事 / 收藏 / 我的（计算视图，不落表）
- 用户自建合集：新建 / 改名 / 删除 / 加条目 / 移条目
- 自存文字（`user_docs`）：粘贴或输入纯文本，`title`/`author` 必填，按空行拆段，档位自动识别 + 软提示；粘贴路径无注疏/无底本信息（注疏/旁文/底本仅由导入路径带入，见 Phase 9）
- 三张用户侧表：`user_docs` / `collections` / `collection_items`（`init()` 幂等建表，永不进随包库与推荐流）
- **历史记录补强（2026-11-30 追加）**：记录时机由「滚动过」改为「打开过」（Tier S 短诗与未滚动作品原永不入历史），历史页合并策展作品与自存文字，重复打开刷新时间；**「已读完」三档判据**：Tier S 打开即置 / 正文一屏放得下的 M/L 打开即置（如 86 字《江城子》原永不命中）/ 需滚动的 M/L 读到触底（`MAX` 粘滞不回退）；历史 Tab 回前台自动重拉

### IPC
- `list_collections` / `create_collection(name)` / `rename_collection(id,name)` / `delete_collection(id)` / `list_collection_items(id)`
- `add_to_collection(id,item_kind,item_id)` / `remove_from_collection(id,item_kind,item_id)`
- `create_user_doc(title,author,text)` / `delete_user_doc(id)` / `get_user_doc(id)` / `list_user_docs`
- （事件）`open_user_doc_in_panel`（与 `open_work_in_panel` 平行）
- `mark_item_opened(item_kind,item_id)`（打开即记录，works / user_doc 两类）；`list_history` 改由 collections.rs 提供（works ∪ user_docs）
- 新 capability `library-close`（仅授 library 窗 `core:window:allow-close`，修 P6 遗留：点击条目后关窗缺权限）

### Task Checklist

#### 数据层与 IPC（`src-tauri/src/collections.rs`）
- [x] 三表 DDL 常量 + `ensure_schema()`，由 `db::init()` 在 copy/attach + migrate 之后幂等执行（D7/D10：DDL 与 handler 收敛到独立模块，`db.rs` 仅保留 init 流程）
- [x] 档位工具 `char_count_of` / `layout_tier_of`（阈值与 ETL 同源，单测锁定 59/60/300/301）
- [x] `gen_id("ud"/"col")` 时间戳 + 进程内序号，单测批量 10k 无碰撞
- [x] 合集 CRUD（系统 5 合集单次聚合计数，用户合集 `LEFT JOIN` 免 N+1）
- [x] 条目增删（事务内校验目标存在、`position=max+1`、重复添加幂等；`work` + `user_doc` 多态）
- [x] 自存文字四命令（空行拆段、档位落库、`delete` 级联清成员关系、200k 字硬上限）
- [x] 全部 handler 注册进 `lib.rs` `generate_handler!`

#### 前端合集 Tab（`src/library/LibraryApp.tsx`）
- [x] 「合集」Tab 取代收藏 Tab；原检索条随 Tab 合并上移至合集页顶层（保留 `search_works` 能力，空查询回退合集列表）
- [x] 合集列表：系统固定序 + 「我的合集」（`created_at` 倒序，新建置顶）+ 新建入口
- [x] 合集详情：条目按 `position` 升序；自建合集可加策展作品 / 自存文字、可移除；收藏合集移除 = 取消收藏
- [x] 粘贴表单：必填校验、软提示「当前 N 字 → 档位 X」、超 200k 字拒绍提交、提交中 loading 态
- [x] 删除二次确认：删自建合集（提示条目留存）与删自存文字

#### 主窗阅读链路
- [x] `App.tsx` 监听 `open_user_doc_in_panel` → `get_user_doc` → 映射成 `Work`（`category="prose"` 左对齐、`annotations=[]`、`_computed` 取自预计算、阅读时长同 ETL 口径）→ 入队并展开
- [x] `src/types/work.ts` 新增 `UserDocDto` / `UserDocSummaryDto` / `CollectionDto` / `CollectionItemDto`
- [x] 自存文字不落 `user_work_state`：`S` 键与 `save_scroll_progress` 对 `ud_` 前缀跳过（收藏＝策展 works 子集）
- [x] 历史记录补强：`user_docs` 补 `last_opened_at`（幂等 `ALTER`）；`mark_item_opened` 在「该篇进入 EXPANDED/PINNED」时调用一次（不再依赖滚动事件）；`list_history` 合并两类条目，历史页复用 `ItemRow`（自存文字标「自存」）
- [x] 「已读完」判定：Tier S 打开即读完（`read_completed=MAX(现值,1)`）；M/L 档正文一屏放得下（`bodyNat ≤ avail`）时打开即读完，需滚动的仍按触底；自存文字按 `layout_tier='S'` 派生；历史 Tab 回前台重拉

#### 测试与回归
- [x] `cargo test` 30/30（新增：档位边界 / id 唯一 / 拆段 / 合集 CRUD / 删除保留条目 / 多态条目 / 系统合集解析 / 级联删除 / 输入边界 / 打开即记录与刷新 / 两类历史混排 / 删文字后历史移除 / 旧库补列 / S 档打开即读完 / M-L 不置完成态）
- [x] `pnpm test` 47/47 + `tsc --noEmit` 全绿 + `vite build` / `cargo build` 通过
- [x] 升级路径实测：既有安装 db（仅 3 表）启动后补建 3 张用户表，`works`/`user_work_state` 不丢
- [ ] 人工验证（操作者）：新建合集 → 加作品 → 粘贴自存文字 → 从合集点击两类条目均主窗展开 → 删自存文字/删合集后条目留存；`daily_queue` 不含自存文字；历史页记录短诗与自存文字且重复打开刷新时间

### Definition of Done
- [x] 代码就绪：`cargo test` 30/30 / `pnpm test` 47/47 / `tsc` 全绿 / `vite build` 通过
- [x] 文档回改：`docs/prd.md`（Non-Goal 回撤为「仅支持纯文本粘贴/输入」）、`docs/data.md` §5.1（三张新表契约）、本文件 Phase 8
- [ ] 操作者人工验收（见上）；完毕后归档 change：`openspec archive add-collections`
- [x] `git commit -m "feat(P8): 合集与自存文字——系统合集 + 自建合集 + 纯文本自有读物"`（commit `0c95f8d`；历史记录补强 `250da65` + `579ffc4` + `11a6f0c`）

---

## Phase 9 — 自存文字导入（JSON + 注疏/旁文/底本）◐ 代码完成（2026-12-01，人工验证待进行）

*目标：把网页文章或文本文档导入为自存文字，带注疏气泡、小序、尾评、底本信息；抓取与注疏生成在 Claude 侧由 `cundu-import` skill 完成，App 只负责导入 JSON 与渲染。*
*依赖：Phase 8（合集与自存文字）*
*工作量：1–2 会话（change `add-user-doc-import`）*

### What's New
- 「我的 → 导入文件」：`tauri-plugin-dialog` 文件选择器（默认目录 `~/Documents/藏书册导入/`，**可多选**）→ 逐篇 `import_user_doc(path)`，某篇失败不影响其余篇，导入结束汇总「成功 N 篇 / 失败 M 篇：文件名＋原因」（不做导入去重）；落库成功的源 JSON 自动删除，失败篇目保留供修正重导
- `user_docs` 扩展 10 列：`subtitle` / `era_or_period` / `translator` / `category` / `preface` / `postscript` / `stanza_breaks_json` / `annotations_json` / `source_type` / `source_reference`（`ensure_schema` 幂等补列，旧行 NULL）
- Rust 侧导入校验：必填与边界（标题 200 / 作者 100 / 正文 200k 字 / category 枚举）+ 注疏锚定（`explanation` 2–48 字、`term` 非空且非重叠出现次数 ≥ `occurrence`、`paragraph_index` 与 `stanza_breaks` 边界）+ 分阕边界；任一失败整单拒绝
- 导入内容在主窗渲染：注疏气泡 / 小序 / 尾评 / 底本小字（`userDocToWork` 透传 + NULL 回落默认，旧粘贴文字渲染不变）；列表与摘要 category 由硬编码 `prose` 改 `COALESCE(category,'prose')`
- `ReadingCard` 卡片底部新增 `source_reference` 展示位（策展作品一并受益）
- 新 skill `.claude/skills/cundu-import`：URL/文档 → 抓取 → 元信息与正文 → 旁文 → 注疏（15–48 字锚定）→ 自校验脚本 → 写 `~/Documents/藏书册导入/<slug>.json`

### IPC / 权限
- `import_user_doc(path)`（读文件 + 解析 + 校验 + 落库，四类日志点）
- 新 capability `dialog-open`（仅授 library 窗 `dialog:allow-open`；主微窗零新增权限）；`lib.rs` 注册 `tauri_plugin_dialog::init()`

### Task Checklist

#### 数据层与 IPC（`src-tauri/src/collections.rs`）
- [x] `user_docs` 幂等补 10 列 + `UserDocDto`/`UserDocSummaryDto` 字段镜像；`get_user_doc` 返回扩展字段（旧行 NULL）
- [x] `import_user_doc(path)`：读 → 解析 → 校验 → 计算档位/宽度 → 落库；read/parse/reject/success 四类日志点
- [x] 列表与摘要 category `COALESCE(category,'prose')` 透传（「我的」与自建合集两条查询）
- [x] `lib.rs` 注册 `import_user_doc` 与 `tauri_plugin_dialog::init()`；新 capability `dialog.json`

#### 前端渲染与导入 UI
- [x] `src/types/work.ts` 扩展 `UserDocDto`；`UserDocSummaryDto` 补 `category`
- [x] `App.tsx` `userDocToWork` 改透传 + NULL 回落默认
- [x] `ReadingCard` 底部 `source_reference` 小字展示位
- [x] `LibraryApp` 「我的」新增「导入文件」按钮（`open()` 多选 → 逐篇 `invoke` → 刷新；取消静默 no-op；读取中禁点「导入中…」；失败汇总展示）

#### Skill 与仓库卫生
- [x] `.claude/skills/cundu-import/SKILL.md`（契约 + 自校验脚本，脚本已用样例正/负例验证）
- [ ] 用一篇真实 URL 跑通 skill 并产出契约 JSON（本机直连不可用，需操作者提供代理）
- [ ] App 导入 skill 产出的 JSON 冒烟（注疏气泡 / 小序 / 尾评 / 底本）
- [x] `.gitignore` 忽略 `.claude/*` 仅留新 skill；`git rm --cached` 既有 `.claude` 跟踪、删 `corpus-ingest`

#### 测试与文档
- [x] `cargo test` 36/36（新增 6 个导入用例：扩展字段落库与透传 / category 回落 / 锚定失败与释义越界与段索引越界与 term 空 / 必填与超长与枚举与分阕边界与 200k 上限 / 仅必填缺省 / 文件读取与读取失败）
- [x] `tsc --noEmit` 全绿 + `vite build` / `cargo build` 通过
- [x] 文档回改：`docs/prd.md`（回撤「不支持网页剪藏」）、`docs/data.md` §5.1/§5.2（`user_docs` 扩展列 + 导入契约）、本文件 Phase 9 与 §0/§5/§6
- [ ] 人工验证（操作者）：导入含注疏/旁文/底本的 JSON → 主窗悬停气泡与旁文展示 → 删自存文字级联清理 → 旧粘贴文字渲染不变 → `daily_queue` 不含导入内容

### Definition of Done
- [x] 代码就绪：`cargo test` / `tsc` / `vite build` / `cargo build` 全绿
- [ ] 真实 URL 跑通 skill + App 导入冒烟（见上，需网络与 GUI）
- [ ] 操作者人工验收；归档顺序：先 `openspec archive add-collections`（其 delta 同步出 `collections` 主 spec），再归档本 change（其 delta 以 MODIFIED 覆盖「自存文字无注疏/无底本」口径）
- [x] `git commit -m "feat(P9): 自存文字导入——JSON 契约 + 注疏/旁文/底本渲染 + cundu-import skill"`（commit `e42da48`）

---

## Phase 10 — 「我的」文字归入自定义合集（入口 + 搜索 + 上次沿用）◐ 代码完成（2026-12-01，人工验证待进行）

*目标：自存文字不再只能从「合集 → 添加现有作品」反向加入，改为在「我的」就近归入；一文可属多合集（`collection_items` 主键 `(collection_id,item_kind,item_id)` 天然多对多），「我的」仍是全部自存文字的计算视图，不做「搬走/隐藏」。*
*依赖：Phase 8（`add_to_collection` 已支持 `user_doc`）*
*工作量：0.5 会话（纯前端，无 schema、无 IPC 变更）*

### What's New
- 「我的」列表顶部新增**搜索框**（按标题/作者过滤自存文字）；「选择」进入多选模式 → 勾选 → 「全选/取消全选」+「归入合集 (N)」批量（全选作用于当前搜索可见条目）
- 「我的」每行新增「加入合集」→ 打开归入选择器（只列自建合集，多选、**就地新建合集并选中**，已含全部所选文字的合集标「已归入」并默认勾选）
- **导入完成后自动弹出归入选择器**（一次把多篇落进同一合集，省去逐篇点击）
- 默认沿用上次归入的合集集合（`localStorage: cundu:shelf:last`），用户每次仍可改；一篇可同时归入多个合集
- 归入实现复用 `add_to_collection`：重复为 no-op、失败逐条汇总不中断、成功后刷新列表

### IPC / 权限
- 无新增 IPC（复用 `list_collections` / `list_collection_items` / `create_collection` / `add_to_collection`）

### Task Checklist
- [x] `ShelfPicker` 选择器组件（多选 / 新建 / 已归入标记 / 上次沿用；不搜合集名）
- [x] 「我的」文字搜索（标题/作者）+ 「选择」多选批量归入
- [x] 「我的」行内「加入合集」入口 + 导入完成后自动弹出
- [x] 归入执行：`docIds × collectionIds` 逐对 `add_to_collection`，写 `lastShelf`
- [x] `pnpm build`（含 `tsc`）/ `pnpm test` 47/47 通过
- [ ] 人工验证（操作者）：导入多篇 → 弹选择器 → 新建「兰道尔·门罗」→ 归入 → 合集内可见且「我的」仍在 → 再次归入默认勾选上次合集

### Definition of Done
- [x] 代码就绪：`tsc --noEmit` / `vite build` / `pnpm test` 全绿
- [ ] 操作者人工验收
- [ ] 未建 OpenSpec change（纯前端入口，无契约/schema 变更）；若后续加「批量多选已存文字」或「导入 JSON 指定合集」再补 change

---

## 5. 明确不做（v1，防范围蔓延）

- 实时协同/多用户/云同步 —— 本地优先是产品原则
- AI 解读/问答、TTS 朗读 —— P2 之后另行立项
- 网页剪藏在 App 内不做（抓取与注疏由 Claude 侧 `cundu-import` skill 完成，App 只导入 JSON，见 Phase 9）；EPUB/PDF 通用导入 —— 与「策展级合规语料」定位冲突
- 打卡/签到/积分/阅读时长统计 —— 违背「Respectful Exit」
- 无限信息流/自动连播 —— 有限队列即终点
- Windows/Linux 移植 —— macOS（WKWebView + NSPanel）优先，架构预留但不实现
- 键盘/活动窗口监控 —— 隐私红线
- 合集只做「归类」不做「搬走」：「我的」恒为全部自存文字的计算视图，不做从「我的」隐藏/移出的独立归属（一文可属多合集，见 Phase 10）

## 6. IPC Surface Map（全量）

| 命令 | 阶段 | 写/读 | 用途 |
|---|---|---|---|
| `get_today_queue()` | P2 | 读 | 今日推荐队列（5 篇） |
| `get_work(id)` | P2 | 读 | 作品全文 |
| `get_work_state(id)` | P2 | 读 | 收藏/进度状态 |
| `mark_main_pick_viewed(date_key)` | P2 | 写 | 清除未读提示 |
| `set_favorite(work_id, bool)` | P4 | 写 | 收藏切换 |
| `save_scroll_progress(work_id, scroll_top_px, completed?)` | P4 | 写 | 进度保存 |
| `get_settings` / `set_settings` | P5 | 读写 | 偏好持久化（`常用 ▸` 切换与设置页共用） |
| `list_favorites()` / `list_history()` | P6 | 读 | 藏书册列表 |
| `search_works(query)` | P6 | 读 | 本地检索 |
| `list_collections()` | P8 | 读 | 系统 5 合集（含计数）+ 用户合集 |
| `create_collection(name)` / `rename_collection(id,name)` / `delete_collection(id)` | P8 | 写 | 自建合集 CRUD |
| `list_collection_items(id)` | P8 | 读 | 合集条目（系统合集按查询解析） |
| `add_to_collection(id,item_kind,item_id)` / `remove_from_collection(...)` | P8 | 写 | 合集条目增删（多态引用） |
| `save_user_doc_progress(id, scroll_top_px, read_completed?)` / `get_user_doc_state(id)` | P8 | 写/读 | 自存文字进度与完成态（滚动覆盖写，完成态 MAX 粘滞） |
| `create_user_doc(title,author,text)` / `delete_user_doc(id)` / `get_user_doc(id)` / `list_user_docs()` | P8 | 读写 | 自存纯文本（拆段/档位/级联删除） |
| `import_user_doc(path)` | P9 | 写 | 导入 JSON 为自存文字（Rust 读文件/解析/注疏锚定校验/落库） |
| （事件）`open_work_in_panel` | P6 | emit | 弹窗 → 主窗展开 |
| （事件）`open_user_doc_in_panel` | P8 | emit | 合集 → 主窗展开自存文字 |
| （事件）fullscreen-changed / monitor-changed | P1/P5 | emit | 系统环境感知 |

## 7. 假设与待决问题

### 已决议（操作者确认，2026-11-05）

- **A1 `@looseleaf` = `kevintngo/looseleaf`（已核验）**：React + Tailwind v4 + Radix 手绘组件库，以 **shadcn registry** 分发（非 npm 包）。安装方式：`components.json` 注册 `"@looseleaf": "https://kevintngo.github.io/looseleaf/r/{name}.json"` 后 `npx shadcn@latest add @looseleaf/<component>`；组件与墨迹引擎（`lib/ink/`，含 `InkProvider`）以**源码落入仓库**，无运行时依赖。**策略：仅按 DESIGN §6.2 白名单单组件安装（保留自有 `--cr-*` 色彩 Token）；严禁整体安装 `@looseleaf/looseleaf`（会覆写全部色彩 Token）**。注意：单组件安装时非色彩 `--ll-*` Token 总会被重写，安装后须按 DESIGN §5 调校值覆写（已列入 P3/P6 任务）。
- **A2 Kevin Sans 随 Looseleaf 主题分发**：官方手工加载入口 `https://kevintngo.github.io/looseleaf/fonts/kevin-sans.css`；本地离线 App 必须自托管字体文件（P3 任务），并核对源仓库字体授权。
- **A3 释义字数门禁 = `max(48)`**：以 DATA.md Zod 契约为准（硬门禁 `min(2).max(48)`）；PRD/DESIGN/DATA 行文上限已同步为 48，15 字为策展指引下限。
- **A6 发布签名 = ad-hoc**：不做 Developer ID 签名与公证；README 写明 Gatekeeper 首启「右键→打开」。
- **A8 菜单交互 = 菜单栏菜单 + 设置页（操作者确认，2026-11-11）**：微点/卡片不提供右键菜单（右键无响应，抑制 WKWebView 默认上下文菜单）；设置入口收敛为菜单栏图标菜单——`常用 ▸` 快捷切换子菜单（字号三档、左右贴边、聚焦开关）+ 打开藏书册/历史/设置…/手势说明/退出，点击「设置…」直接打开 P6 二级窗口设置 Tab（如同普通桌面 App）。已回改 PRD FR-07、DESIGN §4/§5/§6/§7 与本图 P5/P6。
- **A8-2 Dock 图标单击直达软件页面（操作者指令，2026-11-25，推翻 A8 的托盘方案）**：应用以 Regular 策略显示 Dock 图标，无菜单栏托盘、无原生弹出菜单；左键单击 Dock 图标直接唤出软件页面（`RunEvent::Reopen` → 藏书册二级窗口，已开仅聚焦不切 Tab）；原生菜单整体移除（menu.rs 删除），字号/贴边/聚焦收归设置页 Tab，退出走系统 Dock 右键菜单，手势说明重看入口随之移除。已回改 PRD FR-07 与本图 §2/P5。人工验证待操作者进行。

### 待决（执行到对应阶段前确认）

- **A4 `tauri-nspanel` v2 兼容性**：P1 第一个任务即验证其与当前 Tauri v2 版本兼容；不可用则降级方案为 `objc2-app-kit` 直接封装 NSPanel（PRD §6.2 验证项 1 本就要求对比验证）。
- **A5 LLM 注疏浓缩流程**（ETL 工序 5）：批处理脚本调用的模型/密钥由操作者提供，人工复核清单输出后确认入库。P2 执行前确认可用性。
- **A7 队列长度 = 每日 5 篇**：按 DATA.md `daily_queue` 注释（`0` 主推荐 + `1~4` 后续）执行。

## 8. 验证记录（技术尖峰结论）

### Phase 1（2026-11-05）

- **验证 1（窗口架构）**：采用**单一固定包络方案**（双窗口方案未采用）。实现中排除了三个坑：
  1. tao 创建窗口时默认 `setSharingType(None)`——窗口被排除在屏幕捕获之外（截屏工具不可见但肉眼可见）；已恢复为 `ReadOnly`，P7 若需防截屏可再加回。
  2. **tauri `Monitor.size()/scale_factor()` 在本机报告失真**（报 2560×1664 @2x，Cocoa 真实 1470×956 点 @2x，backing scale 非整数缩放模式）；窗口定位必须直接读 `NSScreen.frame()` + `setFrameOrigin`，且 tao 首次上屏后会重排位置——需 300ms 后在主线程重钉停靠点。P5 多屏适配时同样禁用 tauri Monitor 数据。
  3. AppKit 会把面板顶部自动钳制到菜单栏下方（origin y ≥ 菜单栏高）——天然安全区避让，符合 PRD 预期。22% 停靠比在 956pt 高的屏幕上被包络高度（480pt）钳制，微点实际落在 ~29%，P5 安全区重算时统一处理。
  - 区域裁决架构：全局+本地 NSEvent 鼠标监听（App 未激活时全局监听送达，激活时本地兑底）→ 矩形命中检测 → `set_ignore_cursor_events` 翻转 → `region:enter/exit` 事件驱动前端状态机。IPC 循环实测正确（estimate→DOM 实测→refresh→collapse），实测卡片 340×163 @ (64,158.5) 符合 Tier M 规格。
  - **待人工验证**：长时间循环帧率/闪烁表现（DoD 50 次循环）。
- **验证 2（事件优先级）**：**设计决策变更**——悬停展开**绝不 makeKey**：若展开即抢键，用户在 IDE 打字会被面板劫持，直接违反零抢焦 DoD。替代策略：非激活 NSPanel 点击即成为 key 窗口（不激活 App），键盘能力（`P/S/F/Esc/J/K`、选字后 `Cmd+C`）仅在点击卡片后生效。
  - **人工验证发现问题（待修）**：点击卡片后按 `P/S/F` 终端无日志。已加双通道诊断：Rust 侧 `key-window -> YES/NO` 翻转日志 + 前端 keydown 经 `dev_log` 命令桥接终端/`/tmp/cundu-diag.log`（原 `console.log` 仅进 WebKit inspector，终端不可见——验证方法本身有误）。待重启 dev 复测定位：面板未成为 key 窗口 → 修点击成键链路；成键但无 keydown → 修 webview first responder。
- **验证 3（系统环境感知）**：collectionBehavior 最初仅 `CanJoinAllSpaces`（不加 FullScreenAuxiliary）→ 全屏空间下面板自动不可见。**2026-11-05 决议变更**：操作者要求全屏下微点也可见、可悬停展开 → 已加 `FullScreenAuxiliary`（PRD FR-09 / DESIGN 同步改写）。`NSWorkspaceActiveSpaceDidChangeNotification` → `system:space-changed` 事件已接入。多屏/DPI/Stage Manager 留待 P5。
- **全屏不可见问题修复（2026-11-06，用户已实测通过）**：
  - 现象：`FullScreenAuxiliary` 行为位已生效（运行时回读 257 = CanJoinAllSpaces|FullScreenAuxiliary）且未被覆写，但全屏空间下 CGWindowList 无 cundu、肉眼不可见。
  - 定位方法（未盲猜）：读 tauri-nspanel/tao 源码排除静态嫌疑（crate 正确 OR 位、tao 仅在创建时清位，均在我们的设置之前）+ 双通道运行时探针（面板自报 space-changed 快照 + Swift `CGWindowListCopyWindowInfo` WindowServer 视角）+ 自驱空间切换复现（osascript 辅助功能权限可用）。
  - **根因**：tao 创建的是普通 borderless `NSWindow`（styleMask 32772，无 `NonactivatingPanel`）；tauri-nspanel 的 `to_panel` 仅 `object_setClass` 不改 styleMask。**行为位正确但窗口类型不对时，WindowServer 不会把窗口加入全屏空间**。
  - 修复：`panel.set_style_mask(Borderless | NonactivatingPanel)`（其内部会同步 WindowServer 的 activation-prevention 标记；直发分发无审核顾虑，若未来上 MAS 需审计 `_setPreventsActivation` 私有 selector）。
  - 附带发现：①tao 初始 collectionBehavior=0（空间行为完全由我们设置）；②`isOnActiveSpace` 对 CanJoinAllSpaces 窗口不可作判据（新 mask 下报 true/false 均出现过）；③新 mask 下 `key-window -> true` 翻转正常，点击成键链路完好；④微信会拦截 ctrl+→/←，自动化测试前需先激活 Finder。
- **开发辅助**：`CUNDU_DEV_AUTOEXPAND=1 pnpm tauri dev` 启用 3s 展开/3s 收起循环（供肉眼验证与截屏，不影响正常模式）。

### Phase 2（2026-11-06）

- **日志基建**：`tauri-plugin-log 2.10.1`（crates.io 无 v6，v3 为 Tauri v3 alpha——版本判断纠正）。文件 `~/Library/Logs/com.cundu.app/cundu.log` + Webview + Stdout(dev)，`log_name` 经 `TargetKind::LogDir { file_name: "cundu" }` 实现；轮转 KeepAll + 1MB + 启动清理 7 存档上限（含 `.log.bak`）；第三方静音注意 wry 运行时目标名为 `tauri_runtime_wry`。`panel.rs` `diag_log`/`dev_log` 已收编为 `log::` 宏 + 前端 `@tauri-apps/plugin-log debug()`，`/tmp/cundu-diag.log` 双写已删。
- **语料策展（选择 1：开源仓库克隆处理）**：sparse clone `chinese-poetry/chinese-poetry`（唐诗三百首繁体底本，16 篇）+ zh/en/de/ru/ja 维基文库与 Project Gutenberg（44 篇），全部底本可溯源、无现代今注今译。策展辅助脚本位于 /tmp（一次性，未入库），raw 语料以 `scripts/raw-corpus/` 为唯一事实来源（README 含格式/规则/偏差）。
- **五个策展偏差（已记录 raw-corpus/README.md）**：①五律按含标点判据归 S，律诗仅取七律；②现代短章仅《狗的驳诘》落 M，立论/墓碣文/腊叶按判据为 L（M 实 19/L 实 19 vs 计划 22/22/16）；③河中石兽 266 字归 M，志怪 L 换为阅微草堂笔记卷十六「狐友」（405 字，选本拟题）；④聊斋卷页为注本扫描，清人评点（何评/冯评/方评）整体剔除，异史氏曰保留；⑤幽梦影评点限取前两条（S 档 60 字门禁）。
- **工序 2 实测沉淀的异体字表**（OpenCC 未收录，VARIANT_FIX 处理）：偸螘懮逕吿囘眞篛顚清懮著（著→着仅限本语料语境，遇「著作」义需语境级保护）等；锚点断言在全量校验中实测拦下 30 处工序 1 拆行后的索引错位——Zod 契约真实生效。
- **每日队列**：确定性种子 = FNV-1a(date_key) → LCG；主推荐体裁 = 纪元日 % 3 循环（相位锚点任意，顺序固定 poem→prose→story）；排除窗口锚定 date_key 而非实时时钟（设备离线多日后历史稀疏，行为可解释）。**14 日不重复的数学边界**：60 篇 × 5 篇/日 = 12 天一轮，严格 14 日不重复不可能成立——story 池（10 篇）第 6~7 天必然排空；放宽为两档（先避开近 2 日，再仅避开今日），poem/prose 池在 12 日窗口内实测不重复（Rust 单测验证 3/12 天注入日期，未改系统时钟）。
- **IPC DTO**：`get_today_queue` 返回 `date_key`，前端 `mark_main_pick_viewed` 回传同一值，避免前端自猜本地日期造成时区口径分歧。
- **冒烟验证（dev 实测）**：首次启动搬运日志 `数据库已搬运至 ~/Library/Application Support/com.cundu.app/corner_read.db`；今日队列生成正确（主推荐 poem、三体裁齐备、5 篇不重复、简体正确）。

### P2 收尾修复（2026-11-06，切篇链路与滚动条）

用户实测发现切篇异常，经 Rust evaluate 翻转/set_region 矩形 trace + 前端 machine 打点（debug 级，release 构建自动过滤，保留供 P3 继续使用）定位，共修五处 + 一处功能缺失：

1. **AnimatePresence 切篇堆叠**：新旧卡同容器纵向堆叠撑高容器 → 实测矩形偏移。改为退场卡 absolute 包壳同位重叠（后经持久壳重构自然消除）。
2. **set_region 同 kind 替换误判**：切篇估算矩形推送后立即用静止鼠标裁决 → 误发 exit。改为同 kind 替换不裁决（跨 kind 仍立即裁决），矩形更新不是事件源、光标位置变化才是。
3. **END_CARD 未走 inflate 缓冲**：裸矩形右缘 404 盖不住微点（x≈405~415）→ 结尾页展开即收。
4. **共享 cardRef 竞态**：卡片退出后 ref 卡死在 scaleX(0) 隐形残留实例上，实测矩形退化为右缘 32px 细条 → 鼠标恒在区域外。改为每卡私有 ref 自测自推，随后进一步重构为**持久壳 + 内容换页**（切篇不再退出/重挂卡片）。
5. **复活 opacity 陷阱**：鼠标离卡 430ms 内返回微点触发展开 = 退场动画中途复活（presence 翻回），exit 已把 opacity 归零而 animate 目标不含 opacity → 卡片隐形（区域正常但视觉不可见）。initial/animate 显式补 opacity:1。**此为全周期「时好时坏」的母因。**
6. **滚动缺失**：卡片容器 `pointerEvents:"none"`（P1 纯展示遗留）拦截滚轮。移除；滚动条按 DESIGN `@looseleaf/scroll-area` 规范以原生样式先行对齐（3px、浅墨 45%、滚动时浮现、零布局宽度），P3 换墨迹组件。

另按用户决定移除 j/k 键绑定（仅留 ←/→ 切篇）。ETL 单测 15/15、Rust 单测 5/5、tsc 全绿后提交。

### P8 收尾修复（2026-12-01，自存文字完成态）

用户实测历史页「自存文章读完却无『已读完』标签」——根因是设计遗留：自存文字无完成态字段，历史查询只按 `layout_tier='S'` 派生，M/L 档读到触底也不会标记。修复（change `add-user-doc-read`，与 works 同口径）：

1. `user_docs` 加 `read_completed INTEGER NOT NULL DEFAULT 0` 与 `scroll_top_px REAL NOT NULL DEFAULT 0`（`ensure_schema` 幂等补列，旧行默认 0）
2. `db_mark_item_opened` 自存分支：Tier S 打开即写 `read_completed=1`（MAX 粘滞）；M/L 打开不算读完
3. 新 IPC `save_user_doc_progress(id, scroll_top_px, read_completed?)`：前端 `ReadingCard` 滚动时实时覆盖写位置、触底/一屏放得下时写 true，完成态不回退（与 `save_scroll_progress` 同口径）；`get_user_doc_state(id)` 回读位置与完成态，`useLibrary.fetchState` 对 `ud_` 前缀走它恢复滚动
4. 历史查询自存分支 `CASE WHEN layout_tier='S' THEN 1 ELSE COALESCE(read_completed,0) END`（旧 S 行不回归、M/L 读真实列值）

验证：`cargo test` 37/37（新增 `user_doc_completed_only_on_bottom_for_ml`：M 档打开不标记 / 触底标记 / 完成态粘滞 / 滚动覆盖写与负值钳制 / 未知 id 拒绝 + 旧库补列断言）、`tsc` / `vite build` / `pnpm test` 47/47 全绿。
