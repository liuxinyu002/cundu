import { describe, expect, it } from "vitest";
import { computePairedRows } from "../lib/typography";

/* 联句同行守卫（A-min 决议：仅 M 档五言/七言等长偶数段） */

const M = { tier: "M" as const, fontPx: 14.5, usableW: 340 - 22 * 2 - 6 };
const S = { tier: "S" as const, fontPx: 15, usableW: 240 - 20 * 2 - 6 };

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

  it("M 档五律：联句行 174px ≤ 292px，配对", () => {
    const wulu = Array.from({ length: 8 }, (_, i) => (i % 2 === 0 ? "空山新雨后，" : "天气晚来秋。"));
    expect(computePairedRows({ ...M, category: "poem", paragraphs: wulu, stanzaBreaks: [] })).toHaveLength(4);
  });

  it("A-min：S 档五言绝句不配对（维持一句一行）", () => {
    const wujue = ["千山鸟飞绝，", "万径人踪灭。", "孤舟蓑笠翁，", "独钓寒江雪。"];
    expect(computePairedRows({ ...S, category: "poem", paragraphs: wujue, stanzaBreaks: [] })).toBeNull();
  });

  it("守卫：S 档七绝联句行 240px 超净宽——即使放开档位限制也不配对", () => {
    const qijue = ["独怜幽草涧边生，", "上有黄鹂深树鸣。", "春潮带雨晚来急，", "野渡无人舟自横。"];
    expect(computePairedRows({ ...S, category: "poem", tier: "M", paragraphs: qijue, stanzaBreaks: [] })).toBeNull();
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

  it("守卫：分阕星标落在奇数索引（联尾）允许配对", () => {
    expect(computePairedRows({ ...M, category: "poem", paragraphs: denggao, stanzaBreaks: [3] })).toHaveLength(4);
  });

  it("守卫：L 档不配对（A-min）", () => {
    expect(
      computePairedRows({ ...M, tier: "L", fontPx: 14, usableW: 380 - 24 * 2 - 6, category: "poem", paragraphs: denggao, stanzaBreaks: [] }),
    ).toBeNull();
  });
});
