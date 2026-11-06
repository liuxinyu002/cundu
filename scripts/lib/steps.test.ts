/*
 * scripts/lib/steps.test.ts — ETL 工序单测（ROADMAP P2 Testing）
 * 覆盖：工序1 拆行（五言/七言样本）、工序2 保护词表/异体字转换、工序3 剥离正则、
 *       工序6 引号/省略号规整 + 嵌套引号分层。
 */
import { describe, expect, it } from "vitest";
import {
  convertScript,
  isCommentParagraph,
  isFragment,
  normalizeQuotes,
  normalizeTypography,
  separatePostscript,
  splitCouplet,
  splitCoupletParagraphs,
  stripInlineMarks,
} from "./steps";

describe("工序1：诗词断行粒度重切", () => {
  it("五言绝句：一联一行 → 一句一行（4 行）", () => {
    const lines = splitCoupletParagraphs(["千山鳥飛絕，萬逕人蹤滅。", "孤舟蓑笠翁，獨釣寒江雪。"]);
    expect(lines).toEqual(["千山鳥飛絕，", "萬逕人蹤滅。", "孤舟蓑笠翁，", "獨釣寒江雪。"]);
  });

  it("七言律诗：4 联 → 8 句", () => {
    const lines = splitCoupletParagraphs([
      "風急天高猨嘯哀，渚清沙白鳥飛迴。",
      "無邊落木蕭蕭下，不盡長江衮衮來。",
    ]);
    expect(lines).toHaveLength(4);
    expect(lines[2]).toBe("無邊落木蕭蕭下，");
  });

  it("问号/叹号/顿号同样切分，且不产生空行", () => {
    expect(splitCouplet("明月幾時有？把酒問青天。")).toEqual(["明月幾時有？", "把酒問青天。"]);
    expect(splitCouplet("爭渡，爭渡，驚起一灘鷗鷺。")).toEqual(["爭渡，", "爭渡，", "驚起一灘鷗鷺。"]);
    expect(splitCouplet("")).toEqual([]);
  });
});

describe("工序2：繁简转换与保护", () => {
  it("繁体底本正确转简体", () => {
    expect(convertScript("明月幾時有，把酒問青天。")).toBe("明月几时有，把酒问青天。");
    expect(convertScript("守著窗兒，獨自怎生得黑？")).toBe("守着窗儿，独自怎生得黑？");
  });

  it("保护词表：返景不被误转为返影", () => {
    const out = convertScript("返景入深林，復照青苔上。");
    expect(out).toContain("返景");
    expect(out).not.toContain("返影");
  });

  it("异体字修正表：OpenCC 未收录的变体被规整", () => {
    expect(convertScript("萬逕人蹤滅")).toBe("万径人踪灭");
    expect(convertScript("守著窗兒")).toBe("守着窗儿");
    expect(convertScript("更著風和雨")).toBe("更着风和雨");
    expect(convertScript("我吿訴你")).toBe("我告诉你");
  });
});

describe("工序3：残卷过滤、角标剥离与眉批分离", () => {
  it("□ 残卷与乱码字符检出", () => {
    expect(isFragment(["其一□□，其字漫漶。"])).toBe(true);
    expect(isFragment(["正常的段落。"])).toBe(false);
  });

  it("剥离 ①②③ 角标", () => {
    expect(stripInlineMarks("春風又綠江南岸①，明月何時照我還②。")).toBe(
      "春風又綠江南岸，明月何時照我還。",
    );
  });

  it("剥离（一作「某」）校勘夹注", () => {
    expect(stripInlineMarks("月色便朦朧（一作「蒙朧」）在這水氣裏")).toBe("月色便朦朧在這水氣裏");
    expect(stripInlineMarks("只恐（一作“惟”）雙溪舴艋舟")).toBe("只恐雙溪舴艋舟");
  });

  it("眉批「某曰：」独立段落分离至 postscript", () => {
    const { body, postscript } = separatePostscript(
      ["玩月之法：皎潔則宜仰觀。", "孔東塘曰：「深得玩月三昧。」", "正文第二段。"],
      null,
    );
    expect(body).toEqual(["玩月之法：皎潔則宜仰觀。", "正文第二段。"]);
    expect(postscript).toBe("孔東塘曰：「深得玩月三昧。」");
    expect(isCommentParagraph("石天外曰：此是透徹性命關頭語。")).toBe(true);
    expect(isCommentParagraph("他说：这不是评点行。")).toBe(false); // 简体「说」不匹配「曰」
  });

  it("无名氏多条评点合并；无评点时保留原 postscript", () => {
    const r = separatePostscript(["正文。", "甲曰：「一。」", "乙曰：「二。」"], "原尾评");
    expect(r.postscript).toBe("甲曰：「一。」乙曰：「二。」");
    const r2 = separatePostscript(["正文。"], "原尾评");
    expect(r2.postscript).toBe("原尾评");
  });
});

describe("工序6：排印规整", () => {
  it("引号嵌套分层：外层「」→“”，内层『』→‘’（不含繁简转换）", () => {
    expect(normalizeQuotes("他說：「你聽，『風』來了。」")).toBe("他說：“你聽，‘風’來了。”");
  });

  it("聊斋式单层「」→“”", () => {
    expect(normalizeQuotes("道士曰：「請遣除之。」")).toBe("道士曰：“請遣除之。”");
  });

  it("省略号规整为六点，破折号规整为双字线", () => {
    expect(normalizeTypography("我不知道……而且—")).toBe("我不知道……而且——");
    expect(normalizeTypography("阿唷！哈哈！")).toBe("阿唷！哈哈！");
  });

  it("段首全角空格移除", () => {
    expect(normalizeTypography("　　嚴寒把大地凍裂了。")).toBe("嚴寒把大地凍裂了。");
  });
});
