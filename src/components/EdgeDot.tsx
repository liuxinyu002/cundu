/*
 * EdgeDot — 10×10 视觉手绘墨滴（Phase 1 为纯 CSS 圆点，手绘形态 P3）
 * 外围 20×44 隐形热区即窗口 IDLE 态唯一可交互区域（Rust 侧裁决穿透）。
 *
 * Phase 4（FR-01）：沿边缘上下拖拽调整位置（Rust 实时 nudge，松手按百分比
 * 持久化）；向内侧橡皮筋拉动（1:1 跟手 → 阻尼段，拉过阈值微点染朱砂）
 * 松手贴到对侧边缘（set_dot_anchor），前端 setEdge 镜像布局。
 * 拖拽期间经 setDragging 抑制蓄力与收起（区域临时扩为全包络，防丢事件）。
 */
import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDrag } from "@use-gesture/react";
import { animate, motion, useMotionValue } from "motion/react";
import { useReaderMachine } from "../stores/useReaderMachine";
import { useLibrary } from "../stores/useLibrary";
import { unreadRingRecipe } from "../lib/ink/recipes/cundu-ink";
import { useInk } from "@/lib/ink/react";

/** 横向拉动橡皮筋：1:1 跟手段长 → 阻尼段（缓冲感，越拉越沉） */
const PULL_FOLLOW_PX = 20;
const PULL_RESIST = 0.3;
/** 松手换边阈值（光标向内侧的原始位移；向外侧钳 0 永不触发） */
const PULL_COMMIT_PX = 60;

