import { describe, expect, it } from "vitest";
import {
  ANCHOR_VIEWPORT_RATIO,
  clampProgress,
  computeMask,
  headerCollapse,
  isScrollable,
  locateAnchor,
  shouldFlash,
} from "../lib/reading-view";

/* 阅读面板视图几何（change reading-experience-polish）：遮罩四态 / 进度 / 锚点 / 归位判定 */

describe("computeMask：边缘淡出四态", () => {
  it("不可滚动（maxScroll ≤ 2px）：无遮罩", () => {
    expect(computeMask(0, 0)).toBeNull();
    expect(computeMask(0, 2)).toBeNull();
  });

  it("顶部：不遮顶，仅底部渐隐", () => {
    expect(computeMask(0, 800)).toBe(
      "linear-gradient(to bottom, #000 0px, #000 calc(100% - 18px), transparent 100%)",
    );
  });

  it("触底：不遮底，仅顶部渐隐", () => {
    expect(computeMask(800, 800)).toBe(
      "linear-gradient(to bottom, transparent 0px, #000 18px, #000 100%)",
    );
    // 2px 容差内仍算触底
    expect(computeMask(799, 800)).toBe(
      "linear-gradient(to bottom, transparent 0px, #000 18px, #000 100%)",
    );
  });

  it("中途：双边淡出", () => {
    expect(computeMask(400, 800)).toBe(
      "linear-gradient(to bottom, transparent 0px, #000 18px, #000 calc(100% - 18px), transparent 100%)",
    );
  });

  it("淡出带宽可配（16–20px）", () => {
    expect(computeMask(0, 800, 16)).toContain("calc(100% - 16px)");
  });
});

describe("isScrollable / clampProgress", () => {
  it("门槛 2px", () => {
    expect(isScrollable(3)).toBe(true);
    expect(isScrollable(2)).toBe(false);
  });

  it("比例钳制在 0..1", () => {
    expect(clampProgress(0, 800)).toBe(0);
    expect(clampProgress(400, 800)).toBe(0.5);
    expect(clampProgress(900, 800)).toBe(1);
    expect(clampProgress(-20, 800)).toBe(0);
    expect(clampProgress(10, 0)).toBe(0);
  });
});

describe("locateAnchor：视线落点段", () => {
  const boxes = [
    { top: 0, height: 30 },
    { top: 30, height: 30 },
    { top: 60, height: 30 },
  ];

  it("落在某段内部即取该段", () => {
    expect(locateAnchor(boxes, 10)).toBe(0);
    expect(locateAnchor(boxes, 30)).toBe(1);
    expect(locateAnchor(boxes, 70)).toBe(2);
  });

  it("越过末段回归最后一段", () => {
    expect(locateAnchor(boxes, 999)).toBe(2);
  });

  it("空列表返回 -1", () => {
    expect(locateAnchor([], 10)).toBe(-1);
  });

  it("进入正文前先跳过顶部上一段残尾（视线落点 = 视口顶部向下约 1/3）", () => {
    // 视口高 400，top = 0；段 0 尾行残留顶部 50px，段 1 占 50..350（正在读），段 2 从 350 起
    const view = [
      { top: -350, height: 400 }, // 上一段：仅底部 50px 可见
      { top: 50, height: 300 }, // 正在读的段
      { top: 350, height: 200 },
    ];
    const gazeY = 0 + 400 * ANCHOR_VIEWPORT_RATIO; // = 120
    // 旧逻辑（取视口最顶端）会误判到上一段 0
    expect(locateAnchor(view, 0)).toBe(0);
    // 新逻辑（视线落点）落到正在读的段 1
    expect(locateAnchor(view, gazeY)).toBe(1);
  });
});

describe("shouldFlash：归位高亮三态", () => {
  const THRESHOLD = 10_000;
  const NOW = 1_000_000_000;

  it("收起超 10 秒且中途：触发", () => {
    expect(shouldFlash(NOW - THRESHOLD - 1, NOW, 120, THRESHOLD)).toBe(true);
  });

  it("开头（scrollTop === 0）：不触发", () => {
    expect(shouldFlash(NOW - THRESHOLD - 1, NOW, 0, THRESHOLD)).toBe(false);
  });

  it("收起不足 10 秒：不触发", () => {
    expect(shouldFlash(NOW - 5_000, NOW, 120, THRESHOLD)).toBe(false);
  });

  it("从未收起过：不触发", () => {
    expect(shouldFlash(null, NOW, 120, THRESHOLD)).toBe(false);
  });
});

describe("headerCollapse：顶栏塌缩派生值（collapsible-overlay-header D2）", () => {
  const META_H = 48;

  it("scrollTop = 0：完全展开", () => {
    const s = headerCollapse(0, META_H);
    expect(s.t).toBe(0);
    expect(s.titleOpacity).toBe(1);
    expect(s.titleY).toBe(0);
    expect(s.progressY).toBe(0);
    expect(s.collapsed).toBe(false);
  });

  it("scrollTop = metaH / 2：半塌缩", () => {
    const s = headerCollapse(META_H / 2, META_H);
    expect(s.t).toBe(0.5);
    expect(s.titleOpacity).toBe(0.5);
    expect(s.titleY).toBe(-0.5);
    expect(s.progressY).toBe(-0.5);
    expect(s.collapsed).toBe(false);
  });

  it("scrollTop ≥ metaH：完全塌缩（进度线停靠顶部）", () => {
    for (const top of [META_H, META_H + 120]) {
      const s = headerCollapse(top, META_H);
      expect(s.t).toBe(1);
      expect(s.titleOpacity).toBe(0);
      expect(s.titleY).toBe(-1);
      expect(s.progressY).toBe(-1);
      expect(s.collapsed).toBe(true);
    }
  });

  it("metaH 未测出（0）或有负 scrollTop：恒展开", () => {
    expect(headerCollapse(120, 0).t).toBe(0);
    expect(headerCollapse(-20, META_H).t).toBe(0);
  });
});
