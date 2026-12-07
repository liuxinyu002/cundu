# 寸读 . Cundu  — 交互与视觉设计规范（DESIGN）

> **版本**：v1.3（`@looseleaf` 手绘墨迹设计系统融合版）  
> **状态**：设计基线（全部交互参数、视觉 Token 与 `@looseleaf` 组件规范的唯一事实来源）  
> **日期**：2026-11-05  
> **对应文档**：`PRD.md` (v1.3)、`DATA.md` (v1.3)  
> **关键词**：Zero-Chrome / Content-Hugging / Warm Digital Paper / Seeded SVG Ink (`@looseleaf`) / Edge Companion

---

## 1. 空间架构与停靠规范

### 1.1 三层空间模型
```text
┌──────────────────────────────────────────────────────────┐
│ 桌面工作区                                                 │
│                     ┌──────────────────────────┐         │
│                     │ 离场安全缓冲带 (外扩 16px) │         │
│                     │  ┌────────────────────┐  │         │
│                     │  │ 展开阅读卡片        │  │  ┌────┐ │
│                     │  │ 宽: 240 / 340 / 380│  │  │热区│ │
│                     │  │ 高: Auto (≤ 440px) │  │  │ •  │ │
│                     │  └────────────────────┘  │  └────┘ │
│                     └──────────────────────────┘  20×44px│
└──────────────────────────────────────────────────────────┘
```

1. **系统宿主层**：无边框透明非激活悬浮面板（`NSPanel`），保持在普通窗口之上（含原生全屏空间），展开与滚动时不抢夺外部应用键盘焦点。
2. **交互热区层**：视觉微点为 `10px × 10px` 的手绘有机墨滴（允许 `8–12px`），隐形鼠标响应热区外扩为 **`20px × 44px`**。
3. **阅读内容层**：纯净暖纸基底 + `@looseleaf` 确定性手绘双轨墨框阅读卡片，外围包裹 **`16px`** 隐形离场安全缓冲带。

### 1.2 停靠与边界规则
* **默认位置**：屏幕右边缘，距顶部 **`22%`** 屏幕高度处；支持沿边缘上下拖拽微点并持久化百分比位置。
* **左右镜像**：支持左/右边缘停靠；左贴边时展开原点为 `left center`（向右展开），右贴边时为 `right center`（向左展开）。
* **安全边界**：卡片展开后严禁超出当前显示器可见工作区（自动避让 macOS 菜单栏与 Dock）。

---

## 2. 状态机与时间参数

### 2.1 核心状态流转
```text
[IDLE_DOT 静默手绘墨滴]
   │ 鼠标进入 20×44px 热区
   ▼
[CHARGING 悬停蓄力] ──(驻留 <180ms 或判定为滚动条快速掠过)──► [IDLE_DOT]
   │ 驻留满 180ms
   ▼
[EXPANDED 展开阅读] ◄───(600ms 内重回卡片或 16px 缓冲带)───┐
   │  │                                                   │
   │  └─ 离开卡片 + 16px 缓冲带 ──► [GRACE_EXIT 离场缓冲] ─┘
   │                                       │ 满 600ms 超时
   ▼ 点击右上角手绘折角 / 按 P 键           ▼
[PINNED 钉住驻留] ──(再点折角 / 按 P)──► [EXPANDED]
   │
   └──(按 Esc 键)─────────────────────► [IDLE_DOT]
```
*注：视觉聚焦 `FOCUS_MODE` 为附加图层状态，可叠加于 `EXPANDED` 或 `PINNED` 之上。*

### 2.2 核心物理与时间参数表

