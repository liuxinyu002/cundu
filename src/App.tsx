import { useEffect, useRef } from "react";
import { debug } from "@tauri-apps/plugin-log";
import { InkProvider } from "@/lib/ink/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useLibrary } from "./stores/useLibrary";
import {
  initRegionEvents,
  useReaderMachine,
} from "./stores/useReaderMachine";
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { phase, collapse, queueNext, queuePrev } = useReaderMachine.getState();
      if (e.key === "Escape") {
        // Phase 1：EXPANDED/GRACE_EXIT 下立即收起（钉住/聚焦 P4/P5 接入）
        if (phase === "EXPANDED" || phase === "GRACE_EXIT") collapse();
        debug(`[key-capture] Escape phase:${phase}`);
        return;
      }
      // 队列切换：←/→（手势切篇 P4）
      if (phase === "EXPANDED" && e.key === "ArrowRight") {
        queueNext();
        return;
      }
      if (phase === "EXPANDED" && e.key === "ArrowLeft") {
        queuePrev();
        return;
      }
      // 单键捕获可靠性验证（PRD §6.2 验证项 2）——P4 接入 P/S/F 真实语义
      const key = e.key.toLowerCase();
      if (["p", "s", "f"].includes(key)) {
        debug(`[key-capture] ${e.key} phase:${phase}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    /* InkProvider：@looseleaf 墨迹引擎全局作用域（ROADMAP P3）；
       TooltipProvider：注疏气泡 delayDuration=80（DESIGN §6.2） */
    <InkProvider tier="lo">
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
        </div>
      </TooltipProvider>
    </InkProvider>
  );
}
