---
name: corpus-ingest
description: 收录新文章进入寸读语料库。用户提供 URL、篇名或完整文本之一，其余工作全部由 agent 按 skill 完成溯源取证、版权把关、策展定档、生成 raw.json、跑 ETL、汇总人工复核项。Triggers '收录', '新增文章', '加一篇', '入库', '把《X》加进去', '语料扩容', 'add to corpus'.
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
---

# 寸读语料收录（corpus-ingest）

用户只给 **URL / 篇名 / 完整文本** 之一，可能连体裁都不指明。本 skill 指导 agent
完成剩余全部工作，产出可直接通过 `pnpm build:db` 的 raw.json。

**先读再动手**（权威依据，本文件不重复其内容）：
- `docs/data.md` —— 字段契约、版权红线、ETL 工序语义
- `scripts/raw-corpus/README.md` —— 既有策展规则（异文/评点/选段/落款/档位）与偏差记录
- 任一现有 raw.json —— 字段实际写法范本

## 0. 铁律（违反即停，向用户报告）

1. **只收公版**：作者逝世满 50 年；禁现代网文、禁出版社「今注今译」出版物。
2. **繁体底本是唯一信源**：古籍类（script: `traditional`）必须提供繁体原文，
   简体化/异体字归一由 ETL 完成。**绝不手工转简**。
3. **世界短篇译文** = 寸读编辑部自译：`rights_status: "original"`、`translator: "寸读编辑部"`
   `script: "simplified"`。
4. **source_reference 必须注明底本版本**（如「《漱玉詞》（維基文庫 漱玉詞本）」）。
5. **总字数（含标点，preface+正文+postscript）≤ 3500**：超限先停下来问用户「选段还是放弃」。

## 1. 输入分流

| 用户提供 | agent 动作 |
|---|---|
| **URL**（维基文库/古腾堡等） | `curl` 抓取（需代理：`export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897`）；核对页面即公版底本页 |
| **篇名**（如「收录《岳陽樓記》」） | 自行溯源：优先中文维基文库（`https://zh.wikisource.org/wiki/…`，raw 取 `?action=raw`），选可靠版本（四部丛刊/四库全书本等）；世界作品走 Gutenberg/各语维基文库 |
| **完整文本** | 仍须溯源：确认作者/朝代/是否公版；古籍简体文本**不得直接入库**——找到对应繁体公版底本后以其为准；现代作品简体即原文（script: `simplified`） |

溯源时若找不到可溯源公版底本 → 停，向用户报告，不得自行降级。

## 2. 策展定档（agent 判断，用户未指定时）

- **category**：诗/词/曲/小令/律诗/绝句/乐府 → `poem`；古文/散文/骈文/赋/小品/清言/
  现代散文 → `prose`；志怪/传奇/笔记小说/话本/世界短篇 → `story`。
- **era_or_period**：朝代名（唐/宋/明/清/两晋…），现代作品「现代」；
  id 中用拼音：`tang/song/ming/qing/liang/mod`，外国 `world`。
- **id / 文件名**：`{category}_{era拼音}_{作者拼音}_{篇名拼音}`，如
  `prose_song_fanyanwenyan_yangyanglouti`。与文件名一致，唯一。
- **title / subtitle**：词 → 词牌为 title、词题为 subtitle；选段在 subtitle 声明
  （如「月夜行船·歸航（選段）」）；无则 `null`。
- **split_style**：底本为「一联一行」句式（律诗、对联式）→ `couplet`，其余 `none`。
  注意 raw_paragraphs 保持底本行式，声明 couplet 后 ETL 才会拆成一句一行。
- **preface**：作品自带小序（如「并序」）独立为 preface；无则 `null`。
- **postscript**：原作自带评点可入 postscript（清人评点〔何评〕〔冯评〕等**剔除**）；
  「某曰：」式眉批段落直接留在 raw_paragraphs，ETL 工序3 会自动分离。
