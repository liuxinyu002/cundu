import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { debug } from "@tauri-apps/plugin-log";
import type { Work } from "../types/work";
import { useLibrary } from "./useLibrary";

/*
 * 核心状态机（DESIGN §2.1）：
 *   IDLE_DOT → CHARGING → EXPANDED ↔ GRACE_EXIT → IDLE_DOT
 * （PINNED 状态 Phase 4 加入。）
 *
 * 区域与鼠标穿透由 Rust 侧统一裁决：前端仅在本文件中调用 set_region 同步
 * 「当前可交互矩形」（窗口相对逻辑坐标），Rust 全局鼠标监听在进出矩形时
 * 翻转 set_ignore_cursor_events 并回发 region:enter / region:exit 事件。
 */

export type Phase = "IDLE_DOT" | "CHARGING" | "EXPANDED" | "GRACE_EXIT";
export type RegionKind = "hotzone" | "card";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** DESIGN §2.2 核心时间参数 */
export const CHARGE_MS = 180;
export const GRACE_MS = 250;

/** 包络与热区常量（窗口相对，CSS px）；2026-11-09 排印调参 420→440（与 panel.rs/tauri.conf 同步） */
export const ENVELOPE = { width: 440, height: 480 };
/** IDLE 态唯一可交互区：右缘 20×44 热区（视觉微点居中） */
export const HOTZONE: Rect = {
  x: ENVELOPE.width - 20,
  y: ENVELOPE.height / 2 - 22,
  width: 20,
  height: 44,
};
/** 离场安全缓冲带 */
export const BUFFER_PX = 16;

let chargeTimer: ReturnType<typeof setTimeout> | null = null;
let graceTimer: ReturnType<typeof setTimeout> | null = null;
let velocityGate: (() => boolean) | null = null;
/** 最近一次实测/预估的卡片原始矩形（expandRegionForBubble 并集基底） */
let lastCardRect: Rect | null = null;

function clearTimers() {
  if (chargeTimer !== null) {
    clearTimeout(chargeTimer);
    chargeTimer = null;
  }
  if (graceTimer !== null) {
    clearTimeout(graceTimer);
    graceTimer = null;
  }
}

function inflate(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + by * 2,
    height: rect.height + by * 2,
  };
}

/** 展开动画前预估卡片区域（渲染后由 ReadingCard 实测覆盖） */
function estimateCardRect(work: Work): Rect {
  const lines = work.paragraphs.length;
  const estH = Math.min(
    440,
    Math.max(140, lines * 26 + 24 /* meta */ + 32 /* padding */),
  );
  const cardW = work._computed.target_width_px;
  const card: Rect = {
    x: ENVELOPE.width - BUFFER_PX - cardW,
    y: ENVELOPE.height / 2 - estH / 2,
    width: cardW,
    height: estH,
  };
  return clampToEnvelope(inflate(card, BUFFER_PX));
}

/** 队尾结束语页的预估卡片（固定小卡；与作品预估一致经 inflate+clamp ——
 * 否则裸矩形右缘 404 盖不住微点（x≈405~415），展开即被判 exit、闪现即收） */
const END_CARD: Rect = clampToEnvelope(
  inflate(
    {
      x: ENVELOPE.width - BUFFER_PX - 240,
      y: ENVELOPE.height / 2 - 70,
      width: 240,
      height: 110,
    },
    BUFFER_PX,
  ),
);

function clampToEnvelope(rect: Rect): Rect {
  const x = Math.max(0, Math.min(rect.x, ENVELOPE.width - 1));
  const y = Math.max(0, rect.y);
  const width = Math.min(rect.width, ENVELOPE.width - x);
  const height = Math.min(rect.height, ENVELOPE.height - y);
  return { x, y, width, height };
}

function pushRegion(kind: RegionKind, rect: Rect) {
  invoke("set_region", { kind, rect }).catch((e) => console.error(e));
}

interface ReaderMachine {
  phase: Phase;
  /** 队列游标：0..works.length；等于 works.length 时为队尾结束语页 */
  queueIndex: number;
  /** 蓄力被速度过滤拒绝后，必须先离开热区才能再次蓄力 */
  rejected: boolean;
  enterRegion: (kind: RegionKind) => void;
  exitRegion: (kind: RegionKind) => void;
  expand: () => void;
  collapse: () => void;
  /** 拒绝当前蓄力（平行边缘高速移动判定为滚动条拖拽） */
  rejectCharge: () => void;
  /** ReadingCard 渲染后实测卡片矩形，覆盖预估值 */
  refreshCardRect: (rect: Rect) => void;
  /** 注疏气泡浮出卡片+缓冲带时，把可交互区域扩为「卡片∪气泡」；
   * 传 null 恢复纯卡片区域（气泡关闭）。否则鼠标移上气泡会触发 exit→收起。 */
  expandRegionForBubble: (bubbleRect: Rect | null) => void;
  registerVelocityGate: (gate: (() => boolean) | null) => void;
  /** 键盘切篇（←/→/J/K）；手势切篇 P4 接入，共用本入口 */
  queueNext: () => void;
  queuePrev: () => void;
}

