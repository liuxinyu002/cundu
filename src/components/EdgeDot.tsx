/*
 * EdgeDot — 10×10 视觉手绘墨滴（Phase 1 为纯 CSS 圆点，手绘形态 P3）
 * 外围 20×44 隐形热区即窗口 IDLE 态唯一可交互区域（Rust 侧裁决穿透）。
 *
 * Phase 4（FR-01）：沿边缘上下拖拽调整位置（Rust 实时 nudge，松手按百分比
 * 持久化）；水平拖过阈值切换左/右贴边（set_dot_anchor），前端 setEdge 镜像布局。
 * 拖拽期间经 setDragging 抑制蓄力与收起（区域临时扩为全包络，防丢事件）。
 */
import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDrag } from "@use-gesture/react";
import { useReaderMachine } from "../stores/useReaderMachine";
import { useLibrary } from "../stores/useLibrary";

/** 水平拖过此距离且纵向主导不成立 → 换边（FR-01 左右镜像） */
const EDGE_SWITCH_PX = 44;

/** dot-anchor DTO（panel.rs AnchorDto） */
interface AnchorDto {
  edge: "left" | "right";
  y_ratio: number;
}

export function EdgeDot() {
  const phase = useReaderMachine((s) => s.phase);
  const edge = useReaderMachine((s) => s.edge);
  const charging = phase === "CHARGING";
  const mainViewed = useLibrary((s) => s.mainViewed);
  const hasWorks = useLibrary((s) => s.works.length > 0);
  // 未读主推荐：朱砂细外圈静态提示（阅后由 markMainViewed 清除）
  const unreadRing = hasWorks && !mainViewed;
  const [grabbing, setGrabbing] = useState(false);

  // 拖拽增量按 rAF 合并成一次 IPC，避免 120Hz 触控板逐事件 invoke
  const pendingDy = useRef(0);
  const rafId = useRef(0);
  const lastY = useRef<number | null>(null);
  const switched = useRef(false);
  // 纯点按不进入拖拽模式（不重置悬停蓄力，保 P1 悬停→展开时序）；移动 3px 后接管
  const engaged = useRef(false);

  const flushDy = () => {
    if (pendingDy.current !== 0) {
      const dy = pendingDy.current;
      pendingDy.current = 0;
      invoke("nudge_dot", { dyPx: dy }).catch((e) => console.error("nudge_dot failed:", e));
    }
  };

  /** 释放/强制结算：冲刷增量 + 持久化百分比位置 + 恢复状态机与光标。
   *  正常松手、拖拽取消、换边后光标越出窗口（region:exit 强制结算）三条路径共用 */
  const release = () => {
    if (!engaged.current) return;
    engaged.current = false;
    if (rafId.current !== 0) {
      cancelAnimationFrame(rafId.current);
      rafId.current = 0;
    }
    flushDy();
    lastY.current = null;
    switched.current = false;
    setGrabbing(false);
    useReaderMachine.getState().setDragging(false);
    invoke<AnchorDto>("commit_dot_position")
      .then((a) => useReaderMachine.getState().setEdge(a.edge))
      .catch((e) => console.error("commit_dot_position failed:", e));
  };

  const bind = useDrag(
    (state) => {
      // @use-gesture 生命周期是 first/last/canceled（state.type 是 DOM 事件名）
      if (state.first) return; // 纯点按不进拖拽模式（不重置悬停蓄力，保 P1 时序）
      if (!state.last) {
        if (!engaged.current) {
          if (state.buttons === 0) return; // 窗外释放后无按键的悬停余波
          // 移动 3px 后接管拖拽；未及阈值视为点按
          if (Math.hypot(state.offset[0], state.offset[1]) < 3) return;
          engaged.current = true;
          useReaderMachine.getState().setDragging(true, release);
          setGrabbing(true);
        }
        const [dx, dy] = state.offset;
        // 垂直：增量 nudge（窗口实时跟随）
        if (lastY.current !== null) pendingDy.current += dy - lastY.current;
        lastY.current = dy;
        if (rafId.current === 0) {
          rafId.current = requestAnimationFrame(() => {
            rafId.current = 0;
            flushDy();
          });
        }
        // 水平：一次性换边（换边后窗口瞬移，后续 dx 不再判定；光标落在窗外，
        // region:exit 触发 machine 强制结算 → release）
        if (!switched.current && Math.abs(dx) > EDGE_SWITCH_PX) {
          switched.current = true;
          const nextEdge = edge === "left" ? "right" : "left";
          invoke<AnchorDto>("set_dot_anchor", { edge: nextEdge })
            .then((a) => useReaderMachine.getState().setEdge(a.edge))
            .catch((e) => console.error("set_dot_anchor failed:", e));
        }
        return;
      }
      // 正常松手 / 系统取消
      release();
    },
    { pointer: { buttons: [1] } },
  );

  return (
    <div
      {...bind()}
      style={{
        position: "absolute",
        // 左右镜像停靠（FR-01）；热区拖拽把手即整块 20×44
        ...(edge === "left" ? { left: 0 } : { right: 0 }),
        top: "50%",
        transform: "translateY(-50%)",
        width: 20,
        height: 44,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: grabbing ? "grabbing" : "grab",
        touchAction: "none",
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
          transform: grabbing ? "scale(1.25)" : undefined,
          transition:
            "width 120ms ease, height 120ms ease, background 120ms ease, transform 120ms ease",
        }}
      />
    </div>
  );
}
