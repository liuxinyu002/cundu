/*
 * 阅读面板视图几何纯函数（change reading-experience-polish，无 React 依赖，可单测）。
 *
 * 边缘遮罩、进度染色与视线锚点统一以「实际可滚动」为门槛（D1/D3 共用
 * SCROLL_EPSILON_PX），保证 S 档与 M 档单屏作品既无遮罩、也无进度染色。
 */
import { MASK_FADE_PX } from "./typography";

/** 可滚动判定容差（触底 2px；顶/底遮罩开关与进度染色共用同一门槛） */
export const SCROLL_EPSILON_PX = 2;

/** 是否实际可滚动（S 档与 M 档单屏作品为 false） */
export function isScrollable(maxScroll: number): boolean {
  return maxScroll > SCROLL_EPSILON_PX;
}

/**
 * 边缘淡出遮罩（R1.1）：单层 to-bottom 渐变，按顶/底边界开关对应 stop。
 * 返回 null = 不可滚动，调用方不写 mask-image（首尾行完整不透明）。
 */
export function computeMask(top: number, maxScroll: number, fadePx = MASK_FADE_PX): string | null {
  if (!isScrollable(maxScroll)) return null;
  const topOn = top > 0;
  const atBottom = maxScroll - top <= SCROLL_EPSILON_PX;
  const stops: string[] = [topOn ? "transparent 0px" : "#000 0px"];
  if (topOn) stops.push(`#000 ${fadePx}px`);
  stops.push(atBottom ? "#000 100%" : `#000 calc(100% - ${fadePx}px)`);
  if (!atBottom) stops.push("transparent 100%");
  return `linear-gradient(to bottom, ${stops.join(", ")})`;
}

/** 阅读进度（R1.3 分割线染色比例）：钳制在 0..1 */
export function clampProgress(top: number, maxScroll: number): number {
  if (!(maxScroll > 0)) return 0;
  return Math.min(1, Math.max(0, top / maxScroll));
}

/**
 * 阅读视线落点：视口高度比例（0.3 = 从视口顶部往下约三分之一处）。
 * 取这个点而不是视口最顶端，是为了跳过顶部残留的上一段尾行——
 * 读者真正盯着的是下面那一段，若用 viewRect.top 会经常误判到上一段。
 */
export const ANCHOR_VIEWPORT_RATIO = 0.3;

/** 视线落点段（R3.2 归位高亮基准）：boxes 按 top 升序，取第一个覆盖 targetY 的段；
 *  调用方传 `viewRect.top + viewRect.height × ANCHOR_VIEWPORT_RATIO` 作为 targetY。
 *  空列表返回 -1 */
export function locateAnchor(
  boxes: readonly { top: number; height: number }[],
  targetY: number,
): number {
  if (boxes.length === 0) return -1;
  for (let i = 0; i < boxes.length; i++) {
    if (targetY < boxes[i].top + boxes[i].height) return i;
  }
  return boxes.length - 1;
}

/**
 * 顶栏塌缩派生值（change collapsible-overlay-header D2）：t = scrollTop / metaH，钳制 0..1。
 * titleY / progressY 为塌缩位移系数（-t），由组件乘上各自位移量（px）后写 translateY；
 * scrollTop ≥ metaH 即完全塌缩（标题/作者不可见，仅留顶部进度线）。
 */
export function headerCollapse(scrollTop: number, metaH: number) {
  const t = metaH > 0 ? Math.min(1, Math.max(0, scrollTop / metaH)) : 0;
  // 位移系数归一化 0（避免 -0 传播到 style）
  const shift = t > 0 ? -t : 0;
  return {
    t,
    titleOpacity: 1 - t,
    titleY: shift,
    progressY: shift,
    collapsed: t >= 1,
  };
}

/** 隔时重开归位判定（R3.2 / D5）：收起超阈值且已读到中途才闪一次 */
export function shouldFlash(
  lastCollapseAt: number | null,
  now: number,
  scrollTop: number,
  thresholdMs: number,
): boolean {
  if (lastCollapseAt === null) return false;
  if (!(scrollTop > 0)) return false;
  return now - lastCollapseAt > thresholdMs;
}
