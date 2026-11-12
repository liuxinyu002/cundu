/*
 * GestureHint — FR-10 手势说明抽屉（2026-11-11 二次重构，操作者定稿：抽屉式）
 *
 * 挂在 ReadingCard 包裹层内（卡片正下方，left/right:0 → 宽度恒等于卡片当前
 * 宽度），z 序位于卡片之下：滑出动画 y:-100%→0，纸片从卡片底缘背后向下
 * 拉出（抽屉效果）；6s 后反向滑回「收起」。「减少动态效果」降级为淡入淡出。
 *
 * - 方形上角填补卡片圆角缺口、圆形下角收尾 → 与卡片拼成连续轮廓
 * - 上缘 1px 墨色细缝线（seam）区分抽屉面与卡面
 * - 恒久 pointerEvents:none：不参与穿透裁决、不触发热区重测、不参与选区
 * - 窄卡（队尾 240px）允许两行换行；S/M/L 单行放得下
 * - 与卡片展开态解耦：仅当卡片可见时随卡片挂载（折叠态点击菜单 → hintPending
 *   挂起至下次展开——抽屉必须依附卡片存在）
 */
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useSettings } from "../stores/useSettings";

export function GestureHint() {
  const hintVisible = useSettings((s) => s.hintVisible);
  const reduced = useReducedMotion();

  return (
    <div
      style={{
        position: "absolute",
        top: "100%",
        left: 0,
        right: 0,
        pointerEvents: "none",
        zIndex: 0, // 早于 AnimatePresence 渲染 → 卡片之下，滑出时从卡底背后拉出
      }}
    >
      <AnimatePresence>
        {hintVisible && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { y: "-100%", opacity: 1 }}
            animate={
              reduced
                ? { opacity: 1, transition: { duration: 0.22 } }
                : { y: 0, opacity: 1, transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] } }
            }
            exit={
              reduced
                ? { opacity: 0, transition: { duration: 0.18 } }
                : { y: "-100%", opacity: 1, transition: { duration: 0.2, ease: [0.4, 0, 0.2, 1] } }
            }
            style={{
              background: "var(--cr-bg-paper)",
              borderRadius: "0 0 var(--cr-radius-card) var(--cr-radius-card)",
              boxShadow: "inset 0 1px 0 var(--cr-ink-muted), var(--cr-shadow-card)",
              padding: "4px 10px",
              fontSize: 10,
              lineHeight: 1.5,
              letterSpacing: "0.03em",
              color: "var(--cr-ink-muted)",
              textAlign: "center",
            }}
          >
            双指横滑或拖动边距切篇 · P 钉住 · S 收藏 · F 聚焦 · Esc 收起
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
