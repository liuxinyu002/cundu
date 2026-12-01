---
name: cundu-import
description: 把网页文章或文本文档整理成藏书册「我的」可导入的 JSON（自存文字，可带注疏气泡、小序、尾评、底本信息），产出到 ~/Documents/藏书册导入/。用户给出 URL、文档路径、粘贴正文，或说「导入 / 剪藏 / 整理成导入 JSON」时使用。
allowed-tools:
  - Read
  - Write
  - Bash
  - Glob
  - Grep
---

# 藏书册导入（cundu-import）

用户只给 **URL / 文档路径 / 正文** 之一，本 skill 产出**一个符合导入契约的 JSON 文件**，
用户在 App 的「我的 → 导入文件」选中它即可成为一篇带注疏的自存文字。

边界：导入内容是**个人私有阅读**，只存本地用户数据目录，不进策展库、不进每日推荐，
**不受公版红线约束**（现代文章、博客、专栏都可以导入）。但正文必须逐字来自源，不得改写。

权威依据：`docs/data.md` §6（注疏契约，App 端 Rust 校验从此而来）、
`openspec/changes/add-user-doc-import/design.md`（D2 导入契约、D7 本 skill 流程）。
本文件是产出入参的完整口径，不需要再读别的文档即可动手。

## 0. 铁律

1. **正文逐字来自抓取/读取结果**：不改写、不缩写、不翻译、不补全残句。清洗只删页面噪声
   （导航、评论、推荐位、订阅引导、版权尾巴），不动正文。
2. **注疏必须真实锚定**：每条 `term` 在 `target` 文本中非重叠出现次数 ≥ `occurrence`，
   第 6 步脚本自校验不过就不准写文件（App 端会更严格地再拒一次）。
3. **一次一篇**：多篇分别产出多个文件，不合并。
4. **必填缺失先问用户**：`title` / `author` 拿不到就问，不要自行编造或塞「佚名」蒙混
   （用户明确同意除外）。
5. **不改 App 代码、不改既有导入数据**：本 skill 只写 JSON 文件。

## 1. 输入分流

| 用户提供 | 动作 |
|---|---|
| **URL** | `curl -sSL --max-time 30 --retry 2 -o /tmp/cundu-src.html "<URL>"`。代理**仅在用户提供时**设 `https_proxy=$USER_PROXY`，缺省直连。抓回后按「正文抽取」取正文 |
| **本地文档**（.txt / .md / .html） | `Read` 读文件；.html 同样走正文抽取 |
| **纯文本** | 直接进第 2 步 |

正文抽取（无 readability 依赖时的稳妥做法）：优先 `<article>` / `<main>` 容器；否则取文本密度
最高的 `<div>`；剥掉 `<script> <style> <nav> <header> <footer> <aside> <form> <figure>`；
保留 `<p> <h1-h3> <blockquote> <li>` 的文本，按块级标签断段；最后 HTML 实体反转义。

抓取失败（403 / 付费墙 / 需登录 / 空正文）→ **停下来报告**，请用户把正文贴进来，不得用
摘要或搜索片段凑正文。

## 2. 元信息与正文

| 字段 | 口径 |
|---|---|
| `title` | 文章标题（≤200 字）。网页取 `<h1>` 或 `og:title`，去掉站点名尾巴 |
| `subtitle` | 副标题 / 栏目名 / 选段说明，无则 `null` |
| `author` | 作者名（≤100 字）。网页取 `meta[name=author]` / 文首署名；外国作者可按原文或通行译名 |
| `era_or_period` | 朝代或时期（「唐」「宋」「现代」「2024」），无则 `null` |
| `translator` | 译者，无则 `null` |
| `category` | `poem` / `prose` / `story`。诗/词/曲 → `poem`（居中 + 分阕星标 + 联句同行）；古文/散文/随笔/评论/现代白话文 → `prose`（左对齐）；小说/叙事故事 → `story`。**拿不准就用 `prose`** |
| `paragraphs` | 正文段落数组，≥1 段，逐字 |

## 3. 拆分段落

