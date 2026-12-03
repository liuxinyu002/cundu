import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { debug } from "@tauri-apps/plugin-log";
import { InkProvider } from "@/lib/ink/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useLibrary } from "./stores/useLibrary";
import {
  initRegionEvents,
  useReaderMachine,
  BUFFER_PX,
  CURSOR_IDLE_MS,
} from "./stores/useReaderMachine";
import { devFlags } from "./config/dev";
import { useSettings } from "./stores/useSettings";
import { isUserDocId, userDocToWork, type UserDocDto, type Work } from "./types/work";
import { EdgeDot } from "./components/EdgeDot";
import { ReadingCard } from "./components/ReadingCard";

/**
 * 悬停意图速度过滤（DESIGN §2.2）：平行于边缘（右缘热区）的高速移动
 * 判定为滚动条拖拽 / 快速掠过，拒绝蓄力。以窗口内鼠标轨迹采样实现，
 * 在蓄力到期时与蓄力过程中双向拦截。
 */
const PARALLEL_SPEED_PX_MS = 0.55;
const FLICK_SPEED_PX_MS = 1.2;

export default function App() {
  const samples = useRef<{ x: number; y: number; t: number }[]>([]);

  useEffect(() => {
    let disposed = false;
    initRegionEvents().then((un) => {
      if (disposed) un();
    });
    return () => {
      disposed = true;
    };
  }, []);

  // 每日队列加载（Phase 2：数据全部经 IPC，无本地 seed）
  useEffect(() => {
    useLibrary.getState().loadQueue();
  }, []);

  // 偏好镜像加载 + settings:changed / hint:show 订阅（Phase 5）
  useEffect(() => {
    useSettings.getState().init();
  }, []);

  // 藏书册二级窗口 → 主窗展开（Phase 6，open_work_in_panel 事件表见 ROADMAP §6）：
  // 把目标作品插到当前游标之后（不重复入队），游标指向它并展开；原队列
  // 顺序完整保留（下一篇 = 原下一篇，上一篇 = 原上一篇）。展开不触发
  // markMainViewed（游标 ≥1，主推荐未读提示不被误清）。
  useEffect(() => {
    let un: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("open_work_in_panel", async (e) => {
        const workId = e.payload;
        try {
          const work = await invoke<Work>("get_work", { id: workId });
          const lib = useLibrary.getState();
          const existing = lib.works.findIndex((w) => w.id === workId);
          if (existing >= 0) {
            useReaderMachine.setState({ queueIndex: existing });
          } else {
            const qi = useReaderMachine.getState().queueIndex;
            const at = Math.min(qi + 1, lib.works.length); // 队尾结束语页则追加
            useLibrary.setState({
              works: [...lib.works.slice(0, at), work, ...lib.works.slice(at)],
            });
            useReaderMachine.setState({ queueIndex: at });
          }
          void lib.fetchState(workId);
          useReaderMachine.getState().expand();
        } catch (err) {
          console.error("open_work_in_panel failed:", err);
        }
      }),
    ).then((unFn) => {
      if (disposed) unFn();
      else un = unFn;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);

  // 合集页 → 主窗展开自存文字（change add-collections）：DTO 映射成 Work 形状后
  // 入队与展开逻辑同 open_work_in_panel（插到当前游标之后、不重复入队）。
  useEffect(() => {
    let un: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("open_user_doc_in_panel", async (e) => {
        try {
          const doc = await invoke<UserDocDto>("get_user_doc", { id: e.payload });
          const work = userDocToWork(doc);
          const lib = useLibrary.getState();
          const existing = lib.works.findIndex((w) => w.id === work.id);
          if (existing >= 0) {
            useReaderMachine.setState({ queueIndex: existing });
          } else {
            const qi = useReaderMachine.getState().queueIndex;
            const at = Math.min(qi + 1, lib.works.length);
            useLibrary.setState({
              works: [...lib.works.slice(0, at), work, ...lib.works.slice(at)],
            });
            useReaderMachine.setState({ queueIndex: at });
          }
          // 自存文字无 user_work_state（不落进度/收藏），故不 fetchState
          useReaderMachine.getState().expand();
        } catch (err) {
          console.error("open_user_doc_in_panel failed:", err);
        }
      }),
    ).then((unFn) => {
      if (disposed) unFn();
      else un = unFn;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);

  // 微点/卡片右键无响应（FR-07，A8 决议 2026-11-11）：抑制 WKWebView 默认
  // 上下文菜单；低频操作一律收归菜单栏原生菜单
  useEffect(() => {
    const onCtx = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", onCtx);
    return () => window.removeEventListener("contextmenu", onCtx);
  }, []);

  // FR-10 首次引导：首次展开展示手势提示条（一次性落库）；菜单「手势说明」
  // 重看由 useSettings 内 hint:show 监听处理（展开态直接滑出，折叠态挂起至
  // 下次展开——抽屉依附卡片，折叠时无卡片可依附）
  const phase = useReaderMachine((s) => s.phase);
  useEffect(() => {
    if (phase !== "EXPANDED" && phase !== "PINNED") return;
    const s = useSettings.getState();
    if (!s.gestureHintSeen) s.showHint(true);
    else if (s.hintPending) s.showHint(false);
  }, [phase]);

  // 微点停靠锚点校正（Phase 4 FR-01）：启动时读持久化锚点，左缘则镜像布局；
  // setEdge 在 IDLE 态会同步推送镜像热区到 Rust（修正 Rust 侧右缘默认区域）
  useEffect(() => {
    invoke<{ edge: "left" | "right"; y_ratio: number }>("get_dot_anchor")
      .then((a) => {
        useReaderMachine.getState().setEdge(a.edge === "left" ? "left" : "right");
      })
      .catch((e) => console.error("get_dot_anchor failed:", e));
  }, []);

  useEffect(() => {
    const gate = (): boolean => {
      const s = samples.current;
      if (s.length < 2) return false;
      const now = performance.now();
      const recent = s.filter((p) => now - p.t <= 100);
      if (recent.length < 2) return false;
      const a = recent[0];
      const b = recent[recent.length - 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const speed = Math.hypot(dx, dy) / Math.max(1, b.t - a.t);
      return speed > PARALLEL_SPEED_PX_MS && Math.abs(dy) >= Math.abs(dx) * 1.2;
    };
    useReaderMachine.getState().registerVelocityGate(gate);
    return () => useReaderMachine.getState().registerVelocityGate(null);
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const s = samples.current;
      const now = performance.now();
      s.push({ x: e.clientX, y: e.clientY, t: now });
      while (s.length > 0 && now - s[0].t > 150) s.shift();
      // 蓄力过程中的高速平行掠过立即拒绝
      const { phase, rejectCharge } = useReaderMachine.getState();
      if (phase === "CHARGING" && s.length >= 2) {
        const a = s[s.length - 2];
        const b = s[s.length - 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const speed = Math.hypot(dx, dy) / Math.max(1, b.t - a.t);
        if (speed > FLICK_SPEED_PX_MS && Math.abs(dy) >= Math.abs(dx) * 1.5) {
          rejectCharge();
        }
      }
    };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, []);

  // 静止隐藏光标（change reading-experience-polish R2.3）：2s 空闲计时，
  // 仅展开态且指针在卡片内才 invoke；region:exit / collapse / PINNED 由
  // 状态变化即时清计时。隐藏与恢复都由 NSCursor 语义完成（移动即恢复）。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const arm = () => {
      clear();
      const m = useReaderMachine.getState();
      if (m.phase !== "EXPANDED" || !m.inCard) return;
      timer = setTimeout(() => {
        timer = null;
        const s = useReaderMachine.getState();
        if (s.phase !== "EXPANDED" || !s.inCard) return;
        debug(`[cursor] hide invoke phase=${s.phase} inCard=${s.inCard}`);
        invoke("hide_cursor_until_move").catch((e) =>
          console.error("hide_cursor_until_move failed:", e),
        );
      }, CURSOR_IDLE_MS);
    };
    window.addEventListener("mousemove", arm, { passive: true });
    // 相位/指针位置变化即重评：进入 EXPANDED 且指针在卡内重设计时，其余一律清计时
    const unsub = useReaderMachine.subscribe((s, prev) => {
      if (s.phase === prev.phase && s.inCard === prev.inCard) return;
      if (s.phase === "EXPANDED" && s.inCard) arm();
      else clear();
    });
    return () => {
      window.removeEventListener("mousemove", arm);
      unsub();
      clear();
    };
  }, []);

  useEffect(() => {
    const favoriteCurrent = () => {
      const m = useReaderMachine.getState();
      const w = useLibrary.getState().works[m.queueIndex];
      // 队尾结束语页无作品可收藏；自存文字（ud_ 前缀）不可收藏（收藏＝策展 works 子集）
      if (!w || isUserDocId(w.id)) return;
      useLibrary.getState().toggleFavorite(w.id);
    };
    const onKey = (e: KeyboardEvent) => {
      const m = useReaderMachine.getState();
      // 不劫持系统/应用组合键（Cmd+C 复制等）；输入冲突守卫（无输入冲突时才生效）
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select") || t.isContentEditable)) return;
      if (e.key === "Escape") {
        // Esc 层级链（DESIGN §4.2）：聚焦模式先退聚焦，并取消钉住、立即收起
        if (m.focusActive) m.setFocus(false);
        if (m.phase === "PINNED" || m.phase === "EXPANDED" || m.phase === "GRACE_EXIT") m.collapse();
        debug(`[key-capture] Escape phase:${m.phase}`);
        return;
      }
      // 单键捕获仅在展开/钉住态（点击后面板成键窗，P1 验证结论）
      if (m.phase !== "EXPANDED" && m.phase !== "PINNED") return;
      const key = e.key.toLowerCase();
      // 队列切换：→/J 下一篇，←/K 上一篇
      if (e.key === "ArrowRight" || key === "j") {
        m.queueNext();
        return;
      }
      if (e.key === "ArrowLeft" || key === "k") {
        m.queuePrev();
        return;
      }
      if (key === "p") {
        m.togglePin();
        debug(`[key-capture] P phase:${m.phase}->...`);
        return;
      }
      if (key === "s") {
        favoriteCurrent();
        debug(`[key-capture] S qi:${m.queueIndex}`);
        return;
      }
      if (key === "f") {
        // 聚焦遮罩（FR-08）：遮罩窗与穿透在 Rust 侧，前端仅镜像态
        m.toggleFocus();
        debug(`[key-capture] F focus -> ${!m.focusActive}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 触控板双指横滑切篇（FR-04）：wheel deltaX 位移累计 > 30px 且横向主导；
  // 垂直滚动（deltaY 主导）不拦截，正文照常滚动。macOS 自然滚动：双指左挥
  // = deltaX 正 = 下一篇（与拖拽方向相反，与系统滚动语义一致）。
  // 阈值 55→30（2026-11-12 操作者反馈短滑无响应）。重新武装：方向反转即
  // 新手势（左右连滑无需等待）；同向连续以 150ms 无事件为边界（原 250ms + fired
  // 阻塞后续事件直到手势完全静止，含动量尾流 → 操作者反馈「须等日志打完才能再滑」）
  useEffect(() => {
    let accX = 0;
    let lastT = 0;
    let lastSign = 0;
    let fired = false;
    const SWIPE_THRESHOLD_PX = 30;
    const onWheel = (e: WheelEvent) => {
      const m = useReaderMachine.getState();
      // 垂直滚动保活（R2.4）：内容已到边界仍在滚也重置收起计时（GRACE_EXIT 中生效）
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.4) m.pokeGrace();
      if (m.phase !== "EXPANDED" && m.phase !== "PINNED") {
        debug(`[wheel] drop phase=${m.phase} dX=${e.deltaX}`);
        return;
      }
      const now = performance.now();
      if (now - lastT > 150) {
        accX = 0; // 同向手势边界：150ms 无事件
        fired = false;
      }
      lastT = now;
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.4) return; // 垂直主导 → 只滚正文
      const sign = Math.sign(e.deltaX);
      if (sign !== lastSign) {
        lastSign = sign;
        accX = 0; // 方向反转 = 新手势，立即重新武装
        fired = false;
      }
      if (fired) return; // 同一手势至多切一篇（阻住 flick 尾流连切）
      accX += e.deltaX;
      if (Math.abs(accX) > SWIPE_THRESHOLD_PX) {
        const dir = accX > 0;
        accX = 0;
        fired = true;
        debug(`[wheel] FIRE dir=${dir ? "next" : "prev"}`);
        if (dir) m.queueNext();
        else m.queuePrev();
      }
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

function HotzoneOverlay() {
  const rect = useReaderMachine((m) => m.debugRect);
  if (!import.meta.env.DEV || !devFlags.showHotzoneRect || !rect) return null;
  return (
    <>
      {/* 红框：Rust 裁决域（含 16px 离场缓冲）；蓝框：推算视觉卡片 */}
      <div
        style={{
          position: "absolute",
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
          border: "1.5px dashed rgba(220,38,38,.85)",
          background: "rgba(220,38,38,.05)",
          pointerEvents: "none",
          zIndex: 20,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: rect.x + BUFFER_PX,
          top: rect.y + BUFFER_PX,
          width: rect.width - BUFFER_PX * 2,
          height: rect.height - BUFFER_PX * 2,
          border: "1px dashed rgba(37,99,235,.55)",
          pointerEvents: "none",
          zIndex: 20,
        }}
      />
    </>
  );
}

  // Calm 模式生效（P6 设置闭环末项）：墨迹密度收敛——副笔触隐藏
  // （recipe ctx.calm 分支）+ 曲率收敛 0.5（tokens.css [data-density=calm]）
  const inkMode = useSettings((s) => s.inkMode);

  return (
    /* InkProvider：@looseleaf 墨迹引擎全局作用域（ROADMAP P3）；
       TooltipProvider：注疏气泡 delayDuration=80（DESIGN §6.2） */
    <InkProvider tier="lo" density={inkMode === "calm" ? "calm" : undefined}>
      <TooltipProvider delayDuration={80}>
        <div
          style={{
            position: "relative",
            width: "100vw",
            height: "100vh",
            overflow: "hidden",
          }}
        >
          <EdgeDot />
          <ReadingCard />
          <HotzoneOverlay />
        </div>
      </TooltipProvider>
    </InkProvider>
  );
}
