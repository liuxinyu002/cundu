/*
 * ROADMAP P3「--ll-* 覆写守护」快照单测：
 *  1. tokens.css 必须保有 DESIGN §5 五个调校值（防 shadcn 重装回退）；
 *  2. 守护块存在且压过主题（:root:root / html:root body / :root:root [data-ll-scope]）；
 *  3. 墨迹确定性（DESIGN §6.1 原则 2）：同 seed 同尺寸 → 逐字节一致；
 *     不同 seed → 不同；切档重映射（同 seed 新 box）→ 确定性重绘不报错。
 *  4. recipe 常量：主线不透明度换算（0.6 × pen 0.92 ≈ 0.55）等 DESIGN 绑定值。
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runRecipe, stableStringify, type Recipe, type RunRequest } from "@/lib/ink/recipes";
import { tabsRecipe } from "@/lib/ink/recipes/tabs-ink";
import { squiggleRecipe } from "@/lib/ink/recipes/squiggle-ink";
import { separatorRecipe } from "@/lib/ink/recipes/separator-ink";
import { underlineRecipe } from "@/lib/ink/recipes/underline-ink";
import {
  CUNDU_RECIPES,
  cardFrameRecipe,
  annotUnderlineRecipe,
  stanzaStarRecipe,
  sealStampRecipe,
  unreadRingRecipe,
} from "@/lib/ink/recipes/cundu-ink";
import type { Box } from "@/lib/ink/recipes";

const tokensCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles/tokens.css"), "utf-8");

function run<P>(recipe: Recipe<P>, seed: string, w: number, h: number, params: P): ReturnType<typeof runRecipe> {
  const box: Box = { w, h, x: 0, y: 0 };
  const req: RunRequest<P> = {
    box,
    params,
    seed,
    tier: "lo",
    density: "comfortable",
    dir: "ltr",
    knobs: { wobble: 1, misreg: 1, bleed: 1, width: 1 },
  };
  return runRecipe(recipe, req);
}

describe("ink guard: tokens.css 覆写守护", () => {
  it("保有 DESIGN §5 五个调校值（seed 42 / 笔宽 1.25 / 笔压 1.25 / 曲率 1.6 / 主线不透明度 0.55）", () => {
    expect(tokensCss).toContain("--ll-seed-default: 42");
    expect(tokensCss).toContain("--ll-pen-width: 1.25px");
    expect(tokensCss).toContain("--ll-pen-pressure: 1.25");
    expect(tokensCss).toContain("--ll-jitter-amp: 1.6");
    expect(tokensCss).toContain("--ll-ink-opacity: 0.55");
  });

  it("守护块存在且映射引擎 knobs（--ll-stroke-fine 1.56 / --ll-wobble 2）与墨色/朱砂", () => {
    expect(tokensCss).toContain(":root:root");
    expect(tokensCss).toContain("--ll-stroke-fine: 1.56");
    expect(tokensCss).toContain("--ll-wobble: 2");
    expect(tokensCss).toMatch(/--ll-ink:\s*var\(--cr-ink-primary\)/);
    expect(tokensCss).toMatch(/--ll-red:\s*var\(--cr-accent-cinnabar\)/);
  });

  it("守护透明 NSPanel 宿主与语义映射（防主题块绿桌面/不透明背景回退）", () => {
    expect(tokensCss).toMatch(/html:root body\s*{[^}]*background:\s*transparent/s);
    expect(tokensCss).toMatch(/--background:\s*var\(--cr-bg-paper\)/);
    expect(tokensCss).toMatch(/--popover:\s*#231f20/i);
  });

  it("Calm 模式曲率收敛 0.5（DESIGN §6.1 原则 3）", () => {
    expect(tokensCss).toMatch(/\[data-density="calm"\]\s*{[^}]*--ll-jitter-amp:\s*0\.5/s);
  });
});

describe("ink determinism: 同 seed 同尺寸输出一致", () => {
  it.each([
    ["cardFrameRecipe", cardFrameRecipe, {}],
    ["annotUnderlineRecipe", annotUnderlineRecipe, {}],
    ["stanzaStarRecipe", stanzaStarRecipe, {}],
    ["sealStampRecipe", sealStampRecipe, {}],
    ["unreadRingRecipe", unreadRingRecipe, {}],
  ] as const)("%s：两次运行逐字节一致；换 seed 不同", (_name, recipe, params) => {
    const a = run(recipe, "s42", 340, 200, params);
    const b = run(recipe, "s42", 340, 200, params);
    expect(a.parts).toEqual(b.parts);

    const c = run(recipe, "s43", 340, 200, params);
    expect(stableStringify(a.parts)).not.toEqual(stableStringify(c.parts));
  });

  it("档位切换重映射：同 seed 不同 box → 确定性输出（各档宽度 240/340/380）", () => {
    for (const w of [240, 340, 380]) {
      const a = run(cardFrameRecipe, "42", w, 180, {});
      const b = run(cardFrameRecipe, "42", w, 180, {});
      expect(a.parts).toEqual(b.parts);
      expect(Object.keys(a.parts).length).toBeGreaterThan(0);
    }
  });

  it("pinned 参数改变副笔触输出（朱砂路径分支可达）", () => {
    const normal = run(cardFrameRecipe, "42", 340, 200, { pinned: false });
    const pinned = run(cardFrameRecipe, "42", 340, 200, { pinned: true });
    expect(stableStringify(normal.parts)).not.toEqual(stableStringify(pinned.parts));
  });
});

/* change add-text-marks：结构标记走 @looseleaf 原装组件（DESIGN §6.2 白名单扩充）。
 *  - 小标题分隔线 = separator（pencil 实笔，高 1px 宿主，铅笔灰 = 结构分层）；
 *  - 行内强调 = underline（wavy/ink/fine）；
 *  - 卡片标题下与列表行间 = squiggle（wavy/ink/fine）；
 *  - metaDivider 已迁移，不得回潮。 */