export const useReaderMachine = create<ReaderMachine>()((set, get) => ({
  phase: "IDLE_DOT",
  queueIndex: 0,
  rejected: false,

  enterRegion: (kind) => {
    const { phase, rejected, queueIndex } = get();
    debug(`[machine] enter(${kind}) phase=${phase} qi=${queueIndex} rej=${rejected}`);
    if (kind === "hotzone") {
      if (phase !== "IDLE_DOT" || rejected) return;
      set({ phase: "CHARGING" });
      chargeTimer = setTimeout(() => {
        chargeTimer = null;
        if (velocityGate?.()) {
          get().rejectCharge();
          return;
        }
        get().expand();
      }, CHARGE_MS);
    } else if (kind === "card") {
      if (phase === "GRACE_EXIT") {
        if (graceTimer !== null) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        set({ phase: "EXPANDED" });
      }
    }
  },

  exitRegion: (kind) => {
    const { phase, queueIndex } = get();
    debug(`[machine] exit(${kind}) phase=${phase} qi=${queueIndex}`);
    if (kind === "hotzone") {
      if (phase === "CHARGING") {
        if (chargeTimer !== null) {
          clearTimeout(chargeTimer);
          chargeTimer = null;
        }
        set({ phase: "IDLE_DOT", rejected: true });
      }
    } else if (kind === "card") {
      if (phase === "EXPANDED") {
        set({ phase: "GRACE_EXIT" });
        graceTimer = setTimeout(() => {
          graceTimer = null;
          get().collapse();
        }, GRACE_MS);
      }
    }
  },

  expand: () => {
    const { phase, queueIndex } = get();
    if (phase === "EXPANDED") return;
    chargeTimer = null;
    const works = useLibrary.getState().works;
    if (works.length === 0) {
      debug(`[machine] expand BLOCKED: works empty qi=${queueIndex}`);
      return; // 队列未就绪时不展开
    }
    debug(`[machine] expand qi=${queueIndex} end=${queueIndex >= works.length}`);
    // 先推送预估区域（渲染后 refreshCardRect 实测覆盖），
    // 避免光标从热区移向卡片的瞬间被误判离开区域。
    const rect =
      queueIndex >= works.length
        ? END_CARD
        : estimateCardRect(works[queueIndex]);
    lastCardRect = rect;
    pushRegion("card", rect);
    // 未读主推荐：展开即阅（P2 语义），Rust 侧落库
    if (queueIndex === 0) useLibrary.getState().markMainViewed();
    set({ phase: "EXPANDED" });
  },

  collapse: () => {
    clearTimers();
    set({ phase: "IDLE_DOT", rejected: false });
    pushRegion("hotzone", HOTZONE);
  },

  rejectCharge: () => {
    if (chargeTimer !== null) {
      clearTimeout(chargeTimer);
      chargeTimer = null;
    }
    set({ phase: "IDLE_DOT", rejected: true });
  },

  refreshCardRect: (rect) => {
    const { phase } = get();
    if (phase !== "EXPANDED" && phase !== "GRACE_EXIT") return;
    lastCardRect = rect;
    pushRegion("card", clampToEnvelope(inflate(rect, BUFFER_PX)));
  },

  expandRegionForBubble: (bubbleRect) => {
    const { phase } = get();
    if (phase !== "EXPANDED" && phase !== "GRACE_EXIT") return;
    if (!bubbleRect) {
      // 气泡关闭：恢复纯卡片区域（同 kind 替换不裁决，下一次 mousemove 重评）
      if (lastCardRect) pushRegion("card", clampToEnvelope(inflate(lastCardRect, BUFFER_PX)));
      return;
    }
    if (!lastCardRect) return;
    const x0 = Math.min(lastCardRect.x, bubbleRect.x);
    const y0 = Math.min(lastCardRect.y, bubbleRect.y);
    const x1 = Math.max(lastCardRect.x + lastCardRect.width, bubbleRect.x + bubbleRect.width);
    const y1 = Math.max(lastCardRect.y + lastCardRect.height, bubbleRect.y + bubbleRect.height);
    pushRegion("card", clampToEnvelope(inflate({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, BUFFER_PX)));
  },

  registerVelocityGate: (gate) => {
    velocityGate = gate;
  },

  queueNext: () => {
    const { phase, queueIndex } = get();
    if (phase !== "EXPANDED") {
      debug(`[machine] next SKIP phase=${phase} qi=${queueIndex}`);
      return; // 手势/键切篇限展开态（P4 扩 GRACE_EXIT）
    }
    const works = useLibrary.getState().works;
    if (queueIndex >= works.length) return; // 已在队尾结束语页
    debug(`[machine] next ${queueIndex}->${queueIndex + 1}`);
    const next = queueIndex + 1;
    set({ queueIndex: next });
    const rect =
      next >= works.length ? END_CARD : estimateCardRect(works[next]);
    lastCardRect = rect;
    pushRegion("card", rect);
  },

  queuePrev: () => {
    const { phase, queueIndex } = get();
    if (phase !== "EXPANDED") {
      debug(`[machine] prev SKIP phase=${phase} qi=${queueIndex}`);
      return;
    }
    if (queueIndex === 0) return;
    const works = useLibrary.getState().works;
    const prev = Math.min(queueIndex - 1, works.length - 1);
    debug(`[machine] prev ${queueIndex}->${prev} works=${works.length}`);
    set({ queueIndex: prev });
    const rect = estimateCardRect(works[prev]);
    lastCardRect = rect;
    pushRegion("card", rect);
  },
}));

/** App 挂载时调用：订阅 Rust 侧区域进出事件（唯一权威来源） */
export async function initRegionEvents(): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  const unlisteners = await Promise.all([
    listen<{ kind: RegionKind }>("region:enter", (e) =>
      useReaderMachine.getState().enterRegion(e.payload.kind),
    ),
    listen<{ kind: RegionKind }>("region:exit", (e) =>
      useReaderMachine.getState().exitRegion(e.payload.kind),
    ),
  ]);

  return () => {
    for (const un of unlisteners) un();
  };
}
