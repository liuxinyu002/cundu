# raw-corpus — 策展原始语料（Phase 2 首批 60 篇 + 增补 1 篇，现 61 篇）

> 本目录是 ETL 流水线（`scripts/validate-and-build-db.ts`）的**唯一输入**。
> 原始底本均为繁体（`script: "traditional"`）或重译稿（`"simplified"`），
> 简体化、拆行、标点规整等一律由 ETL 六道工序完成——本目录**不做**任何简体化。

## 配比（Phase 2 首批 + 增补，共 61 篇）

| 档位 | 策展目标 | 实际 | 明细 |
|---|---|---|---|
| Tier S 22 | 绝句 12 / 小令 6 / 清言 4 | 22 ✓ | 五绝 8 + 七绝 4；小令 6（均单页/分阕）；清言 4 |
| Tier M 22 | 律词 10 / 山水小品 8 / 现代短章 4 | **19**（−3） | 七律 4 + 中长调 6；山水小品 8；现代短章 1 + （见偏差②） |
| Tier L 16 | 叙事散文 6 / 世界短篇 5 / 志怪 5 | **20**（+4） | 叙事散文 6；世界短篇 6（含增补曼斯菲尔德《布里尔小姐》）；志怪 5 |

## 底本与合规（rights_status 全部可溯源）

| 来源 | 用途 | rights_status |
|---|---|---|
| `chinese-poetry/chinese-poetry`《唐詩三百首》json（繁體底本） | 绝句 12 + 七律 4 | `public_domain` |
| 中文维基文库（四部丛刊/四库全书本等，繁體） | 小令、律词、山水小品、志怪、清言 | `public_domain` |
| 中文维基文库扫描转写页（1948《魯迅全集》、1924《蹤跡》等） | 现代散文 | `public_domain`（作者均逝世满 50 年：魯迅 1936 / 朱自清 1948 / 蕭紅 1942） |
| de/en/ru/ja 维基文库 + Project Gutenberg 公版原文 | 世界短篇底本（卡夫卡 1924 / 王尔德 1900 / 契诃夫 1904 / 芥川 1927 / 欧·亨利 1910 / 曼斯菲尔德 1923） | `original`（寸读编辑部重译，`translator` 已署） |

红线遵守：无现代网文抓取；未采用任何现代出版社「今注今译」；所有注疏为策展自研浓缩。

## raw 文件格式

```jsonc
{
  "id": "poem_tang_wangwei_luzhai",      // ^[a-z0-9_]+$
  "category": "poem",                     // poem | prose | story
  "era_or_period": "唐",
  "author": "王維",                        // 繁体，随工序2 转换
  "title": "鹿柴", "subtitle": null, "translator": null,
  "script": "traditional",                // traditional → 工序2 OpenCC；simplified → 跳过
  "genre_note": "五言絕句",                // 仅策展元数据，不入库
  "split_style": "couplet",               // couplet → 工序1 一联一行拆为一句一行；none → 不拆
  "source_reference": "…",                // 底本出处（入库必填）
  "rights_status": "public_domain",
  "preface": null, "postscript": null,
  "raw_paragraphs": ["…一聯一行…"],        // 清言的评点行（「某曰：…」）留在正文，工序3 分离
  "annotations": [{ "target", "paragraph_index", "term", "occurrence", "phonetic", "explanation" }]
}
```

`_computed`（char_count / layout_tier / target_width_px / content_hash）由 ETL 计算并注入，
raw 文件不携带。

## 策展规则（与 DATA.md 工序的分工）

1. **异文**：以 wikisource 底本正字为准（如 卜算子「只有香如故」、念奴嬌「談笑處」）；
   通行本异文在 `source_reference` 注明。唯一例外：水調歌頭「又恐瓊樓玉宇」从通行（与
   DATA.md §3.1 示例一致）。
2. **注本评点**：聊斋卷页混入的〔何评〕〔冯评〕〔方评〕等清人评点模板**整体剔除**（非
   蒲松龄原文）；《异史氏曰》为原作保留在正文。幽梦影评点（原书内容）保留，限取前两条
   （S 档 60 字门禁），由工序3 分离至 `postscript`。
3. **选段**：社戲（月夜行船·归航）、火燒雲（第一章）为明确标注的选段，`subtitle` 声明。
4. **落款清理**：删除底本版式残留（如 承天寺「黃州團練副使蘇某書」、匆匆「三　二八」），
   保留作品自带日期行（野草各篇末「（一九二五年…）」）。
5. **档位判据**：`char_count = preface + paragraphs + postscript 的非空白字符数（含标点）`。
   五言律诗（40 字）按此判据归 S，故 Tier M 律诗仅取七律（64 字）；见偏差①。

## 偏差记录（对 DATA.md §7 配比）

1. **律诗归 M 的前提是字数含标点**。含标点时五律 48 < 60 归 S，故本批不选五律。
2. **现代短章仅 1 篇落在 M（狗的駁詰 229 字）**：立論 327 / 墓碣文 368 / 臘葉 406 按
   含标点判据均为 L。简体公版短章（60–300 字含标点）在维基文库可用池中极少，暂以 3 篇
   L 档鲁迅散文诗补位，Tier M 实为 19、Tier L 实为 20（含增补曼斯菲尔德）。P7 扩至 120 篇时再补齐。
3. 河中石兽（266 字）按判据归 M，志怪 L 档改选阅微草堂笔记卷十六「狐友」（405 字，
   选本拟题）。

## 人工复核清单（工序5 LLM 产出物）

构建时生成 `scripts/review-list-<date>.md`，需人工过目的项：
- 6 篇世界短篇重译全文（rights_status=original，署名寸读编辑部）
- 全部注疏释义（15–48 字门禁已由 Zod 强制，语义准确性需人审）
- phonetic 注音（LLM 标注，重点核 生僻字/多音字）
- 清言评点「限取两条」的取舍