describe("ink determinism: 结构标记组件（change add-text-marks）", () => {
  it("separator 小标题分隔线：同 seed 同尺寸逐字节一致；换 seed 不同", () => {
    const params = { variant: "pencil", orientation: "horizontal" } as const;
    const a = run(separatorRecipe, "h|ud_1", 300, 1, params);
    const b = run(separatorRecipe, "h|ud_1", 300, 1, params);
    expect(a.parts).toEqual(b.parts);
    expect(stableStringify(a.parts)).not.toEqual(
      stableStringify(run(separatorRecipe, "h|ud_2", 300, 1, params).parts),
    );
  });

  it("squiggle 标题下/列表行间分隔线：同 seed 同尺寸逐字节一致；换 seed 不同", () => {
    const params = { kind: "wavy", orientation: "horizontal", tone: "ink", weight: "fine" } as const;
    const a = run(squiggleRecipe, "h|ud_1", 300, 3, params);
    const b = run(squiggleRecipe, "h|ud_1", 300, 3, params);
    expect(a.parts).toEqual(b.parts);
    expect(stableStringify(a.parts)).not.toEqual(stableStringify(run(squiggleRecipe, "h|ud_2", 300, 3, params).parts));
  });

  it("underline 行内强调：同 seed 同尺寸逐字节一致；换 seed 不同", () => {
    const params = {
      kind: "wavy",
      tone: "ink",
      weight: "fine",
      fs: 16,
      base: 14,
      xh: 8,
      cap: 12,
      desc: 3,
      ch: 20,
      first: true,
      last: true,
      n: 1,
    } as const;
    const a = run(underlineRecipe, "em|积水空明", 80, 20, params);
    const b = run(underlineRecipe, "em|积水空明", 80, 20, params);
    expect(a.parts).toEqual(b.parts);
    expect(stableStringify(a.parts)).not.toEqual(
      stableStringify(run(underlineRecipe, "em|藻荇", 80, 20, params).parts),
    );
  });

  it("CUNDU_RECIPES 不再含 metaDivider（已迁 @looseleaf/squiggle）", () => {
    expect(Object.keys(CUNDU_RECIPES)).not.toContain("metaDividerRecipe");
  });

  it("文本标记只暴露 Cundu 语义，业务代码不得裸写 looseleaf 彩色笔名", () => {
    const forbidden = /tone=["'](blue|red|green|orange|marker|pencil)["']/;
    for (const [name, src] of [
      ["AnnotatedText", annotatedTextSrc],
      ["ReadingCard", readingCardSrc],
    ] as const) {
      expect(src, `${name} 不得裸写 tone`).not.toMatch(forbidden);
    }
    // 强调 = 墨波浪；结构 = 铅笔灰实线，均取自语义常量而非魔法值
    expect(annotatedTextSrc).toContain("EMPHASIS_MARK");
    expect(readingCardSrc).toContain("STRUCTURE_RULE");
    expect(readingCardSrc).toContain("PROGRESS_MARK");
  });
});

/* 2026-11-27 藏书册窗口 UI 统一（操作者确认方案 v2）：防重装/误用回归。
 *  - 画笔色板残留（绿桌面/米色纸/橙 marker/蓝 focus/明黄系）必须被守护块压回 cr Token；
 *  - LibraryApp 必须绑定 tabs line 变体（朱砂运笔下划线），不得回退 default 变体的明黄填充；
 *  - tabs default 变体源码保留不改（不可达路径），line 变体输出禁止引用 --ll-hi；
 *  - 原生窗口必须使用 Overlay 融合标题栏 + 隐藏原生标题。 */
const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const libraryAppSrc = readFileSync(join(rootDir, "src/library/LibraryApp.tsx"), "utf-8");
const annotatedTextSrc = readFileSync(join(rootDir, "src/components/AnnotatedText.tsx"), "utf-8");
const readingCardSrc = readFileSync(join(rootDir, "src/components/ReadingCard.tsx"), "utf-8");
const libraryWindowRs = readFileSync(join(rootDir, "src-tauri/src/library_window.rs"), "utf-8");

describe("ink guard: 藏书册窗口规范绑定", () => {
  it("tokens 守护块覆盖画笔色板（desk/paper/slip → 暖纸；marker/ink-you/focus/caret → 朱砂；pencil-mark → 三级墨）", () => {
    expect(tokensCss).toMatch(/--ll-desk:\s*var\(--cr-bg-paper\)/);
    expect(tokensCss).toMatch(/--ll-desk-deep:\s*var\(--cr-bg-paper-hover\)/);
    expect(tokensCss).toMatch(/--ll-paper:\s*var\(--cr-bg-paper\)/);
    expect(tokensCss).toMatch(/--ll-paper-shade:\s*var\(--cr-bg-paper-hover\)/);
    expect(tokensCss).toMatch(/--ll-slip:\s*var\(--cr-bg-paper\)/);
    expect(tokensCss).toMatch(/--ll-card:\s*var\(--cr-bg-paper\)/);
    expect(tokensCss).toMatch(/--ll-photo:\s*var\(--cr-bg-paper\)/);
    expect(tokensCss).toMatch(/--ll-marker:\s*var\(--cr-accent-cinnabar\)/);
    expect(tokensCss).toMatch(/--ll-ink-you:\s*var\(--cr-accent-cinnabar\)/);
    expect(tokensCss).toMatch(/--ll-focus:\s*var\(--cr-accent-cinnabar\)/);
    expect(tokensCss).toMatch(/--ll-caret:\s*var\(--cr-accent-cinnabar\)/);
    expect(tokensCss).toMatch(/--ll-input-ink:\s*var\(--cr-ink-primary\)/);
    // pencil-mark 映射第三级墨（低于 --ll-pencil 的次墨），保留 rest→hover 加深过渡
    expect(tokensCss).toMatch(/--ll-pencil-mark:\s*var\(--cr-ink-muted\)/);
    // hi 刻意不映射（::selection 两窗共用，改动波及主微窗）
    expect(tokensCss).not.toMatch(/--ll-hi:\s*var\(--cr-/);
  });

  it("LibraryApp 绑定 line 变体，弃用绿桌面/弹窗壳/内嵌 ✕/Emoji", () => {
    expect(libraryAppSrc).toContain('<TabsList variant="line"');
    expect(libraryAppSrc).not.toContain("bg-desk");
    expect(libraryAppSrc).not.toContain("showCloseButton");
    expect(libraryAppSrc).not.toMatch(/[🕒⌨️⚙️♥]/);
  });

  it("tabs line 变体输出不含 --ll-hi（明黄填充仅存 default 分支），激活下划线走 --ll-ink-you", () => {
    const line = run(tabsRecipe, "tab-line", 120, 36, { variant: "line", orientation: "horizontal" });
    const s = stableStringify(line.parts);
    expect(s).not.toContain("var(--ll-hi)");
    expect(s).toContain("var(--ll-ink-you)");
  });

  it("library_window.rs 绑定 Overlay 融合标题栏 + 隐藏原生标题", () => {
    expect(libraryWindowRs).toContain("TitleBarStyle::Overlay");
    expect(libraryWindowRs).toContain(".hidden_title(true)");
  });
});

/* change reading-experience-polish：归位高亮基准段（R3.2）的调用点守护。
 * 视线落点必须用 ANCHOR_VIEWPORT_RATIO（视口顶部向下约 1/3），跳过顶部上一段残尾；
 * 防止回退到视口最顶端（locateAnchor(boxes, viewRect.top)）而误闪到上一段。 */
describe("ink guard: reading-experience-polish（归位高亮基准段）", () => {
  it("ReadingCard.recordAnchor 传视线落点比例，不用视口最顶端", () => {
    expect(readingCardSrc).toContain("ANCHOR_VIEWPORT_RATIO");
    expect(readingCardSrc).not.toMatch(/locateAnchor\(\s*boxes\s*,\s*viewRect\.top\s*\)/);
  });
});
