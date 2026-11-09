/*
 * scripts/validate-and-build-db.ts — ETL 主流水线（Phase 2）
 *
 * raw-corpus 各体裁目录下的 *.raw.json → 工序1-6 → WorkCorpusSchema 全量校验 → _computed
 *   → better-sqlite3 生成 corner_read.db（DATA.md §5 SQL）→ 复制到 src-tauri/resources/
 *   → 输出人工复核清单 scripts/review-list-<date>.md
 *
 * 任何断言失败即 process.exit(1)，不产出半成品。
 */
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { WorkCorpusSchema, ComputedSchema, type WorkCorpus } from "./lib/schema";
import { computeAll, corpusHash, TIER_WIDTH } from "./lib/compute";
import {
  convertScript,
  collectLoanCandidates,
  isFragment,
  MAX_CHAR_COUNT,
  normalizeParagraphs,
  normalizeQuotes,
  normalizeTitleFields,
  separatePostscript,
  splitCoupletParagraphs,
  stripInlineMarks,
} from "./lib/steps";

const ROOT = new URL("..", import.meta.url).pathname;
const RAW_DIR = join(ROOT, "scripts", "raw-corpus");
const DB_OUT = join(ROOT, "scripts", "build", "corner_read.db");
const RES_OUT = join(ROOT, "src-tauri", "resources", "corner_read.db");

interface RawPiece {
  id: string;
  category: "poem" | "prose" | "story";
  era_or_period: string | null;
  author: string;
  title: string;
  subtitle: string | null;
  translator: string | null;
  script: "traditional" | "simplified";
  genre_note: string;
  split_style: "couplet" | "none";
  source_reference: string;
  rights_status: "public_domain" | "licensed" | "original";
  preface: string | null;
  postscript: string | null;
  raw_paragraphs: string[];
  annotations: Array<{
    target: "body" | "title" | "preface";
    paragraph_index: number | null;
    term: string;
    occurrence: number;
    phonetic: string | null;
    explanation: string;
  }>;
  rhythmic?: string;
  _stanza_breaks?: number[] | null;
}

interface CurationIssue {
  id: string;
  kind: string;
  detail: string;
}

const issues: CurationIssue[] = [];
const loanReview: { id: string; term: string; note: string }[] = [];

function fail(msg: string): never {
  console.error(`\n✗ ETL 阻断: ${msg}`);
  process.exit(1);
}

function loadRaw(): RawPiece[] {
  const files: string[] = [];
  for (const dir of readdirSync(RAW_DIR)) {
    const full = join(RAW_DIR, dir);
    if (!statSync(full).isDirectory()) continue; // README.md 等
    for (const f of readdirSync(full)) {
      if (f.startsWith("._") || !f.endsWith(".raw.json")) continue; // exFAT AppleDouble 防御
      files.push(join(full, f));
    }
  }
  if (files.length === 0) fail("raw-corpus 为空");
  return files
    .map((f) => JSON.parse(readFileSync(f, "utf8")) as RawPiece)
    .sort((a, b) => a.id.localeCompare(b.id));
}

