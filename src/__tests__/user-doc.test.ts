/*
 * 自存文字读取解析（change add-text-marks）：DTO → Work 映射保留 headings/emphases，
 * 旧行（两列为 null）回落「无结构标记」，渲染层按空数组处理。
 */
import { describe, expect, it } from "vitest";
import { userDocToWork, type UserDocDto } from "../types/work";

function dto(extra: Partial<UserDocDto> = {}): UserDocDto {
  return {
    id: "ud_1",
    title: "记承天寺夜游",
    subtitle: "苏轼小品",
    author: "苏轼",
    era_or_period: "宋",
    translator: null,
    category: "prose",
    preface: null,
    paragraphs: ["月色入户", "庭下如积水空明"],
    stanza_breaks: null,
    postscript: null,
    annotations: [],
    headings: null,
    emphases: null,
    source_type: "url",
    source_reference: "https://example.com/ji",
    char_count: 11,
    layout_tier: "S",
    target_width_px: 310,
    created_at: "2026-12-03 00:00:00",
    ...extra,
  };
}

describe("userDocToWork：结构标记解析", () => {
  it("透传 headings 与 emphases 锚定", () => {
    const work = userDocToWork(
      dto({
        headings: [1],
        emphases: [{ paragraph_index: 1, term: "积水空明", occurrence: 1 }],
      }),
    );
    expect(work.headings).toEqual([1]);
    expect(work.emphases).toEqual([{ paragraph_index: 1, term: "积水空明", occurrence: 1 }]);
  });

  it("旧行 null 回落无结构标记（headings/emphases 为 null）", () => {
    const work = userDocToWork(dto());
    expect(work.headings).toBeNull();
    expect(work.emphases).toBeNull();
  });

  it("其余扩展字段与档位口径不变", () => {
    const work = userDocToWork(dto({ char_count: 700 }));
    expect(work.category).toBe("prose");
    expect(work.annotations).toEqual([]);
    expect(work._computed.char_count).toBe(700);
    expect(work.estimated_read_minutes).toBe(2);
  });
});