| 参数项 | 数值 | 动效曲线 / 规则说明 |
| --- | --- | --- |
| **微点视觉 / 热区尺寸** | `10×10px` / `20×44px` | 待机为实心朱砂手绘墨滴；有未读推荐时外围环绕静态手绘朱砂细外圈 |
| **Hover Intent 蓄力阈值** | `180ms` | 微点膨胀至 `14×18px` 并转实心墨色；结合移动速度与方向向量过滤平行于边缘的高速滚动条拖拽 |
| **展开动画 (Expand)** | `220ms` | `cubic-bezier(0.22, 1, 0.36, 1)`；动画前预计算尺寸并锁定内部文本行宽，手绘 SVG 边框随容器尺寸同步映射，**严禁逐帧文本 Reflow 或随机重算抖动** |
| **正文淡入 (Text Fade)** | `140ms` | 展开启动 `60ms` 后执行 `ease-out` 淡入 |
| **收起动画 (Collapse)** | `180ms` | `cubic-bezier(0.4, 0, 0.2, 1)`，干脆释放视野 |
| **离场缓冲带 / 延迟** | `16px` / `600ms` | 离开缓冲带后倒计时 `600ms`，期间移回则取消收起；另加 Rust 侧 `8px` 进出迟滞带防贴缘跨线误判（2026-11-10）；停靠边（贴屏幕可见区的那一侧）不做内缩——光标无法从屏幕外“走出去”，内缩只会把热区外侧判成已离场（2026-12-01） |
| **切篇高度自适应过渡** | `200ms` | `cubic-bezier(0.25, 1, 0.5, 1)` |

---

## 3. 内容自适应布局与排版（Content-Hugging × v1.3 Schema）

### 3.1 三档容器规格（2026-11-09 排印调参：字号统一 16，宽度同步加大保证诗类零折行）

| 档位 | 适用体裁参考 | 宽度 | 正文字号 / 行高 | 内边距 (上下/左右) | 高度与滚动策略 |
| --- | --- | --- | --- | --- | --- |
| **Tier S** | 绝句、小令、短清言（`<60`字） | `310px` | `16px` / `1.65` | `14px / 20px` | **完全包裹 (Auto-Hug)**，随行数自然收缩；诗行/联句行单行放下（净宽 264 ≥ 七绝联句 256） |
| **Tier M** | 律诗、词、短散文（`60–300`字） | `376px` | `16px` / `1.58` | `16px / 22px` | 优先单屏完整呈现，超限则内部连续滚动；净宽 326 ≥ 最长词行 20 字×16 |
| **Tier L** | 短故事、叙事散文（`>300`字） | `400px` | `16px` / `1.55` | `18px / 24px` | 最大高度 `min(440px, 可用视口高)`，**全文连续内部滚动，不拆页**；散文流排无行宽约束 |

宽度加大后窗口包络同步 420→440px（`panel.rs` / `tauri.conf.json` / `useReaderMachine.ENVELOPE` 三处同步）。词与七律离散诗行全库零折行；散文/故事段落自然流排不受此约束。

### 3.2 排版、分阕与手绘注疏规则（对齐 `DATA.md` v1.3）
* **紧凑元信息行与手绘分割线**：顶部采用 `【标题】· 词题/副标 · 〔朝代〕作者（或译者）` 紧凑排布（标题字重 `600` 主墨色，元信息次级墨色），底部衬以一条 `@looseleaf` 手绘墨迹细分割线；可滚动的 M/L 档把元信息区作悬浮 Overlay——向下滚动时标题/作者随 `scrollTop` 连续塌缩淡出并不改动正文滚动位置，仅保留顶部手绘进度线（塌缩后贴卡顶），回顶或指针在卡顶窄条静止约 `150ms` 时重新浮现。
* **题记小序（`preface`）与尾评眉批（`postscript`）**：
  * 若作品含 `preface`（如宋词小序），在正文上方以次级墨色 `--cr-ink-secondary` 缩进排印，左侧配 `2px` 朱砂细竖线；
  * 若作品含 `postscript`（如《幽梦影》清人评点或译本说明），在正文末尾以 `--cr-bg-paper-hover` 暖纸底块承载。
