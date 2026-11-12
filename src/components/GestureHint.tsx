/*
 * GestureHint — FR-10 手势说明提示条（2026-11-11 UI 重构：独立容器）
 *
 * 从浮窗底缘下方滑出的独立纸片（原实现内嵌卡片底部，直接叠在正文上存在
 * 遮挡——操作者反馈重构）。滑入 220ms → 停留 6s（useSettings showHint 计时）
 * → 滑回收起。「减少动态效果」降级为淡入淡出。恒久 pointerEvents:none，
 * 不参与鼠标穿透裁决、不触发热区重测、不参与文本选区。
 *
 * 与卡片状态解耦：首次展开（seen=false）与菜单「手势说明」均直接滑出，
 * 折叠态下浮窗底缘同样可见（宿主窗常驻，不依赖卡片展开）。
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
        left: 0,
        right: 0,
        bottom: 0,
        display: "flex",
        justifyContent: "center",
        paddingBottom: 6,
        pointerEvents: "none",
        zIndex: 2, // 独立层：DOM 序晚于卡片自然上浮；与微点把手(6)无空间重叠
      }}
    >
      <AnimatePresence>
        {hintVisible && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { y: 28, opacity: 0 }}
            animate={
              reduced
                ? { opacity: 1, transition: { duration: 0.22 } }
                : { y: 0, opacity: 1, transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] } }
            }
            exit={
              reduced
                ? { opacity: 0, transition: { duration: 0.18 } }
                : { y: 28, opacity: 0, transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] } }
            }
            style={{
              background: "var(--cr-bg-paper)",
              borderRadius: "var(--cr-radius-card)",
              boxShadow: "var(--cr-shadow-card)",
              padding: "4px 14px",
              fontSize: 11,
              letterSpacing: "0.05em",
              color: "var(--cr-ink-muted)",
              fontFamily: "var(--cr-font-meta)",
              whiteSpace: "nowrap",
            }}
          >
            双指横滑或拖动边距切篇 · P 钉住 · S 收藏 · F 聚焦 · Esc 收起
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
