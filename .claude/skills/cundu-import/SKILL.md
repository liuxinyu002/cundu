---
name: cundu-import
description: 把网页文章或文本文档整理成藏书册「我的」可导入的 JSON（自存文字，可带注疏气泡、小序、尾评、底本信息、章内小标题与行内强调），产出到 ~/Documents/藏书册导入/。用户给出 URL、文档路径、粘贴正文，或说「导入 / 剪藏 / 整理成导入 JSON」时使用。
allowed-tools:
  - Read
  - Write
  - Bash
  - Glob
  - Grep
---

# 藏书册导入（cundu-import）

用户只给 **URL / 文档路径 / 正文** 之一，本 skill 产出**符合导入契约的 JSON 文件**，
用户在 App 的「我的 → 导入文件」选中（可多选）即可成为带注疏的自存文字。

边界：导入内容是**个人私有阅读**，只存本地用户数据目录，不进策展库、不进每日推荐，
**不受公版红线约束**（现代文章、博客、专栏都可以导入）。但正文必须逐字来自源，不得改写。

本 skill 目录下两个脚本（相对本文件解析，**必须用**）：
- `scripts/clean_source.py` —— 源格式机械清洗（高置信噪声才自动删，其余只报告）
- `scripts/validate_import.py` —— 产出的 JSON 做契约校验（硬门禁）+ 格式体检

权威依据：`docs/data.md` §6（注疏契约，App 端 Rust 校验从此而来）、
`openspec/changes/add-user-doc-import/design.md`（D2 导入契约、D7 本 skill 流程）。

## 0. 铁律

1. **正文逐字来自源**：不改写、不缩写、不翻译、不补全残句。清洗只删非正文（导航/评论/
   版权页/目录/分隔线/脚注块/图注短行），且删掉的每一类都要计数、短行要逐条列给用户。
   唯一的字符层改动是 markdown 强调标记（`**x**` / `*x*` → `x`），本体照抄并记入 `emphases`（§4.2）。
2. **清洗在拆段之前，注疏在拆段之后**：注疏靠 `paragraph_index` 锚定段落，顺序错了气泡指错段。
3. **注疏必须真实锚定**：`scripts/validate_import.py` 不过就不准写文件（App 端还会再拒一次）。
4. **必填缺失先问用户**：`title` / `author` 拿不到就问，不要自行编造或塞「佚名」蒙混（用户明确同意除外）。
5. **不改 App 代码、不改既有导入数据**：本 skill 只写 JSON 文件。
6. **多篇文档先出清单**：≥3 篇时先报「篇名 / 字数 / 预估档位 / 疑似噪声行数」，用户圈定后再逐篇产出。

## 1. 输入分流

| 用户提供 | 动作 |
|---|---|
| **URL** | `curl -sSL --max-time 30 --retry 2 -o /tmp/cundu-src.html "<URL>"`。代理**仅在用户提供时**设 `https_proxy=$USER_PROXY`，缺省直连 |
| **本地文档**（.txt / .md / .html） | `Read` 读文件；.html 走正文抽取后进第 2 步 |
| **纯文本** | 直接进第 2 步（只做字符层清洗） |

网页正文抽取（无 readability 依赖时的稳妥做法）：优先 `<article>` / `<main>`；否则取文本密度最高的
`<div>`；剥掉 `<script> <style> <nav> <header> <footer> <aside> <form> <figure>`；保留
`<p> <h1-h3> <blockquote> <li>`，按块级标签断段；最后 HTML 实体反转义。

抓取失败（403 / 付费墙 / 需登录 / 空正文）→ **停下来报告**，请用户贴正文，不得用摘要或搜索片段凑正文。

## 2. 源格式清洗（先于拆段）

txt / 电子书转存 / PDF 抽文本几乎都带非正文块。先跑：

```bash
python3 <本 skill 目录>/scripts/clean_source.py <源文件> --report
```

报告给出：块统计与各类删除样本、≤10 字短行清单（含块序号）、目录候选区间、逗号后数字清单、
最长段与首尾段。**按报告做三件事**：