const rubber = (u: number) =>
  u <= PULL_FOLLOW_PX
    ? Math.max(0, u) // 向外（负值）钳在边缘，拉不出去
    : PULL_FOLLOW_PX + (u - PULL_FOLLOW_PX) * PULL_RESIST;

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
  // 未读外圈墨迹形态（P7 终调）：同 seed 确定性，宿主固定 20×20，状态变化仅切换 opacity 零重生成
  const ring = useInk({ recipe: unreadRingRecipe, params: {}, seed: "dot|unread", pad: 3 });

  // 拖拽增量按 rAF 合并成一次 IPC，避免 120Hz 触控板逐事件 invoke。
  // 增量取自 event.screenY（屏幕坐标）：视口坐标会被窗口自身的移动污染
  // （窗口在静止光标下上移 10 → clientY 反向漂移 10 → 过量矫正 → 振荡）
  const pendingDy = useRef(0);
  const rafId = useRef(0);
  const lastScreenY = useRef<number | null>(null);
  // 按压自测与位移基线（引擎 offset/movement 跨手势累积且强制结算后残留
  // 活跃态，不可信；一律从 event 坐标自算）
  const pressRef = useRef(false);
  const originX = useRef(0);
  const originScreenY = useRef(0);
  // 纯点按不进入拖拽模式（不重置悬停蓄力，保 P1 悬停→展开时序）；移动 3px 后接管
  const engaged = useRef(false);
  // 横向拉动：微点向内侧的视觉位移（橡皮筋）；越过阈值 → 朱砂蓄势，松手换边
  const pull = useMotionValue(0);
  const lastInward = useRef(0);
  const [pullArmed, setPullArmed] = useState(false);

  /** 返回 invoke promise：释放链路先等最终 nudge 入主线程队列再 commit，
   *  保证 commit 读到的帧含最后一段增量（主队列 FIFO） */
  const flushDy = (): Promise<void> => {
    if (pendingDy.current !== 0) {
      const dy = pendingDy.current;
      pendingDy.current = 0;
      return invoke("nudge_dot", { dyPx: dy })
        .then(() => undefined)
        .catch((e) => console.error("nudge_dot failed:", e));
    }
    return Promise.resolve();
  };

  /** 释放/强制结算：冲刷增量 + 持久化百分比位置 + 恢复状态机与光标。
   *  正常松手、拖拽取消、光标越出窗口（region:exit 强制结算）三条路径共用。
   *  换边：先 commit（从当前帧刷新锚点 y，不动窗口）再 set_dot_anchor ——
   *  陈旧 y 重摆窗口会把拖拽高度丢掉；锚点刷新后换边保持原高度 */
  const release = () => {
    if (!engaged.current) return;
    engaged.current = false;
    if (rafId.current !== 0) {
      cancelAnimationFrame(rafId.current);
      rafId.current = 0;
    }
    flushDy();
    lastScreenY.current = null;
    setGrabbing(false);
    useReaderMachine.getState().setDragging(false);
    animate(pull, 0, { type: "spring", stiffness: 320, damping: 26 });
    const armed = lastInward.current >= PULL_COMMIT_PX;
    lastInward.current = 0;
    setPullArmed(false);
    const next = armed ? (edge === "left" ? "right" : "left") : null;
    // 先冲刷最终增量、再 commit、最后换边：commit 从当前帧反算 y（不动窗口）
    // 并回写内存锚点，set_dot_anchor 读到的才是新鲜 y —— 换边保持原高度
    flushDy()
      .then(() => invoke<AnchorDto>("commit_dot_position"))
      .then((a) => {
        useReaderMachine.getState().setEdge(a.edge);
        return next
          ? invoke<AnchorDto>("set_dot_anchor", { edge: next }).then((a2) =>
              useReaderMachine.getState().setEdge(a2.edge),
            )
          : null;
      })
      .catch((e) => console.error("dot position commit failed:", e));
  };

  const bind = useDrag(
    (state) => {
      const ev = state.event as PointerEvent;
      // 新按压自测（引擎强制结算后残留活跃态时 first 不可靠，用 down 跳变补判）：
      // 纯点按不进拖拽模式（不重置悬停蓄力，保 P1 时序）
      if (state.first || (state.down && !pressRef.current)) {
        pressRef.current = true;
        engaged.current = false;
        originX.current = ev.clientX;
        originScreenY.current = ev.screenY;
        return;
      }
      if (!state.down) {
        // pointerup / pointercancel 与引擎残留手势下的 hover 余波
        pressRef.current = false;
        if (state.last) release(); // release 内部有 engaged 守卫，纯点按无副作用
        return;
      }
      if (!engaged.current) {
        if (state.buttons === 0) return; // 无按键不接管
        // 移动 3px 后接管拖拽；未及阈值视为点按
        if (
          Math.hypot(ev.clientX - originX.current, ev.screenY - originScreenY.current) < 3
        )
          return;
        engaged.current = true;
        useReaderMachine.getState().setDragging(true, release);
        setGrabbing(true);
      }
      // 横向：向内侧拉动（橡皮筋缓冲，向外钳 0）；越过阈值微点染朱砂蓄势。
      // 位移自测（clientX − 基线）：引擎 offset 跨手势累积，免疫残留污染
      const dx = ev.clientX - originX.current;
      const inward = edge === "right" ? -dx : dx;
      lastInward.current = inward;
      pull.set(rubber(inward) * (edge === "right" ? -1 : 1));
      setPullArmed(inward >= PULL_COMMIT_PX);
      // 垂直：屏幕坐标增量 nudge（窗口实时跟随，不受窗口自身移动干扰）
      if (lastScreenY.current !== null) pendingDy.current += ev.screenY - lastScreenY.current;
      lastScreenY.current = ev.screenY;
      if (rafId.current === 0) {
        rafId.current = requestAnimationFrame(() => {
          rafId.current = 0;
          flushDy();
        });
      }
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
        // 高于卡片层（把手 3/折角 4/印章 5）：拉动时微点滑过展开卡片保持可见可抓
        zIndex: 6,
      }}
    >
      {/* 未读主推荐：朱砂手绘细外圈（P7 终调：box-shadow 圆环 → 墨迹椭圆环）。
          蓄力/拖拽蓄势时淡出（微点形态接管）；pointerEvents:none 不参与热区裁决 */}
      {unreadRing && (
        <div
          ref={ring.hostRef}
          {...ring.hostProps}
          className="isolate"
          style={{
            position: "absolute",
            left: "50%",
            top: "50%",
            width: 20,
            height: 20,
            transform: "translate(-50%, -50%)",
            pointerEvents: "none",
            opacity: charging || pullArmed ? 0 : 1,
            transition: "opacity 120ms ease",
          }}
        >
          {ring.node}
        </div>
      )}
      {/* 横向拉动橡皮筋（向内侧，方向随停靠边镜像）；分离 motion 层避免与
          use-gesture bind 的 onDrag prop 冲突 */}
      <motion.div style={{ x: pull, display: "flex" }}>
        <div
          style={{
            width: charging ? 14 : 10,
            height: charging ? 18 : 10,
            borderRadius: "var(--cr-radius-dot)",
            background: charging
              ? "var(--cr-ink-primary)"
              : pullArmed
                ? "var(--cr-accent-cinnabar)" // 拉过阈值：朱砂蓄势，松手即贴对侧
                : "var(--cr-bg-dot-idle)",
            // 未读提示已升级为手绘墨迹外圈（unreadRingRecipe），不再叠加 CSS 圆环
            transform: grabbing ? "scale(1.25)" : undefined,
            transition:
              "width 120ms ease, height 120ms ease, background 120ms ease, transform 120ms ease",
          }}
        />
      </motion.div>
    </div>
  );
}