function processPiece(raw: RawPiece): WorkCorpus {
  // 工序 1：一联一行 → 一句一行
  const split =
    raw.split_style === "couplet" ? splitCoupletParagraphs(raw.raw_paragraphs) : [...raw.raw_paragraphs];

  // 工序 2：繁简转换（繁体底本为唯一信源；注疏释义/词条同流水线转换）
  const conv = (s: string | null): string | null => {
    if (s === null) return null;
    const out = raw.script === "traditional" ? convertScript(s) : s;
    return applyInlineMarks(out);
  };
  const applyInlineMarks = (s: string) => stripInlineMarks(s); // 工序3 的剥离前置到字段级

  // 工序 3a：残卷剔除
  const converted = split.map((p) => conv(p)!);
  if (isFragment(converted)) fail(`[${raw.id}] 残卷缺字（□），请检查底本`);
  const convPreface = conv(raw.preface);

  // 工序 3b：眉批分离（「某曰：」段落 → postscript）
  const sep = separatePostscript(converted, conv(raw.postscript));

  // 工序 4：词牌/词题/小序归一化
  const { title, subtitle, preface } = normalizeTitleFields({
    ...raw,
    title: conv(raw.title)!,
    subtitle: conv(raw.subtitle),
    preface: convPreface,
  });

  // 工序 6：排印规整（引号/省略号/破折号/段首空格）
  const paragraphs = normalizeParagraphs(sep.body);
  const postscript = sep.postscript ? normalizeTypographyText(sep.postscript) : null;
  const annotations = raw.annotations.map((a) => ({
    ...a,
    term: conv(a.term)!,
    explanation: normalizeQuotes(conv(a.explanation)!),
  }));

  // 注音提取检查（工序5 半自动）：生僻词条应有 phonetic
  for (const a of annotations) {
    if (!a.phonetic && /[魑魅魍魎饕餮龘爨]/.test(a.term)) {
      issues.push({ id: raw.id, kind: "phonetic-missing", detail: a.term });
    }
  }

  // 通假字待审词条
  const fullText = paragraphs.join("") + (postscript ?? "");
  for (const c of collectLoanCandidates(fullText, annotations.map((a) => a.term))) {
    loanReview.push({ id: raw.id, term: c.term, note: c.note });
  }

  const work = {
    id: raw.id,
    title,
    subtitle,
    author: conv(raw.author)!,
    era_or_period: raw.era_or_period ? conv(raw.era_or_period) : null,
    translator: raw.translator,
    category: raw.category,
    preface,
    paragraphs,
    stanza_breaks: raw._stanza_breaks ?? null,
    postscript,
    estimated_read_minutes: 1, // 由 _computed 后回填
    annotations,
    source_reference: raw.source_reference,
    rights_status: raw.rights_status,
  };

  // 工序 6 门禁：总字数 > 3500 阻断
  const computed = computeAll({ ...work, postscript } as WorkCorpus);
  if (computed.char_count > MAX_CHAR_COUNT) {
    fail(`[${raw.id}] 总字数 ${computed.char_count} > ${MAX_CHAR_COUNT}（策展需精简或改选段）`);
  }

  const validated = WorkCorpusSchema.parse({
    ...work,
    estimated_read_minutes: Math.max(1, Math.min(15, Math.ceil(computed.char_count / 350))),
  });
  ComputedSchema.parse(computed);
  return { ...validated, _computed: computed } as WorkCorpus & { _computed: unknown };
}

function normalizeTypographyText(s: string): string {
  return normalizeParagraphs([s])[0];
}

/* ---------------- SQL（DATA.md §5 原样执行） ---------------- */

const DDL = `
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

CREATE TABLE daily_queue (
    date_key TEXT NOT NULL,
    queue_order INTEGER NOT NULL,
    work_id TEXT NOT NULL REFERENCES works(id),
    is_main_pick_viewed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (date_key, queue_order)
);
`;

function buildDb(works: (WorkCorpus & { _computed: unknown })[]): string {
  mkdirSync(join(ROOT, "scripts", "build"), { recursive: true });
  const db = new Database(DB_OUT);
  db.exec(`DROP TABLE IF EXISTS daily_queue;
DROP TABLE IF EXISTS user_work_state;
DROP TABLE IF EXISTS works;`);
  db.exec(DDL);
  const ins = db.prepare(`
    INSERT INTO works (
      id, title, subtitle, author, era_or_period, translator, category, preface,
      paragraphs_json, stanza_breaks_json, postscript, annotations_json,
      estimated_read_minutes, source_reference, rights_status,
      char_count, layout_tier, target_width_px, content_hash
    ) VALUES (
      @id, @title, @subtitle, @author, @era_or_period, @translator, @category, @preface,
      @paragraphs_json, @stanza_breaks_json, @postscript, @annotations_json,
      @estimated_read_minutes, @source_reference, @rights_status,
      @char_count, @layout_tier, @target_width_px, @content_hash
    )`);
  const tx = db.transaction((rows: unknown[]) => {
    for (const r of rows) ins.run(r);
  });
  tx(
    works.map((w) => {
      const c = w._computed as { char_count: number; layout_tier: string; target_width_px: number; content_hash: string };
      return {
        id: w.id,
        title: w.title,
        subtitle: w.subtitle,
        author: w.author,
        era_or_period: w.era_or_period,
        translator: w.translator,
        category: w.category,
        preface: w.preface,
        paragraphs_json: JSON.stringify(w.paragraphs),
        stanza_breaks_json: w.stanza_breaks ? JSON.stringify(w.stanza_breaks) : null,
        postscript: w.postscript,
        annotations_json: JSON.stringify(w.annotations),
        estimated_read_minutes: w.estimated_read_minutes,
        source_reference: w.source_reference,
        rights_status: w.rights_status,
        char_count: c.char_count,
        layout_tier: c.layout_tier,
        target_width_px: c.target_width_px,
        content_hash: c.content_hash,
      };
    }),
  );
  const hash = corpusHash(works as never);
  db.close();
  return hash;
}

