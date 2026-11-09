/*
 * 切篇手势纯函数（Phase 4，DESIGN §4.2）：
 * 水平拖拽位移 > 55px 且 |ΔX| ≥ 1.4|ΔY| 才提交切篇；未达阈值回弹。
 * 提取为纯函数便于单测；拖拽跟手渲染在 ReadingCard（motion values）。
 */

export const SWIPE_MIN_PX = 55;
export const SWIPE_AXIS_RATIO = 1.4;

export type SwipeDir = "next" | "prev";

/** 松手时判定：dx<0（内容左甩）→ next；dx>0 → prev；未达阈值 → null */
export function swipeCommit(dx: number, dy: number): SwipeDir | null {
  if (Math.abs(dx) <= SWIPE_MIN_PX) return null;
  if (Math.abs(dx) < SWIPE_AXIS_RATIO * Math.abs(dy)) return null;
  return dx < 0 ? "next" : "prev";
}