- 散文：按原文自然段一段一项；段内换行压成空格或直接去掉（App 按段渲染）。
- 诗词：**一行一段**（出句、对句各自成段），App 会自动把等长偶数段并排成联句。
- 段落不要留空串、不要带首尾空白。
- `stanza_breaks`：分阕/分节处的**段索引数组**（0 基，含义是「第 N 段之后留白」），
  必须满足 `index < paragraphs.length - 1`；不分的就写 `null`。

## 4. 旁文

| 字段 | 口径 |
|---|---|
| `preface` | 原文自带的小序 / 题记 / 编者按（若它被算进正文就先从 `paragraphs` 里挪出来）。无则 `null`。渲染为朱砂竖线小序 |
| `postscript` | 原文尾评 / 后记 / 跋 / 编后注。无则 `null`。渲染为暖纸底块尾评 |
| `source.type` | `url` / `book` / `document` / `text`（自由字符串，仅落 `source_type`） |
| `source.reference` | 底本信息，卡片底部小字展示。URL 导入写网址；纸质书/文档写「《书名》版本/出版社/页码」。**尽量填**，这是唯一的来源凭证 |
| `source.retrieved_at` | 抓取日期 `YYYY-MM-DD`（仅记录，App 不入库） |

## 5. 起草注疏（annotations）

- 每篇 **3–8 条**，挑真正需要解释的：专业术语、生僻字词、典故、人名地名、时代背景。
- `explanation` **15–48 字**（App 硬限 2..=48，气泡宽 180px）：优先术语释义，背景补充压成一句话。
  需要长篇背景就写进 `postscript`（但那不是 agent 自动生成的产物）。
- `target` 三选一：
  - `body` —— 锚在正文某段，**必须同时给 `paragraph_index`**（0 基，指 `paragraphs` 下标）；
  - `title` —— 锚定文本 = `title + " " + (subtitle ?? "")`，`paragraph_index` 写 `null`；
  - `preface` —— 锚定文本 = `preface`，`paragraph_index` 写 `null`。
- `term` 必须是锚定文本里的**原样子串**（不要把全角标点换成半角、不要补字）。
- `occurrence` 1 基：该词在**该段内**第几次出现（含标点按原样计数，非重叠匹配）。
- `phonetic`：生僻字必配（如「荇 xìng」只填 `xìng`），普通词写 `null`。
- 同一段多个注疏词条互不冲突；同词条不要重复。

## 6. 自校验（必跑，不过不写文件）

把下面的脚本写到 `/tmp/cundu_import_validate.py`，再 `python3 /tmp/cundu_import_validate.py <json 路径>`。
它复刻 App 端 `import_user_doc` 的校验口径；任何一条失败都会打印原因并以非零码退出。

