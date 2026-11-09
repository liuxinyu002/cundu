/*
 * Phase 4 纯逻辑单测：切篇手势提交判定（gestures.ts）与
 * 左右镜像停靠几何（dock.ts）。
 */
import { describe, expect, it } from "vitest";
import { swipeCommit } from "../lib/gestures";
import {
  BUFFER_PX,
  ENVELOPE,
  cardX,
  endCardRect,
  estimateCardRect,
  hotzoneRect,
} from "../lib/dock";
import type { Work } from "../types/work";

describe("swipeCommit（DESIGN §4.2：>55px 且 |ΔX| ≥ 1.4|ΔY|）", () => {
  it("达阈值：左甩 next、右甩 prev", () => {
    expect(swipeCommit(-56, 0)).toBe("next");
    expect(swipeCommit(56, 0)).toBe("prev");
    expect(swipeCommit(-200, 20)).toBe("next");
    expect(swipeCommit(200, -20)).toBe("prev");
  });

  it("恰好 55px 不提交（严格大于）", () => {
    expect(swipeCommit(55, 0)).toBeNull();
    expect(swipeCommit(-55, 0)).toBeNull();
  });

  it("纵向分量过大不提交（斜向拖拽保护）", () => {
    expect(swipeCommit(-56, 44)).toBeNull(); // 56 < 1.4*44
    expect(swipeCommit(56, 44)).toBeNull();
    expect(swipeCommit(0, 100)).toBeNull();
  });

  it("阈值边界：|ΔX| = 1.4|ΔY| 恰好提交", () => {
    expect(swipeCommit(-56, 40)).toBe("next"); // 56 = 1.4*40
    expect(swipeCommit(100, 71)).toBe("prev"); // 100 ≥ 99.4
    expect(swipeCommit(100, 72)).toBeNull(); // 100 < 100.8
  });
});

describe("dock 镜像几何（FR-01）", () => {
  it("热区随边缘镜像，y/尺寸不变", () => {
    const right = hotzoneRect("right");
    const left = hotzoneRect("left");
    expect(right.x).toBe(ENVELOPE.width - 20);
    expect(left.x).toBe(0);
    expect(right.y).toBe(left.y);
    expect(right.width).toBe(left.width);
    expect(right.height).toBe(left.height);
  });

  it("cardX：右缘右对齐缓冲带内侧，左缘镜像", () => {
    expect(cardX("right", 310)).toBe(ENVELOPE.width - BUFFER_PX - 310);
    expect(cardX("left", 310)).toBe(BUFFER_PX);
    // 两边对称：卡片外侧到窗口边缘的距离一致
    expect(ENVELOPE.width - (cardX("right", 310) + 310)).toBe(cardX("left", 310));
  });

  it("预估卡片矩形含缓冲带并钳制进包络，左右镜像对称", () => {
    const work = {
      id: "w1",
      title: "t",
      subtitle: null,
      author: "a",
      era_or_period: null,
      translator: null,
      category: "poem" as const,
      preface: null,
      paragraphs: ["一句", "两句", "三句", "四句"],
      stanza_breaks: null,
      postscript: null,
      estimated_read_minutes: 1,
      annotations: [],
      source_reference: "s",
      rights_status: "public_domain" as const,
      _computed: {
        char_count: 8,
        layout_tier: "S" as const,
        target_width_px: 310,
        content_hash: "h",
      },
    };
    const right = estimateCardRect(work, "right");
    const left = estimateCardRect(work, "left");
    expect(right.width).toBe(310 + BUFFER_PX * 2);
    expect(left.width).toBe(right.width);
    expect(right.y).toBe(left.y);
    // 左右镜像对称：右缘内边距 = 左缘内边距
    expect(ENVELOPE.width - (right.x + right.width)).toBe(left.x);
    expect(left.x).toBeLessThanOrEqual(BUFFER_PX); // inflate 后钳到 0
  });

  it("队尾卡片矩形镜像对称", () => {
    const right = endCardRect("right");
    const left = endCardRect("left");
    expect(ENVELOPE.width - (right.x + right.width)).toBe(left.x);
    expect(right.y).toBe(left.y);
  });
});