1. 看各类删除样本，确认没有误删（尤其「脚注块」样本里不能是正文表格行）。
2. 逐条判断短行：**篇内小标题 → 保留**（进 `paragraphs` 并记入 `headings`）；图注 / 漫画台词 / 页眉水印 → 删；诗体短句、金句 → 保。
3. 判断目录候选：若样本是「篇名清单」→ `--drop`；若是正文表格 / 数据列表 → **不删**。

确认后再产出：

```bash
python3 <skill>/scripts/clean_source.py <源文件> --out /tmp/clean.txt --drop 12-22,52-127 [--merge-wrap]
```

脚本自动处理的（高置信，无需人工）：

| 类型 | 识别 | 处置 |
|---|---|---|
| 分隔线 | 整块只有 `* - — = _ ~ ·` | 删，并标记其后为**脚注区** |
| 脚注块 | **脚注区内**连续 `^\d+[a-z]?[．.、]\s`（`1． 我是指…`） | 删（要留注释就改存 `postscript`，须问用户） |
| 页码行 | 整块只有 1–4 位数字（可带 `-` / `—`） | 删 |
| 正文内脚注编号 | 句末标点 `。！？；` 后紧跟 1–2 位数字（可带字母），再接汉字/字母/引号；或该数字正好在段末 | 删并计数；数字后紧跟 `年月日分秒万亿千百十个岁次天人元米倍度层条期号页节世` 等数量词时**不删**（`。20世纪初`、`。2分钟后` 是正文） |
| 字符层 | `\u3000` / `\ufeff` / `\u00a0` / 连续空白 | 归一为单空格 |

脚本**只报告不删**的：≤10 字短行、目录候选、逗号/顿号后的数字（`，2这之中` 是脚注编号，
`，2分钟后` 是数量，只能人工判断）。这些必须在报告里逐条过一遍。

结构行按语义取用，别当正文段：

- `Q．…` → 篇首问句（建议进 `preface`）
- `A．…` → 去掉 `A．` 前缀后进正文
- `——XXX` → 提问者署名（丢，或与问句一起进 `preface`）
- 篇名下一行的英文原名 → `subtitle`，尾端与 `title` 重复的词删掉
  （`FACEBOOK OF THE DEAD Facebook` → `FACEBOOK OF THE DEAD`）

整本书切篇：篇界 = 短行篇名 + 下一行英文原名 + 后续 `Q．`；`* * *` 分隔线辅助定位。
切完出清单让用户圈定（铁律 6），不要一次性灌进库。

**切书产出口径**：书名统一填 `series`（每篇一致，全角/半角与空格也不要有差异，
否则列表分组断裂），篇界顺序填 `sort_key`（1..N）；单篇导入则两者都省略（= null）。

## 3. 元信息与正文

| 字段 | 口径 |
|---|---|
| `title` | 文章标题（≤200 字）。网页取 `<h1>` / `og:title`，去掉站点名尾巴 |
| `subtitle` | 副标题 / 栏目名 / 选段说明 / 原名，无则 `null` |
| `author` | 作者名（≤100 字）。网页取 `meta[name=author]` / 文首署名 |
| `era_or_period` | 朝代或时期（「唐」「宋」「现代」「2024」），无则 `null` |
| `translator` | 译者，无则 `null` |
| `category` | `poem` / `prose` / `story`。诗/词/曲 → `poem`（居中 + 分阕星标 + 联句同行）；古文/散文/随笔/评论/现代白话文 → `prose`（左对齐）；小说/叙事故事 → `story`。**拿不准用 `prose`** |
| `paragraphs` | 正文段落数组，≥1 段，逐字 |
| `headings` | 章内小标题所在的**段索引数组**（0 基，指向 `paragraphs`）。小标题段本身也是普通段落（参与字数与滚动）；无则 `null` |
| `emphases` | 行内强调锚定数组，每条 `{ paragraph_index, term, occurrence }`（口径同注疏）；无则 `null` |
| `series` | 系列名/书名（≤200 字）。切书导入时填书名，单篇为 `null` |
| `sort_key` | 组内序号（整数，1..N，与篇界顺序一致）。单篇为 `null` |