* **分阕与场景留白（`stanza_breaks`）**：当段落索引命中 `stanza_breaks` 时，在该段下方插入高 `14px` 的手绘朱砂微星标分阕留白，严禁依赖空字符串占位。
* **诗类正文居中与联句同行**（2026-11-09 调参后全档 fit-guard）：`category=poem` 的正文段落居中排印（古典联排惯例），`preface`/`postscript`/清言与故事正文维持左对齐；五言/七言等长偶数段在「联句行不折行」守卫下渲染为联句行（出句＋对句同行，间隔 `0.75em`，见 `lib/typography.ts`）——宽度加大后 S 档七绝联句（256px ≤ 净宽 260px）自然解锁，绝句从 4 行变 2 行居中满幅。数据层保持一句一段（`DATA.md` §4 工序 1 不变），注疏锚定零影响。
* **全区域手绘虚线注疏与独立注音（`annotations`）**：
  * 支持对标题（`target: "title"`）、小序（`target: "preface"`）与正文（`target: "body"`）中的词条进行锚定；
  * 含注疏词组底部绘制 `@looseleaf` 手绘朱砂虚线/微波浪线（替代生硬的 CSS 直线虚线）；
  * 悬停时浮出紧凑深墨手绘边框气泡（最大宽 `180px`，自动避让屏幕边界），气泡头部以等宽字体栈 `--cr-font-meta` 渲染 **`词条 · [phonetic 注音]`**，下方渲染 15–48 字精炼释义（硬门禁以 `DATA.md` Zod `max(48)` 为准），移开即隐。

---

## 4. 手势、快捷键与防冲突规范

### 4.1 交互与手势矩阵

| 交互意图 | 触发方式 | 视觉与物理反馈 |
| --- | --- | --- |
| **展开卡片** | 微点热区悬停 `≥ 180ms` | 手绘墨滴蓄力染红并弹性展开为暖纸手绘墨框卡片 |
| **正文滚动** | 鼠标滚轮垂直滚动 / 触控板双指上下滑动 | 仅滚动正文内容，绝不触发切篇；实时按作品 ID 保存滚动偏移量 |
| **切换下/上一篇** | ① 触控板双指左右滑动<br>② 按住**元信息区或卡片边距**水平拖拽 `> 55px` ($|\Delta X| \ge 1.4 \times |\Delta Y|$)<br>③ 快捷键 `→ / J` 或 `← / K` | 拖拽时卡片带阻尼跟随及 `≤ 1.5deg` 微倾角；松手达阈值则滑入新篇并自适应新高度，未达阈值则回弹 |
| **正文选择与复制** | 在**正文文字区**按住拖拽 / 双击选词 + `Cmd+C` | **正文区拖拽 100% 优先原生文本选区**，自动挂起卡片拖拽手势；严禁选字松手后私自改写系统剪贴板 |
| **钉住 / 取消钉住** | 单击卡片右上角手绘折角区 / 按 `P` 键 | 右上角翻起/收起手绘朱砂三角纸角，且钉住态下卡片外框副笔触转为朱砂色勾线 |
| **收藏 / 取消收藏** | 按 `S` 键（或点击头部心形） | 卡片角落闪现手绘朱砂「藏書」印章动效，并持久化至本地藏书册 |
| **视觉聚焦模式** | 按 `F` 键（或通过菜单切换） | 桌面背景浮现 `8%–12%`（轻度）或 `16%–20%`（深度）暗化遮罩，遮罩 100% 鼠标穿透；点击外部自动退出聚焦 |
| **立即收起** | 按 `Esc` 键 | 若处于聚焦模式则先退聚焦，并取消钉住、立即收回为边缘手绘微点 |
| **打开藏书册与设置** | 单击 Dock 图标 | 唤出「藏书册与阅读足迹」**独立原生窗口**（macOS `TitleBarStyle::Overlay` 融合标题栏 + `#FAF9F6` 暖纸内容区直排，无遮罩层与内嵌 ✕；2026-11-25 决议：Dock 图标单击直达、原生菜单整体移除；2026-11-27 措辞回改对齐实现） |

### 4.2 快捷键速查表（仅展开/钉住态且无输入冲突时生效）

