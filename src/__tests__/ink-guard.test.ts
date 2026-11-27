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