## 4. 拆分段落

- 散文：按原文自然段一段一项；段内换行压成空格或去掉（App 按段渲染）。
- 诗词：**一行一段**（出句、对句各自成段），App 会自动把等长偶数段并排成联句。
- 段落不留空串、不带首尾空白；清洗后若某段 ≤10 字且不是诗，回头查是不是漏删的标题/图注。
- `stanza_breaks`：分阕/分节处的**段索引数组**（0 基，「第 N 段之后留白」），
  必须 `index < paragraphs.length - 1`；不分写 `null`。

### 4.1 小标题（headings）

- 源文里的篇内小标题（「一」「第一章 山月」「## 小节名」等）**不再删除**：独占一段写进 `paragraphs`，
  并把该段索引记入 `headings`（如小标题是第 3 段 → `headings: [2]`）。
- 多级标题**折叠为一级**：只记「是不是小标题」，不保留 `##` / `###` 层级。
- markdown 的 `#` / `##` 前缀、HTML 的 `<h1-h3>` 标签本身不写进正文（只留标题文字）。
- 无小标题的篇写 `null`（写 `[]` 也可以，App 视同无）。

### 4.2 行内强调（emphases）

- `**x**` 与 `*x*` **折叠为同一级强调**：正文只留纯 `x`（**剥除标记**），`x` 记一条
  `{ "paragraph_index": 段号, "term": "x", "occurrence": 1 }`。
- `term` 必须是剥除标记后的**原样子串**；同一段里同一个词第 N 次强调 → `occurrence: N`。
- 斜体书名/外文词如果就是强调，照此处理；纯排版用的斜体（如英文刊名）也不特殊对待，统一按强调记。
- 正文**不得残留** `**` / `*` 标记（validate_import.py 硬门禁）。

## 5. 旁文

| 字段 | 口径 |
|---|---|
| `preface` | 原文小序 / 题记 / 问句（`Q．…`），无则 `null`。渲染为朱砂竖线小序 |
| `postscript` | 原文尾评 / 后记 / 跋 / 编后注 / 要保留的脚注，无则 `null`。渲染为暖纸底块尾评 |
| `source.type` | `url` / `book` / `document` / `text`（自由字符串，落 `source_type`） |
| `source.reference` | 底本信息，卡片底部小字。URL 写网址；纸质书写「《书名》版本/出版社/页码」。**尽量填** |
| `source.retrieved_at` | 抓取日期 `YYYY-MM-DD`（仅记录，App 不入库） |

## 6. 起草注疏（annotations）

- 每篇 **3–8 条**，挑真正需要解释的：专业术语、生僻字词、典故、人名地名、时代背景。
- `explanation` **15–48 字**（App 硬限 2..=48，气泡宽 180px）：优先术语释义，背景压成一句。
- `target` 三选一：
  - `body` —— 锚在正文某段，**必须同时给 `paragraph_index`**（0 基，指 `paragraphs` 下标）；
  - `title` —— 锚定文本 = `title + " " + (subtitle ?? "")`，`paragraph_index` 写 `null`；
  - `preface` —— 锚定文本 = `preface`，`paragraph_index` 写 `null`。
- `term` 必须是锚定文本里的**原样子串**（别把全角标点换半角、别补字）。
- `occurrence` 1 基：该词在**该段内**第几次出现（非重叠匹配）。
- `phonetic`：生僻字必配（`荇 xìng` 只填 `xìng`），普通词 `null`。

## 7. 自校验（必跑，不过不写文件）

```bash
python3 <skill>/scripts/validate_import.py <json 路径>
```

两部分：

