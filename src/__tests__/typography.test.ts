import { describe, expect, it } from "vitest";
import { computePairedRows } from "../lib/typography";

/* 联句同行守卫（2026-11-09 排印调参后全档 fit-guard：S 310/可用 264，M 376/可用 326） */

const M = { fontPx: 16, usableW: 376 - 22 * 2 - 6 };
const S = { fontPx: 16, usableW: 310 - 20 * 2 - 6 };

const denggao = [
  "风急天高猿啸哀，",
  "渚清沙白鸟飞回。",
  "无边落木萧萧下，",
  "不尽长江滚滚来。",
  "万里悲秋常作客，",
  "百年多病独登台。",
  "艰难苦恨繁霜鬓，",
  "潦倒新停浊酒杯。",
];

describe("computePairedRows", () => {
  it("M 档七律：8 段配成 4 个联句行", () => {
    expect(computePairedRows({ ...M, category: "poem", paragraphs: denggao, stanzaBreaks: [] })).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
      [6, 7],
    ]);
  });

  it("S 档七绝：联句行 256px ≤ 260px，配对（310px 宽解锁）", () => {
    const qijue = ["独怜幽草涧边生，", "上有黄鹂深树鸣。", "春潮带雨晚来急，", "野渡无人舟自横。"];
    expect(computePairedRows({ ...S, category: "poem", paragraphs: qijue, stanzaBreaks: [] })).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it("S 档五绝：联句行 192px，配对", () => {
    const wujue = ["千山鸟飞绝，", "万径人踪灭。", "孤舟蓑笠翁，", "独钓寒江雪。"];
    expect(computePairedRows({ ...S, category: "poem", paragraphs: wujue, stanzaBreaks: [] })).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it("守卫：旧 S 档几何（净宽 194px）下七绝联句 240px 放不下——不配对", () => {
    const qijue = ["独怜幽草涧边生，", "上有黄鹂深树鸣。", "春潮带雨晚来急，", "野渡无人舟自横。"];
    expect(computePairedRows({ fontPx: 15, usableW: 194, category: "poem", paragraphs: qijue, stanzaBreaks: [] })).toBeNull();
  });

  it("守卫：段数奇数不配对", () => {
    expect(
      computePairedRows({ ...M, category: "poem", paragraphs: denggao.slice(0, 7), stanzaBreaks: [] }),
    ).toBeNull();
  });

  it("守卫：各段不等长（如卜算子 12/14 字）不配对", () => {
    const buSuanZi = ["驿外断桥边，寂寞开无主。", "已是黄昏独自愁，更着风和雨。", "无意苦争春，一任群芳妒。", "零落成泥碾作尘，只有香如故。"];
    expect(computePairedRows({ ...M, category: "poem", paragraphs: buSuanZi, stanzaBreaks: [] })).toBeNull();
  });

  it("守卫：非诗类（清言/散文/故事）不配对", () => {
    expect(computePairedRows({ ...M, category: "prose", paragraphs: denggao, stanzaBreaks: [] })).toBeNull();
  });

  it("守卫：分阕星标落在偶数索引（一联内部）不配对", () => {
    expect(computePairedRows({ ...M, category: "poem", paragraphs: denggao, stanzaBreaks: [2] })).toBeNull();
  });

  it("守卫：含小标题段（change add-text-marks）不配对——小标题独占一行 + 分隔线", () => {
    expect(
      computePairedRows({ ...M, category: "poem", paragraphs: denggao, stanzaBreaks: [], headings: [0] }),
    ).toBeNull();
    // 无 headings 时行为不变
    expect(
      computePairedRows({ ...M, category: "poem", paragraphs: denggao, stanzaBreaks: [], headings: [] }),
    ).not.toBeNull();
  });

  it("守卫：分阕星标落在奇数索引（联尾）允许配对", () => {
    expect(computePairedRows({ ...M, category: "poem", paragraphs: denggao, stanzaBreaks: [3] })).toHaveLength(4);
  });
});