| 按键 | 功能 | 按键 | 功能 |
| --- | --- | --- | --- |
| `Esc` | 退出聚焦、取消钉住并立即折叠 | `→` / `J` | 下一篇作品 |
| `P` | 切换手绘折角钉住态（Pin / Unpin） | `←` / `K` | 上一篇作品 |
| `S` | 收藏 / 取消收藏并盖朱砂藏书章 | `Space` / `↓` | 正文向下自然滚动 |
| `F` | 开启 / 关闭视觉聚焦模式 | `Cmd/Ctrl + C` | 复制已选中的正文文本 |

---

## 5. 视觉设计 Token 与 `@looseleaf` 墨迹参数映射

```css
:root {
  /* 1. 暖色数字纸张基底（纯净色块填充：零颗粒噪点、零扫描线、零做旧贴图） */
  --cr-bg-paper: #FAF9F6;
  --cr-bg-paper-hover: #F6F5F2;
  --cr-bg-dot-idle: var(--cr-accent-cinnabar); /* 静默微点＝实心朱砂（原 0.48 墨色，2026-11-05 定稿调整） */

  /* 2. 墨色层级 */
  --cr-ink-primary: #231F20;     /* 正文、标题与手绘主墨线 */
  --cr-ink-secondary: #6E6A66;   /* 作者、朝代、小序、尾评 */
  --cr-ink-muted: #A39E98;       /* 首次引导提示、队列结束语 */

  /* 3. 朱砂点睛色（静默微点、手绘折角、藏书印章、钉住副笔触、注疏虚线） */
  --cr-accent-cinnabar: #D94E34;
  --cr-accent-cinnabar-soft: rgba(217, 78, 52, 0.12);

  /* 4. 阴影与圆角 */
  /* 紧致弥散（change reading-experience-polish R1.2）：最大 blur 14px + 1px 极细外轮廓，
     全部落在 16px 停靠缓冲带内 → 左右停靠时不被窗口边缘截断；扩大篇幅需重新拍板 */
  --cr-shadow-card:
    0 4px 14px -3px rgba(20, 18, 16, 0.14),
    0 1px 3px -1px rgba(20, 18, 16, 0.06),
    0 0 0 1px rgba(20, 18, 16, 0.06);
  --cr-radius-dot: 999px;
  --cr-radius-card: 10px;

  /* 5. 字体排印栈（正文衬线宋体系 + 元信息等宽 + Looseleaf 手写无衬线） */
  --cr-font-reading: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
  --cr-font-meta: "JetBrains Mono", "SF Mono", Menlo, monospace;
  --cr-font-hand: "Kevin Sans", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif;

  /* 6. @looseleaf 手绘墨迹引擎基线常量（经原型调校台实测敲定的「巾箱本」最佳参数） */
  --ll-seed-default: 42;         /* 确定性 PRNG 种子，保障展开与滚动期间零随机抖动 */
  --ll-pen-width: 1.25px;        /* 基础钢笔线宽 */
  --ll-pen-pressure: 1.25;       /* 推荐笔压倍率（主墨线约 1.56px，副笔触约 1.06px） */
  --ll-jitter-amp: 1.6;          /* 手绘随性曲率偏移量（1.6px，既有手账温度又不抢夺文字注意力） */
  --ll-ink-opacity: 0.55;        /* 卡片外框主墨线不透明度（避免粗黑漫画感） */

  /* 7. shadcn/ui & @looseleaf 语义变量映射 */
  --background: var(--cr-bg-paper);
  --foreground: var(--cr-ink-primary);
  --card: var(--cr-bg-paper);
  --card-foreground: var(--cr-ink-primary);
  --popover: #231F20;                /* 注释气泡深墨底色 */
  --popover-foreground: #FAF9F6;     /* 注释气泡浅暖纸字色 */
  --primary: var(--cr-ink-primary);
  --primary-foreground: var(--cr-bg-paper);
  --secondary: var(--cr-bg-paper-hover);
  --secondary-foreground: var(--cr-ink-secondary);
  --muted: var(--cr-bg-paper-hover);
  --muted-foreground: var(--cr-ink-muted);
  --accent: var(--cr-accent-cinnabar-soft);
  --accent-foreground: var(--cr-accent-cinnabar);
  --border: rgba(35, 31, 32, 0.12);
  --ring: var(--cr-accent-cinnabar);
  --radius: 10px;
}
```

