import * as React from "react"
import { ScrollArea as ScrollAreaPrimitive } from "radix-ui"

import { useInk, useMergedRef } from "@/lib/ink/react"
import { scrollThumbRecipe, scrollTrackRecipe } from "@/lib/ink/recipes/scroll-area-ink"
import { cn } from "@/lib/utils"

/**
 * 垂直滚动条不悬浮在正文上，而是占右侧独立 6px 槽位（w-[6px]，flex 行布局：
 * Viewport flex-1 + Scrollbar 固定 6px）——文字列永不与墨迹滑块重叠；
 * 槽位永久保留，滑块显隐零 Reflow（DESIGN §6.2：3px 视觉宽、
 * 平时隐形滚动时浮现、绝不占用正文布局宽度；ReadingCard 的 fit-guard
 * usableW = 净宽 - 6 与此精确一致）。使用方传 type="scroll" 实现
 * 「平时隐形、滚动时浮现」。
 */
function ScrollArea({
  className,
  children,
  bleed = false,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root> & {
  bleed?: boolean
  orientation?: "vertical" | "horizontal" | "both"
}) {
  const vertical = orientation !== "horizontal"
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn(vertical ? "relative flex" : "relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className={cn(
          vertical ? "h-full min-w-0 flex-1" : "size-full",
          "rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ll-focus)",
          vertical && "[&>div]:block!",
          bleed && "p-3"
        )}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      {/* forceMount：Radix Presence 在 type=scroll 静止超时会卸载滚动条元素，
          flex 槽位随之消失 → 正文列宽 326↔332 来回变 → 折行重排（2026-11-24
          操作者反馈「排版重新分配」）。常驻槽位 + data-state 控制透明度显隐。 */}
      {vertical ? <ScrollBar forceMount /> : null}
      {orientation !== "vertical" ? <ScrollBar orientation="horizontal" /> : null}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  seed,
  ref,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar> & {
  seed?: string | number
}) {
  const track = useInk({ recipe: scrollTrackRecipe, params: { orientation }, kind: "track", seed: seed === undefined ? undefined : `${seed}|track`, still: true })
  const thumb = useInk({ recipe: scrollThumbRecipe, params: { orientation }, kind: "thumb", seed: seed === undefined ? undefined : `${seed}|thumb`, still: true })
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      ref={useMergedRef<HTMLDivElement>(track.hostRef, ref)}
      {...(track.node ? track.hostProps : {})}
      style={{ position: orientation === "vertical" ? "static" : undefined }}
      className={cn(
        "isolate flex touch-none p-px transition-colors select-none forced-colors:outline-0! data-[state=hidden]:animate-out data-[state=hidden]:fade-out-0 data-[state=hidden]:opacity-0 data-[state=visible]:animate-in data-[state=visible]:fade-in-0",
        orientation === "vertical" && "h-full w-[6px] shrink-0", /* = VERTICAL_GUTTER_PX，字面量供 Tailwind 采集 */
        orientation === "horizontal" && "h-2.5 flex-col border-t border-t-transparent",
        className
      )}
      {...props}
    >
      {track.node}
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        ref={thumb.hostRef}
        {...(thumb.node ? thumb.hostProps : {})}
        className="relative isolate flex-1 forced-colors:bg-[CanvasText] forced-colors:outline-0!"
      >
        {thumb.node}
      </ScrollAreaPrimitive.ScrollAreaThumb>
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  )
}

export { ScrollArea, ScrollBar }
