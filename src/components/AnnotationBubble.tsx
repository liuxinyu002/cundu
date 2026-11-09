/*
 * AnnotationBubble — 注疏气泡（DESIGN §6.2 tooltip 行 + §6.3 守则 1，ROADMAP P3）：
 *  - 底层走 @looseleaf/tooltip 体系（Provider/Root/Trigger 源码组件）；
 *  - 气泡 chrome 按 DESIGN 定制：最大宽 180px、深墨 #231F20 底、
 *    手绘浅暖纸内框（bubble-frame recipe，opacity 0.28）、
 *    头部等宽朱砂「词条 · phonetic」、下方 15–48 字释义；
 *  - collisionPadding=12 自动避让屏幕边界；delayDuration=80（Provider 级）。
 *
 * 守则 1（零抢焦）实现说明：Radix Tooltip 的 Content 不是可聚焦元素，
 * 也没有 onOpenAutoFocus/onCloseAutoFocus props（那是 Popover/Dialog API）——
 * 气泡打开/关闭全程不触碰 document.activeElement，外部 IDE 打字不受任何干扰。
 *
 * 区域并集：气泡常浮出「卡片+16px 缓冲带」，若不扩区，鼠标移上气泡会被
 * Rust 区域裁决判为离开 → 卡片收起。打开时把可交互区扩为卡片∪气泡
 * （useReaderMachine.expandRegionForBubble），关闭时恢复。
 */
import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { useInk } from "@/lib/ink/react";
import { bubbleFrameRecipe } from "@/lib/ink/recipes/cundu-ink";
import { useReaderMachine } from "../stores/useReaderMachine";
import type { Annotation } from "../types/work";

export function AnnotationBubble({ ann, children }: { ann: Annotation; children: React.ReactElement }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <BubbleContent ann={ann} open={open} />
    </Tooltip>
  );
}

function BubbleContent({ ann, open }: { ann: Annotation; open: boolean }) {
  const { hostRef, hostProps, node } = useInk({
    recipe: bubbleFrameRecipe,
    params: {},
    seed: `bubble|${ann.target}|${ann.paragraph_index ?? "-"}|${ann.term}|${ann.occurrence}`,
    pad: 3,
  });
  const divRef = React.useRef<HTMLDivElement | null>(null);
  const expandRegion = useReaderMachine((s) => s.expandRegionForBubble);

  // 气泡打开：实测气泡矩形并入区域；关闭：恢复纯卡片区域
  React.useLayoutEffect(() => {
    if (!open) return;
    const el = divRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    expandRegion({ x: r.x, y: r.y, width: r.width, height: r.height });
    return () => expandRegion(null);
  }, [open, expandRegion]);

  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content asChild sideOffset={7} collisionPadding={12}>
        <div
          ref={(el) => {
            divRef.current = el;
            hostRef(el);
          }}
          {...hostProps}
          className="isolate z-(--ll-z-popover) animate-pop"
          style={{
            position: "relative",
            maxWidth: 180,
            background: "var(--cr-ink-primary)",
            color: "#faf9f6",
            borderRadius: 8,
            padding: "8px 10px",
            boxShadow: "0 10px 28px -6px rgba(20, 18, 16, 0.42)",
          }}
        >
          {node}
          <div
            style={{
              fontFamily: "var(--cr-font-meta)",
              fontSize: 10.5,
              lineHeight: 1.4,
              color: "var(--cr-accent-cinnabar)",
              marginBottom: 3,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {ann.term}
            {ann.phonetic ? ` · ${ann.phonetic}` : ""}
          </div>
          <div
            style={{
              fontFamily: "var(--cr-font-reading)",
              fontSize: 12,
              lineHeight: 1.55,
              color: "#faf9f6",
            }}
          >
            {ann.explanation}
          </div>
        </div>
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