- **契约（硬门禁）**：必填/长度/枚举/分阕边界/注疏锚定/释义 2–48 字/系列与序号/**结构标记**（`headings` 段索引合法、`emphases` 锚定命中且 `occurrence` ≥ 1、正文无残留 `**` 标记）—— 与 App 端 `import_user_doc` 同口径。
- **格式体检（硬门禁 + 提示）**：正文残留脚注编号 → ✗ 直接失败；≤10 字段占比、重复 ≥3 次短行、
  最长段、首尾段预览 → ⚠ 提示，**必须写进第 9 步汇报**。

报错就回源文件定位重跑，**不要放宽脚本**。注疏锚定失败最常见的原因是「term 顺手改了标点」或
「paragraph_index 差了 1（0 基）」；体检里「短段占比过高」通常是标题/图注没清干净。

## 8. 写文件

- 目录：`~/Documents/藏书册导入/`（不存在则 `mkdir -p`）。
- 文件名：`<作者>-<篇名>.json`，去标点与空白，长度 ≤40 字符，重名加 `-2`。
- 编码 UTF-8，2 空格缩进，`ensure_ascii=false`。
- 只写导入契约里的字段；`id` / `char_count` / `layout_tier` / `target_width_px` 由 App 计算，**不要写**。

最小合法样例：

```json
{
  "title": "记承天寺夜游",
  "subtitle": "苏轼小品",
  "author": "苏轼",
  "era_or_period": "宋",
  "category": "prose",
  "preface": "元丰六年，谪居黄州。",
  "paragraphs": ["元丰六年十月十二日夜，解衣欲睡，月色入户，欣然起行。", "庭下如积水空明，水中藻荇交横，盖竹柏影也。"],
  "stanza_breaks": null,
  "headings": null,
  "emphases": [{ "paragraph_index": 1, "term": "积水空明", "occurrence": 1 }],
  "postscript": "记游之小品，最见襟怀。",
  "source": { "type": "url", "reference": "https://example.com/ji-cheng-tian-si-ye-you", "retrieved_at": "2026-12-01" },
  "annotations": [
    { "target": "body", "paragraph_index": 0, "term": "元丰六年", "occurrence": 1, "phonetic": null, "explanation": "宋神宗年号，公元一〇八三年，苏轼谪居黄州" },
    { "target": "body", "paragraph_index": 1, "term": "藻荇", "occurrence": 1, "phonetic": "zǎo xìng", "explanation": "水草，藻与荇菜，借指水中交横的竹柏影" },
    { "target": "title", "paragraph_index": null, "term": "承天寺", "occurrence": 1, "phonetic": null, "explanation": "黄州城南古寺，苏轼谪居时常与张怀民夜游" }
  ]
}
```

## 9. 汇报

```
已生成：（文件路径）
- 篇目：《X》（author，era/period，category）
- 正文：N 段 / M 字 → 档位 Tier {S/M/L}
- 清洗：分隔线 / 脚注块 / 脚注编号 / 删掉的短行 各多少条；删掉的短行逐条列出
- 结构：小标题 N 段（索引 …）/ 强调 N 处（term …）；正文无残留 `**` 标记
- 旁文：preface 有/无，postscript 有/无，底本 source.reference
- 注疏 N 条：term1（音） / term2 / …
- 体检：≤10 字段占比 / 重复短行 / 最长段（脚本 ⚠ 行原样带上）
- 待人工过目：explanation 文案、phonetic 注音、删掉的图注是否误删
下一步：App「合集 → 我的 → 导入文件」选中该 JSON（默认打开 ~/Documents/藏书册导入/，可多选）
```

## 10. 必须停下来问用户的情形

- 正文抓不到 / 只有摘要且无法确认正文（不得用摘要冒充正文）
- `title` 或 `author` 无法确定且用户未授权留空 / 填「佚名」
- 清洗拿不准：短行到底是小标题/图注还是正文（小标题应保留进 `headings`；漫画台词、独立成行的金句视情况保留）
- 目录候选里混着正文表格/列表（如数据表），删与不删影响内容
- 短段占比 > 15% 或脚注编号清不干净：说明源格式超出已知模式，先报样本
- 一次导 3 篇以上：先报清单（篇目 / 字数 / 档位预估 / 疑似噪声行数）
- 用户要求改动 App 端校验或契约（本 skill 不改代码，只产出 JSON）
