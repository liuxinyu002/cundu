# 寸读 · Cundu

<p>
  <img src="docs/images/cundu.svg" alt="寸读 logo" width="120" />
</p>

**驻留在桌面边缘的轻量文学阅读伴侣。** 平时收敛为一颗 10px 的手绘墨点，悬停 180ms 后展开一篇完整的古诗、散文或短故事，移开即收起——为编译等待、切任务间隙等 1–10 分钟的碎片时间而设计。

<!-- TODO(操作者): 在解锁后的桌面截一张展开态卡片图（右缘墨点 + 阅读卡片），替换此注释
<p><img src="docs/images/screenshot.png" alt="寸读展开态" width="440" /></p>
-->

## 特性

- **零摩擦** — 无书架、无列表，悬停直达正文
- **零抢焦** — 非激活 NSPanel，展开不打断当前工作， IDE 打字、选字、`Cmd+C` 全程无干扰；点击卡片后才获得键盘能力
- **内容包裹** — 窗口随体裁自适应：短诗自然收缩（Tier S）、律词山水单屏呈现（Tier M）、长文 `min(440px, 视口)` 内部连续滚动（Tier L），**单篇完整，不拆页截断**
- **手绘墨迹** — 卡片外框、注疏虚线、藏书印章均由确定性墨迹引擎（`--ll-seed 42`）绘制，同尺寸逐字节一致，无随机抖动
- **每日推荐** — 每日 5 篇确定性轮换，三体裁均衡，近 14 日不重复；未读主推荐以朱砂手绘外圈提示
- **本地优先** — 无网络依赖、无遥测；语料 61 篇全部公版可溯源，世界短篇为编辑部重译并署名译者
- **零常驻控件** — 卡片无标题栏/工具栏，低频设置收归设置页（Dock 图标单击直达）

## 安装

1. 下载 `cundu_1.0.0_aarch64.dmg`，打开并将 **cundu** 拖入「应用程序」
2. **首次启动（Gatekeeper）**：本应用为 ad-hoc 签名，未加入公证。首次打开若提示「无法验证开发者」：
   - 在「应用程序」中**右键点击 cundu → 打开 → 打开**；或
   - 打开「系统设置 → 隐私与安全性」，滚动到底部点击「仍要打开」
3. 启动后桌面右缘出现墨点，鼠标移上去即可阅读

> 要求：macOS（Apple Silicon），Tauri v2 + WKWebView 原生渲染。

## 使用

| 交互 | 说明 |
|---|---|
| 悬停墨点 180ms | 展开今日推荐，`←`/`→` 切换队列 |
| 移开 | 250ms 后收起（16px 缓冲带内返回不收起） |
| `S` | 收藏（朱砂「藏書」印章盖印动效） |
| `P` | 钉住/取消钉住（右上角手写折角，钉住态副笔触染朱砂） |
| `F` | 视觉聚焦模式（桌面轻/深暗化遮罩，点击外部退出） |
| 双指横滑 / 拖拽卡片边距 | 切篇（跟手阻尼 + 微倾角） |
| 拖拽墨点 | 沿边缘调整位置（左右贴边自动镜像展开） |
| `Esc` | 退聚焦 → 取消钉住 → 收起 |
| Dock 图标单击 | 唤出藏书册（收藏 / 历史 / 快捷键 / 检索 / 设置） |

收藏与阅读进度本地持久化；重开同作品自动恢复滚动位置。

## 开发

```bash
pnpm install
pnpm tauri dev          # 开发运行
pnpm build:db           # ETL：scripts/raw-corpus/ → src-tauri/resources/corner_read.db（Zod 全量校验）
pnpm tauri build        # 产出 .app + DMG（tauri.conf.json 已配置 macOS ad-hoc 签名 signingIdentity: "-"）
pnpm exec vitest run    # 前端单测（墨迹确定性 / 手势 / 排印）
cd src-tauri && cargo test  # Rust 单测（每日队列 / 藏书册检索）
```

技术栈：Tauri v2 + React 19 + Zustand + Tailwind CSS v4 + Motion + `tauri-nspanel`；数据层 `rusqlite`，离线 ETL `tsx + Zod + OpenCC-js + better-sqlite3`。语料策展规则见 `scripts/raw-corpus/README.md`，产品/视觉/数据规范见 `docs/prd.md`、`docs/design.md`、`docs/data.md`。

## 许可

代码与策展注疏版权归本仓库所有；语料底本均为公版（详情见 `scripts/raw-corpus/README.md` 合规表）；[Kevin Sans](src/assets/fonts/LICENSE.md) 随 Looseleaf 主题分发（MIT）。
