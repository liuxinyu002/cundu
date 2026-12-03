/*
 * 阅读卡片结构语义渲染（change add-text-marks / reading-structure spec）：
 * 小标题段加粗并以铅笔灰实笔分隔线（@looseleaf/separator）收束；强调片段以手绘
 * 墨色波浪下划线（@looseleaf/underline）呈现；纯文本段保持无标记。
 * 笔性分层：实笔 = 结构，墨波浪 = 作者强调，朱虚线 = 读者批注。
 *
 * 用 react-dom/server 静态渲染（无 jsdom 依赖）：墨迹 SVG 需真实测量后才有输出，
 * 故此处只断言结构与宿主标记；墨迹路径的确定性由 ink-guard 单测覆盖。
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
    paragraphs: ["一 山月", "庭下如积水空明，水中藻荇交横。"],
    stanza_breaks: null,
    postscript: null,
    estimated_read_minutes: 1,
    annotations: [],
    headings: null,
    emphases: null,
    source_reference: "",
    rights_status: "original",
    _computed: { char_count: 20, layout_tier: "S", target_width_px: 310, content_hash: "ud:ud_1" },
    ...extra,
  };
}

const render = (w: Work) =>
  renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(BodyArea, {
        work: w,
        spec,
        scrollRootRef: React.createRef<HTMLDivElement>(),
        bodyInnerRef: React.createRef<HTMLDivElement>(),
      }),
    ),
  );

describe("BodyArea：小标题与强调渲染", () => {
  it("小标题段加粗 + 下方一条铅笔灰实笔分隔线", () => {
    const html = render(work({ headings: [0] }));
    expect(html).toContain("font-weight:600");
    expect(html).toContain('data-slot="separator"');
    expect(html).toContain('data-variant="pencil"');
    // 只有小标题段带分隔线
    expect(html.match(/data-slot="separator"/g)).toHaveLength(1);
  });

  it("强调片段以 underline 宿主渲染，其余正文无标记", () => {
    const html = render(work({ emphases: [{ paragraph_index: 1, term: "积水空明", occurrence: 1 }] }));
    expect(html.match(/data-slot="underline"/g)).toHaveLength(1);
    expect(html).toContain("积水空明");
    expect(html).not.toContain("font-weight:600");
    expect(html).not.toContain('data-slot="separator"');
  });

  it("无结构标记的篇（旧行 null）不渲染分隔线与下划线", () => {
    const html = render(work());
    expect(html).not.toContain('data-slot="separator"');
    expect(html).not.toContain('data-slot="underline"');
  });

  it("同段强调与注疏共存：两种标记各自输出（错位叠加由样式承担）", () => {
    const html = render(
      work({
        emphases: [{ paragraph_index: 1, term: "空明", occurrence: 1 }],
        annotations: [
          {
            target: "body",
            paragraph_index: 1,
            term: "积水空明",
            occurrence: 1,
            phonetic: null,
            explanation: "测试注疏",
          },
        ],
      }),
    );
    expect(html).toContain('data-slot="underline"');
    expect(html).toContain("cursor-help");
  });
});