```python
#!/usr/bin/env python3
"""藏书册导入 JSON 自校验（与 App 端 import_user_doc 校验同口径）"""
import json, sys

MAX_DOC_CHARS, MAX_TITLE, MAX_AUTHOR = 200_000, 200, 100
CATEGORIES = {"poem", "prose", "story"}

def fail(msg):
    print(f"✗ {msg}")
    sys.exit(1)

def main(path):
    doc = json.load(open(path, encoding="utf-8"))
    title = str(doc.get("title") or "").strip()
    author = str(doc.get("author") or "").strip()
    if not title: fail("缺少必填项：title")
    if len(title) > MAX_TITLE: fail(f"标题过长（{len(title)} > {MAX_TITLE}）")
    if not author: fail("缺少必填项：author")
    if len(author) > MAX_AUTHOR: fail(f"作者过长（{len(author)} > {MAX_AUTHOR}）")
    paras = doc.get("paragraphs") or []
    if not paras: fail("缺少必填项：paragraphs")
    paras = [str(p).strip() for p in paras]
    if any(not p for p in paras): fail("正文存在空段落")
    chars = sum(len("".join(p.split())) for p in paras)
    if chars > MAX_DOC_CHARS: fail(f"内容过长（{chars}）")
    cat = (doc.get("category") or "prose").strip() or "prose"
    if cat not in CATEGORIES: fail(f"category 非法：{cat}")
    breaks = doc.get("stanza_breaks") or []
    for b in breaks:
        if b < 0 or b >= len(paras) - 1: fail(f"stanza_breaks 索引 ({b}) 超出有效段落边界")
    sub, pre = (doc.get("subtitle") or ""), (doc.get("preface") or "")
    for i, ann in enumerate(doc.get("annotations") or [], 1):
        term, expl = ann.get("term") or "", ann.get("explanation") or ""
        occ = ann.get("occurrence", 1)
        if not 2 <= len(expl) <= 48: fail(f"第 {i} 条「{term}」释义 {len(expl)} 字，需 2–48 字")
        if not term.strip(): fail(f"第 {i} 条注疏 term 为空")
        if not isinstance(occ, int) or occ < 1: fail(f"第 {i} 条「{term}」occurrence 需为正整数")
        target = ann.get("target", "body")
        if target == "title":
            src = f"{title} {sub}"
        elif target == "preface":
            src = pre
        elif target == "body":
            idx = ann.get("paragraph_index")
            if not isinstance(idx, int) or not 0 <= idx < len(paras):
                fail(f"第 {i} 条「{term}」paragraph_index ({idx}) 越界或缺失")
            src = paras[idx]
        else:
            fail(f"第 {i} 条 target 非法：{target}")
        n = src.count(term)
        if n < occ: fail(f"第 {i} 条「{term}」在 {target} 中仅出现 {n} 次，无法锚定第 {occ} 次")
    print(f"✓ 通过：{len(paras)} 段 / {chars} 字 / {len(doc.get('annotations') or [])} 条注疏")

if __name__ == "__main__":
    main(sys.argv[1])
```

注疏锚定失败最常见的原因是「term 顺手改了标点」或「paragraph_index 差了 1（0 基）」，
按脚本报错定位原位改写后重跑，**不要放宽脚本**。

## 7. 写文件

- 目录：`~/Documents/藏书册导入/`（不存在则 `mkdir -p`）。
- 文件名：`<作者>-<篇名>.json`，去标点与空白，长度 ≤40 字符，重名加 `-2`。
- 编码 UTF-8，2 空格缩进，`ensure_ascii=false`（中文可读）。
- 只写导入契约里的字段；`id` / `char_count` / `layout_tier` / `target_width_px` 由 App 计算，**不要写**（写了会被忽略）。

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
  "postscript": "记游之小品，最见襟怀。",
  "source": { "type": "url", "reference": "https://example.com/ji-cheng-tian-si-ye-you", "retrieved_at": "2026-12-01" },
  "annotations": [
    { "target": "body", "paragraph_index": 0, "term": "元丰六年", "occurrence": 1, "phonetic": null, "explanation": "宋神宗年号，公元一〇八三年，苏轼谪居黄州" },
    { "target": "body", "paragraph_index": 1, "term": "藻荇", "occurrence": 1, "phonetic": "zǎo xìng", "explanation": "水草，藻与荇菜，借指水中交横的竹柏影" },
    { "target": "title", "paragraph_index": null, "term": "承天寺", "occurrence": 1, "phonetic": null, "explanation": "黄州城南古寺，苏轼谪居时常与张怀民夜游" }
  ]
}
```

## 8. 汇报

产出后向用户报告（模板）：

```
已生成：（文件路径）
- 篇目：《X》（author，era/period，category）
- 正文：N 段 / M 字 → 档位 Tier {S/M/L}
- 旁文：preface 有/无，postscript 有/无，底本 source.reference
- 注疏 N 条：term1（音） / term2 / …
- 待人工过目：explanation 文案、phonetic 注音、选段取舍
下一步：App「合集 → 我的 → 导入文件」选中该 JSON（默认打开 ~/Documents/藏书册导入/）
```

## 9. 必须停下来问用户的情形

- 正文抓不到 / 只有摘要且无法确认正文（不得用摘要冒充正文）
- `title` 或 `author` 无法确定且用户未授权留空/填「佚名」
- 原文含大量图文混排、表格、脚注，取舍影响文意（给建议：删脚注 / 保留为 postscript）
- 一次要导入 3 篇以上：先报清单（篇目 / 字数 / 档位预估）再动手
- 用户要求改动 App 端校验或契约（本 skill 不改代码，只产出 JSON）
