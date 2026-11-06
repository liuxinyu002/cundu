/*
 * EdgeDot — 10×10 视觉手绘墨滴（Phase 1 为纯 CSS 圆点，手绘形态 P3）
 * 外围 20×44 隐形热区即窗口 IDLE 态唯一可交互区域（Rust 侧裁决穿透）。
 */
import { useReaderMachine } from "../stores/useReaderMachine";
import { useLibrary } from "../stores/useLibrary";

export function EdgeDot() {
  const phase = useReaderMachine((s) => s.phase);
  const charging = phase === "CHARGING";
  const mainViewed = useLibrary((s) => s.mainViewed);
  const hasWorks = useLibrary((s) => s.works.length > 0);
  // 未读主推荐：朱砂细外圈静态提示（阅后由 markMainViewed 清除）
  const unreadRing = hasWorks && !mainViewed;

  return (
    <div
      style={{
        position: "absolute",
        right: 0,
        top: "50%",
        transform: "translateY(-50%)",
        width: 20,
        height: 44,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          width: charging ? 14 : 10,
          height: charging ? 18 : 10,
          borderRadius: "var(--cr-radius-dot)",
          background: charging
            ? "var(--cr-ink-primary)"
            : "var(--cr-bg-dot-idle)",
          boxShadow: unreadRing ? "0 0 0 2px var(--cr-accent-cinnabar)" : undefined,
          transition:
            "width 120ms ease, height 120ms ease, background 120ms ease",
        }}
      />
    </div>
  );
}