/* ---------------- 人工复核清单 ---------------- */

function writeReviewList(works: (WorkCorpus & { _computed: unknown })[], hash: string): void {
  const date = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# 语料人工复核清单（生成于 ${date}，corpus hash ${hash}）`,
    "",
    "> 由工序5 输出：LLM 批处理产物 + 待审词条。人工确认后无需修改本文件，",
    "> 直接修正 raw-corpus 源文件并重跑 `pnpm build:db`。",
    "",
    "## 一、世界短篇重译（rights_status=original，全文过目）",
    "",
  ];
  for (const w of works) {
    if (w.rights_status !== "original") continue;
    lines.push(`### ${w.title} · ${w.author}（${w.translator}）`);
    lines.push(`> 底本：${w.source_reference}`);
    lines.push("");
    for (const p of w.paragraphs) {
      lines.push(p);
      lines.push("");
    }
  }
  lines.push("## 二、注疏释义（15–48 字门禁已过，语义准确性人审）");
  lines.push("");
  for (const w of works) {
    if (w.annotations.length === 0) continue;
    lines.push(
      `- **${w.title}**（${w.author}）：` +
        w.annotations.map((a) => `「${a.term}」${a.phonetic ?? ""}=${a.explanation}`).join("；"),
    );
  }
  if (loanReview.length > 0) {
    lines.push("", "## 三、通假字/古音字待审词条（未自动入库）", "");
    for (const c of loanReview) {
      lines.push(`- [${c.id}] 「${c.term}」：${c.note}`);
    }
  }
  if (issues.length > 0) {
    lines.push("", "## 四、其他待审项", "");
    for (const i of issues) lines.push(`- [${i.id}] ${i.kind}: ${i.detail}`);
  }
  writeFileSync(join(ROOT, "scripts", `review-list-${date}.md`), lines.join("\n"));
}

/* ---------------- main ---------------- */

function main(): void {
  const raws = loadRaw();
  console.log(`读取 raw 语料 ${raws.length} 篇`);

  const ids = new Set<string>();
  for (const r of raws) {
    if (ids.has(r.id)) fail(`重复 id: ${r.id}`);
    ids.add(r.id);
  }

  const works = raws.map(processPiece);
  for (const w of works) {
    // Zod 校验含锚点断言；任何失败直接抛出 → 阻断
    WorkCorpusSchema.parse(w);
  }
  console.log(`Zod 全量校验通过：${works.length} 篇`);

  const hash = buildDb(works);
  mkdirSync(join(ROOT, "src-tauri", "resources"), { recursive: true });
  execSync(`cp "${DB_OUT}" "${RES_OUT}"`);

  const tiers = { S: 0, M: 0, L: 0 };
  const cats = { poem: 0, prose: 0, story: 0 };
  for (const w of works) {
    const c = w._computed as { layout_tier: "S" | "M" | "L" };
    tiers[c.layout_tier]++;
    cats[w.category]++;
  }
  console.log(`入库完成: works=${works.length} tiers=${JSON.stringify(tiers)} cats=${JSON.stringify(cats)}`);
  console.log(`corpus hash: ${hash}`);
  console.log(`DB: ${RES_OUT}`);
  writeReviewList(works, hash);
  console.log("复核清单已输出 scripts/review-list-*.md");
}

main();