---

## 6. `@looseleaf` 手绘组件体系引入规范（Selective Adoption & Ink Principles）

本项目采用基于 `shadcn/ui` 架构的手绘风组件库 **`@looseleaf`**（工程来源已核验：[`kevintngo/looseleaf`](https://github.com/kevintngo/looseleaf) 的 shadcn registry，组件与墨迹引擎以源码落入仓库）。安装策略：`components.json` 注册 `"@looseleaf": "https://kevintngo.github.io/looseleaf/r/{name}.json"`，仅按 6.2 白名单单组件安装（`npx shadcn@latest add @looseleaf/tooltip` 等），**严禁整体安装 `@looseleaf/looseleaf`（会覆写全部 `--cr-*` 色彩 Token）**；单组件安装后须将第 5 节调校的 `--ll-*` 基线值覆写回 `tokens.css`。为确保手绘质感服务于“巾箱本”文学阅读体验，而非沦为粗糙的涂鸦或繁琐的 SaaS 界面，工程实现必须严格遵循以下设计原则与组件边界。

### 6.1 核心视觉与物理原则（Looseleaf Four Pillars）

1. **纯净纸张色块 + 零噪点污染（Solid Clean Fills, Zero Noise）**
   * 所有卡片、弹窗与按钮均使用纯粹干净的 `--cr-bg-paper` (`#FAF9F6`) 或 `--cr-accent-cinnabar` (`#D94E34`) 色块填充；
   * **严禁**叠加颗粒噪点（Grain）、扫描线、羊皮纸污渍贴图或 SVG 滤镜模糊，保持 Retina 屏幕下的极致清晰度。
2. **确定性种子手绘 SVG 层（Seeded `<svg aria-hidden="true">` Underlay）**
   * 每个组件通过底层 `lib/ink` 引擎生成带固定 `seed` 的手绘 `<svg aria-hidden="true">`，以 `pointer-events: none` 绝对定位于真实 DOM 下方；
   * **严禁**在 `hover`、`scroll` 或 `220ms` 展开动画期间动态重新随机生成路径（防止视觉闪烁与 CPU 空耗）；仅在卡片宽高发生档位切换（Tier S ↔ M ↔ L）时，基于同一确定性 `seed` 重新映射 SVG `viewBox` 尺寸。
3. **双模式线条分级（`Sketch` 双线 vs `Calm` 单线）**
   * **主阅读卡片（`ReadingCard`）**：外框与右上角折角采用克制的双轨墨线（主墨线 `--cr-ink-primary` + 轻微偏移的副笔触）；当进入 `PINNED` 钉住态时，副笔触平滑过渡为朱砂色 `--cr-accent-cinnabar`，提供直观而不刺眼的驻留反馈。
   * **支持 `Calm` 素雅模式降级**：在偏好设置中允许用户切换为 `Calm` 单线模式（隐藏所有 `.ll-stroke-secondary` 副笔触，并将曲率 `--ll-jitter-amp` 收敛至 `0.5`）。
4. **预绘制笔触显影交互（Pre-Drawn Stroke Reveal）**
   * 按钮与 Tab 的悬停/激活态不改变 DOM 盒模型尺寸，而是通过预绘制的手绘下划线或副笔触执行 `stroke-dashoffset` 运笔显影动画（`200ms cubic-bezier(0.22, 1, 0.36, 1)`），实现 100% 零重排（Zero-Reflow）。

### 6.2 准入组件白名单与定制清单（仅限 10 个核心组件）

> **文本标记语义收口**：小标题/强调/批注的「规定颜色与组件」唯一事实来源是 `src/lib/text-marks.ts`（`STRUCTURE_RULE` / `EMPHASIS_MARK`），业务代码只准引用语义常量，**不得裸写 looseleaf 笔名**（`blue/red/green/orange/marker` 等）；`ink-guard` 守护此约束。

| 组件名称 | 应用位置 | `@looseleaf` 定制与视觉规范 |
| --- | --- | --- |
| **`@looseleaf/tooltip`** | 主阅读卡片 — 按需浮出注释气泡 | `delayDuration={80}`，`collisionPadding={12}` 自动避让屏幕边界；最大宽 `180px`，深墨底色 `#231F20` + 手绘浅暖纸细内框（`opacity: 0.28`）；顶部渲染等宽朱砂色注音 `phonetic`，下方渲染释义。 |
| **`@looseleaf/scroll-area`** | 主阅读卡片 — Tier M / L 内部滚动容器 | 定制 `ScrollBar` 宽度为 `3px`，平时隐形、滚动时浮现浅墨色滑块；**绝对不占用正文布局宽度**，防止滚动条显隐导致古诗或散文折行重排。 |
| **`@looseleaf/dialog`** | ~~二级面板弹窗~~ → 2026-11-27 起改为**独立原生窗口**壳层规范（`ui/dialog.tsx` 仅余 `command.tsx` 依赖链引用） | 窗口壳层：macOS `TitleBarStyle::Overlay` + `hidden_title`（原生居中标题隐藏，标题由前端 `h1` 衬线宋体承担）；`#FAF9F6` 暖纸内容区直排（无遮罩/外留白/内嵌 ✕）；标题区与 Tab 栏吸顶（`data-tauri-drag-region` 全宽拖拽区，红绿灯由顶部留白避让），仅内容区内部滚动。 |
| **`@looseleaf/tabs`** | 藏书册窗口 — 视图切换 | 切换「藏书册」「历史」「快捷键」「设置」四个 Tab（标签配手绘墨色线稿图标，禁用系统彩色 Emoji）；采用 `line` 变体：未激活项次级墨细底线（`--ll-pencil-mark`→`--cr-ink-muted`），激活项底部朱砂手绘运笔下划线（`--ll-ink-you`→`--cr-accent-cinnabar`，`ll-wipe` 显影零重排）；默认变体的明黄填充不得启用。 |
| **`@looseleaf/command`** | 藏书册窗口 — 藏品快速检索 | 手绘双轨底线检索栏（`sheet={false}`：无底块/投影/渐变），聚焦态朱砂运笔下划线；支持按标题、词题、作者或朝代毫秒级过滤本地 SQLite 记录。 |
| **`@looseleaf/radio-group`** | 二级面板 — 设置 Tab 单选控件（2026-11-11 增补） | 承载字号三档（紧凑/标准/舒展）、聚焦深度（轻/深）、贴边（左/右）；选中态朱砂运笔墨圈（`--cr-accent-cinnabar`），未选中态浅墨描边；安装后按第 5 节覆写 `--ll-*` 调校值。 |
| **`@looseleaf/switch`** | 二级面板 — 设置 Tab 开关控件（2026-11-11 增补） | 承载手绘模式（Sketch/Calm）切换；激活态朱砂（`--cr-accent-cinnabar`）、关闭态浅墨；安装后按第 5 节覆写 `--ll-*` 调校值。 |
| **`@looseleaf/underline`** | 主阅读卡片 — 行内强调（2026-12-03 增补，change add-text-marks） | `kind="wavy"`、`tone="ink"`、`weight="fine"`：墨色波浪下划线，跨行逐行跟随；`seed` 由 篇 id / 段索引 / 词条 派生，同锚点跨渲染逐字节一致；与注疏朱砂虚线下划线视觉分层（墨 = 作者强调，朱 = 读者批注），同段重叠时强调波浪线上移 2.5px 错位叠加。 |
| **`@looseleaf/squiggle`** | 主阅读卡片 — 标题下分隔线 / 藏书册列表行间分隔线（2026-12-03 增补，change add-text-marks） | `kind="wavy"`、`tone="ink"`、`weight="fine"`，宿主高 3px；阅读卡片标题下与列表行间共用，列表侧以 `opacity-30`（≈ 标题侧 `opacity-60` 的一半）压低观感；替代原手写 `cundu-meta-divider` recipe（已移除）。小标题分隔线**不再**由 squiggle 承担。<br>阅读进度染色（2026-12-04 增补，change reading-experience-polish R1.3）：标题下分隔线为**双层同 seed 同参**叠加——底层墨波浪 `opacity-60`，上层同几何朱砂红按 `scrollTop / maxScroll` 以 `clip-path: inset(0 (100%−p) 0 0)` 自左向右显形；2026-12-03 操作者拍板将已读染色改为朱砂红（与卡片印章 / 小序 / 折角同一色系），上层仅换 tone（`PROGRESS_MARK` 语义常量，不裸写 tone）。`maxScroll ≤ 2px`（S 档与 M 档单屏）不渲染上层，保持原样。 |
| **`@looseleaf/separator`** | 主阅读卡片 — 章内小标题分隔线（2026-12-04 增补） | `variant="pencil"`：铅笔灰（`--ll-pencil` → `--cr-ink-secondary`）**实笔**细线，宿主高 1px，`seed` 由 篇 id / 段索引 派生。笔性分层由此成立：实笔 = 结构分节，墨波浪 = 作者强调，朱虚线 = 读者批注，**不引入第三色**（冷色会与暖纸/朱砂相冲）。 |

### 6.3 三大强制避坑守则（Guardrails）

1. **严禁破坏 `NSPanel` 零抢焦特性（禁用 Radix 自动焦点接管）**
   * 主微窗内使用的 `@looseleaf/tooltip` 底层基于 Radix Popper，**必须显式阻止自动聚焦**，防止触发窗口抢夺外部 IDE/文档编辑器的输入焦点或拦截单键快捷键（`P / S / F / Esc / J / K`）：
   ```tsx
   <TooltipContent
     onOpenAutoFocus={(e) => e.preventDefault()}
     onCloseAutoFocus={(e) => e.preventDefault()}
     collisionPadding={12}
     className="max-w-[180px] bg-[#231F20] text-[#FAF9F6] px-2.5 py-2 rounded-[8px] border-none shadow-lg"
   >
     {/* 确定性手绘浅色内框 SVG + 词条注音与释义 */}
   </TooltipContent>
   ```
2. **微点/卡片不提供右键菜单（2026-11-11 决议变更，替代原「原生 NSMenu 右键菜单」方案）**
   * 微点/卡片右键无任何响应：前端 `contextmenu` 事件一律 `preventDefault`，抑制 WKWebView 默认上下文菜单；严禁以 HTML 渲染任何替代性右键弹层（会受限于透明宿主窗口边界或破坏鼠标穿透区域）。
   * 低频设置与入口收归系统菜单栏原生菜单（`tauri::menu`，底层呼出 macOS 原生毛玻璃 `NSMenu`）：`常用 ▸` 快捷切换子菜单（字号三档、左右贴边、聚焦开关）+ 打开藏书册/历史/设置…/手势说明/退出；点击「设置…」直接打开 `@looseleaf/dialog` 二级窗口的设置 Tab（如同普通桌面 App）。
3. **严禁在主阅读卡片内堆砌常驻按钮**
   * 主阅读卡片严禁放置常驻的 `@looseleaf/button`、`badge` 或工具栏；
   * 钉住状态仅通过右上角 `24×24px` 手绘折角（Dog-Ear）与外框朱砂副笔触表达；收藏反馈仅通过按 `S` 键闪现手绘朱砂「藏書」印章表达。

---

## 7. 统一验收清单（Unified Acceptance Checklist）

* [ ] **手绘微点与防误触**：`10px` 手绘墨滴微点与 `20×44px` 热区分离；`180ms` 驻留能有效拦截右侧滚动条拖拽与快速划过；`16px` 缓冲带 + `600ms` 延迟 + `8px` 迟滞带能消除边缘闪烁。
* [ ] **排版与三档自适应**：实测绝句/清言（Tier S `240px`）、宋词/短散文（Tier M `340px`）、短故事（Tier L `380px`）三类样本；一句一行绝不意外折行，长文在 `≤440px` 视口内通过 `@looseleaf/scroll-area` 连续滚动且不拆页；完整支持 `preface` 小序、`stanza_breaks` 分阕星标与 `postscript` 尾评。
* [ ] **Looseleaf 墨迹确定性与零重排**：手绘 SVG 外框、折角、标题分割线与注疏虚线符合 `--ll-*` 基线参数（`1.25x` 笔压 / `1.6px` 曲率 / 纯净无噪点填充），展开与滚动期间零随机抖动、零文本 Reflow。
* [ ] **手势零冲突**：垂直滚轮只滚正文；正文拖拽与双击 100% 正常选字且不误切篇、不私自改写剪贴板；元信息/边距水平拖拽（`>55px`）、双指横滑与 `←/→/J/K` 均可顺畅切篇。
* [ ] **状态与闭环**：右上角手绘折角/`P` 键钉住可靠（钉住态副笔触染朱砂红）；`S` 键朱砂印章收藏与阅读滚动位置持久化；`F` 键聚焦遮罩 100% 鼠标穿透；单击 Dock 图标可正常打开藏书册独立窗口与设置 Tab（2026-11-25 决议口径）。
* [ ] **系统级兼容**：`@looseleaf/tooltip` 悬停注疏气泡（含 `title / preface / body` 全区域锚定与 `phonetic` 注音）不抢夺外部应用输入焦点；原生全屏应用下微窗保持可见且可交互；开启系统“减少动态效果”时自动降级为淡入淡出。

### 7.1 验收状态归档（2026-11-27，P7 发布前盘点）

> 勾选项仍以操作者人工验收为准。带 ※ 的措辞已被后续决议取代，验收时按新口径执行：

| 条目 | 状态 | 依据 / 备注 |
|---|---|---|
| 手绘微点与防误触 | ✅ 已验证 | P1 DoD 悬停展开/收起 50 次循环无泄漏（2026-11-05/06）；迟滞带修复后 P5 复验 |
| 排版与三档自适应 | ◐ 待人工 | 代码完成；※ 参数已按 2026-11-09 调参更新（宽度 310/376/400、字号 16，包络 440）；5 类样本实测留人工 |
| 墨迹确定性与零重排 | ◐ 代码级已验 | 守护快照单测 43/43 全绿；滚动条二轮修复零重排探针实测（2026-11-24）；DevTools 帧率观感留人工 |
| 手势零冲突 | ◐ 待人工 | ※ 阈值已改 30px（P4 修复）、J/K 已移除（P2 决议）；手势矩阵人工清单未勾 |
| 状态与闭环 | ◐ 部分验证 | 聚焦 100% 穿透 P5 已验证（2026-11-16）；※ 藏书册入口已改 Dock 图标单击直达（A8-2，2026-11-25，菜单栏菜单已移除）；钉住/收藏/进度与藏书册全链路留人工 |
| 系统级兼容 | ◐ 部分验证 | 全屏可见 P1/P5 已验证；减少动态效果降级 P5 已验证；气泡不抢焦留人工（架构上点击才成键，P1 验证 2 已定结论） |

**P7 发布项补充记录（2026-11-27）**：release 实测待机 CPU ≈ 0.6%（20s 采样）、主进程 RSS 64.6MB（WebKit XPC 服务另计）；DMG `cundu_1.0.0_aarch64.dmg`（3.52MB）已按 A6 决议 ad-hoc 签名（`signingIdentity: "-"`），`codesign --verify --deep --strict` 通过，`spctl` 拒绝为预期（Gatekeeper 首启「右键→打开」见 README）；Reduced Motion 全局 CSS 降级块 + 组件级 `useReducedMotion` 门控双重覆盖；语料 61 篇 `pnpm build:db` 0 校验错误。