- **_stanza_breaks**：词分阕处（段索引数组，`[2]`=第 2 段后空行）；无则 `null`。
- **落款/版式残留**：删除（如「黃州團練副使蘇某書」）；作品自带日期行保留。
- **异文**：以所选底本正字为准，通行本异文在 source_reference 注明。
- **池健康提示**：story 池最小（10 篇），14 日不重复窗口最先在 story 排空——
  用户未指定体裁时若 story 池仍薄，主动提示优先补 story。

## 3. 注疏起草（annotations）

- 每篇 2~6 条，挑真正生僻/易误读/有文化负载的词；`explanation` 15–48 字（Zod 门禁）；
  写成策展自研浓缩，**不得抄「今注今译」**。
- `paragraph_index` **以工序1拆行后的正文行序为准（0 基）**：
  couplet 底本 4 行拆成 8 行，注落在拆后行号（现有语料实证）；
  `target: "title"/"preface"` 时为 `null`。
- `term`/`explanation` 给繁体（script=traditional 时 ETL 随流水线转换）；
  `occurrence` 为该词在该行中第几次出现（1 基）。
- 生僻字必配 `phonetic`（如「魑」），多音字存疑时也标。ETL 会自动检查
  [魑魅魍魎饕餮龘爨] 无注音，但检查表有限——不要依赖它兜底。

## 4. 写文件 → 跑 ETL

1. 写入 `scripts/raw-corpus/{category}/{id}.raw.json`（严格按 raw 文件格式，
   见 README §raw 文件格式；不携带 `_computed`）。
2. `pnpm build:db`。**任何阻断信息都会指明篇目与原因**（>3500 字、残卷□、Zod 校验失败），
   按提示修 raw 后重跑；不要改 ETL 代码来迁就数据。
3. 全绿后打开 `scripts/review-list-<date>.md`，摘出本次新增的待人审项。

## 5. 预览新增效果（三步舞）

每日队列是快照表：works 变更会在启动时触发迁移并**清空重洗** daily_queue，
新增作品入池但**不保证当日出现**。要在今日推荐中看到新作品：

1. 启动一次 app（`pnpm tauri dev`），日志出现「works 底本变更…」即迁移完成，退出；
2. `pnpm seed:queue -- --work {id}` —— 把今日队列中**同体裁最靠前的槽位**换成新作品
   （不动主推位体裁轮转 poem→prose→story；若新篇体裁恰逢轮值主推日，则直接成为主推荐）；
3. 再启动 app，今日推荐即见新作品。

- 顺序不能反：先种入再启动会被迁移冲掉；下次语料再变更时当日队列再次重洗，属预期行为。
- 脚本只写用户侧 `daily_queue`（`~/Library/Application Support/com.cundu.app/corner_read.db`），
  不碰 works；`--slot 0..4 / --date / --db` 选项见 `scripts/seed-queue.ts` 头注。

## 6. 汇报与提交

向用户汇报（模板）：

```
已收录《X》（id，category，era）：
- 底本：source_reference（rights_status）
- 字数 N（含标点）→ Tier {S/M/L}，宽 {240/340/380}px
- 注疏 N 条：term1（音）/ term2 / …
- 待人工过目：explanation 文案、phonetic 注音、〔选段取舍/评点取舍〕
- 队列影响：池子 变化（如 story 10→11）；下次重启 app 自动迁移入池
```

用户对复核项表态后（或按用户指示直接提交）：`find . -name "._*" -not -path
"./node_modules/*" -not -path "./.git/*" -delete` 清理 AppleDouble，再
`git add scripts/raw-corpus scripts/review-list-*.md src-tauri/resources/corner_read.db`
提交（DB 与复核清单随数据一起入库）。

## 7. 必须停下来问用户的情形

- 底本不可溯源 / 版权存疑（逝世年查不到、出版物流）
- 总字数 > 3500：选段（选哪段给出建议）还是放弃
- 体裁归属两可（如赋、骈文介于 poem/prose 的边界作品）
- 异文与通行本差异大、底本版本需要拍板
- 重译涉及原文仍存版权（如 20 世纪后半作者）
- 批量收录超过 5 篇：先报清单（id/体裁/字数/档位预估）再动手
