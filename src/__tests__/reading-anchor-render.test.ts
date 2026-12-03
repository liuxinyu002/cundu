/*
 * 阅读面板渲染结构（change reading-experience-polish R3.2）：
 * 正文每段带 data-pi（归位段测位依赖）、归位高亮只加在目标段。
 * 静态渲染断言（墨迹 SVG 需真实测量，此处只看结构标记）。
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BodyArea } from "../components/ReadingCard";
import { TooltipProvider } from "../components/ui/tooltip";
import type { Work } from "../types/work";

const spec = { fontSize: 16, lineHeight: 1.65, padY: 14, padX: 20, scroll: false };

function work(extra: Partial<Work> = {}): Work {
  return {
    id: "ud_1",
    title: "记承天寺夜游",
    subtitle: null,
    author: "苏轼",
    era_or_period: "宋",
    translator: null,
    category: "prose",
    preface: null,
    paragraphs: ["元丰六年十月十二日夜，", "解衣欲睡，月色入户，欣然起行。"],
    stanza_breaks: null,
    postscript: null,
    estimated_read_minutes: 1,
    annotations: [],
    headings: null,
    emphases: null,
    source_reference: "",
    rights_status: "original",
    _computed: { char_count: 30, layout_tier: "S", target_width_px: 310, content_hash: "ud:ud_1" },
    ...extra,
  };
}

const render = (
  w: Work,
  props: Partial<React.ComponentProps<typeof BodyArea>> = {},
  bodySpec: typeof spec = spec,
) =>
  renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(BodyArea, {
        work: w,
        spec: bodySpec,
        scrollRootRef: React.createRef<HTMLDivElement>(),
        bodyInnerRef: React.createRef<HTMLDivElement>(),
        ...props,
      }),
    ),
  );

describe("BodyArea：段落 data-pi", () => {
  it("每段带递增 data-pi", () => {
    const html = render(work());
    expect(html).toContain('data-pi="0"');
    expect(html).toContain('data-pi="1"');
  });

  it("联句行仍带 data-pi（锚到行首段）", () => {
    const html = render(
      work({ category: "poem", paragraphs: ["风急天高猿啸哀，", "渚清沙白鸟飞回。"] }),
    );
    expect(html).toContain('data-pi="0"');
  });
});

describe("BodyArea：归位高亮", () => {
  it("仅目标段带呼吸淡出动画类", () => {
    const html = render(work(), { flashIndex: 1 });
    expect(html.match(/cr-reopen-flash/g)?.length).toBe(1);
  });

  it("无高亮时不带该类", () => {
    expect(render(work())).not.toContain("cr-reopen-flash");
  });
});
