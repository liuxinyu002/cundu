/*
 * 结构标记切段（change add-text-marks D2/D6）：强调（emphases）与注疏（annotations）
 * 共用 term/occurrence 锚定；两者可重叠，段结构同时携带两种标记供错位叠加渲染。
 */
import { describe, expect, it } from "vitest";
import { splitSegments } from "../components/AnnotatedText";
import type { Annotation, Emphasis } from "../types/work";

const ann = (term: string, occurrence = 1): Annotation => ({
  target: "body",
  paragraph_index: 0,
  term,
  occurrence,
  phonetic: null,
  explanation: "测试注疏",
});

const em = (term: string, occurrence = 1): Emphasis => ({
  paragraph_index: 0,
  term,
  occurrence,
});

const text = "庭下如积水空明，水中藻荇交横。";

describe("splitSegments：强调与注疏", () => {
  it("仅强调：命中段携带 emphasis，其余为纯文本", () => {
    const segs = splitSegments(text, [], "body", 0, "ud|b0", [em("积水空明")]);
    expect(segs.map((s) => [s.text, !!s.anchor, !!s.emphasis])).toEqual([
      ["庭下如", false, false],
      ["积水空明", false, true],
      ["，水中藻荇交横。", false, false],
    ]);
  });

  it("仅注疏：命中段携带 anchor（既有行为不变）", () => {
    const segs = splitSegments(text, [ann("藻荇")], "body", 0, "ud|b0");
    expect(segs.map((s) => [s.text, !!s.anchor, !!s.emphasis])).toEqual([
      ["庭下如积水空明，水中", false, false],
      ["藻荇", true, false],
      ["交横。", false, false],
    ]);
  });

  it("强调与注疏重叠：重叠段同时携带两种标记", () => {
    const segs = splitSegments(text, [ann("积水空明")], "body", 0, "ud|b0", [em("空明")]);
    expect(segs.map((s) => [s.text, !!s.anchor, !!s.emphasis])).toEqual([
      ["庭下如", false, false],
      ["积水", true, false],
      ["空明", true, true],
      ["，水中藻荇交横。", false, false],
    ]);
  });

  it("occurrence 按第 N 次出现锚定", () => {
    const segs = splitSegments("甲甲", [], "body", 0, "s", [em("甲", 2)]);
    expect(segs.map((s) => [s.text, !!s.emphasis])).toEqual([
      ["甲", false],
      ["甲", true],
    ]);
  });

  it("段落不匹配或锚定未命中 → 整段为纯文本", () => {
    const other = { ...em("积水空明"), paragraph_index: 1 };
    expect(splitSegments(text, [], "body", 0, "s", [other])).toEqual([{ text }]);
    expect(splitSegments(text, [], "body", 0, "s", [em("不存在的词")])).toEqual([{ text }]);
  });

  it("相邻同标记区间合并为一段", () => {
    // "积水" 与紧邻的 "空明" 各自标注：同段落但 marker 不同 → 不合并
    const segs = splitSegments(text, [], "body", 0, "s", [em("积水"), em("空明")]);
    const marked = segs.filter((s) => s.emphasis).map((s) => s.text);
    expect(marked).toEqual(["积水", "空明"]);
  });
});
