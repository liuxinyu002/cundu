import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { debug } from "@tauri-apps/plugin-log";
import { useLibrary } from "./useLibrary";
import {
  BUFFER_PX,
  ENVELOPE,
  endCardRect,
  estimateCardRect,
  hotzoneRect,
  type Edge,
  type Rect,
} from "../lib/dock";
import { shouldFlash } from "../lib/reading-view";

/*
 * 核心状态机（DESIGN §2.1）：
 *   IDLE_DOT → CHARGING → EXPANDED ↔ GRACE_EXIT → IDLE_DOT
 *                         EXPANDED ⇄ PINNED（Phase 4：折角/P 键切换）
 *
 * 区域与鼠标穿透由 Rust 侧统一裁决：前端仅在本文件中调用 set_region 同步
 * 「当前可交互矩形」（窗口相对逻辑坐标），Rust 全局鼠标监听在进出矩形时
 * 翻转 set_ignore_cursor_events 并回发 region:enter / region:exit 事件。
 */

export type Phase = "IDLE_DOT" | "CHARGING" | "EXPANDED" | "GRACE_EXIT" | "PINNED";
export type RegionKind = "hotzone" | "card";
export type { Edge, Rect };

/** DESIGN §2.2 核心时间参数；GRACE 实测 250ms 收起偏急促，调至 600ms 缓和
 *  （配合 8px 迟滞带，真离场后短暂停顿也不会闪收） */
export const CHARGE_MS = 180;
export const GRACE_MS = 600;

/** 静止隐藏光标（change reading-experience-polish R2.3，D9）：指针静止阈值 */
export const CURSOR_IDLE_MS = 2000;
/** 隔时重开归位高亮（R3.2，D9）：收起超过 10 秒才算「隔时」（验证期缩短，原 3 分钟） */
export const REOPEN_FLASH_THRESHOLD_MS = 10_000;

// 停靠几何常量与镜像矩形计算上移至 lib/dock.ts（Phase 4 左右镜像），此处转出维持兼容
export { BUFFER_PX, ENVELOPE, hotzoneRect };

let chargeTimer: ReturnType<typeof setTimeout> | null = null;
let graceTimer: ReturnType<typeof setTimeout> | null = null;
let velocityGate: (() => boolean) | null = null;
/** 拖拽强制结算回调（卡片拖拽中光标越出窗口时由 region:exit 触发） */
let forceDragEnd: (() => void) | null = null;
/** 最近一次实测/预估的卡片原始矩形（expandRegionForBubble 并集基底） */
let lastCardRect: Rect | null = null;

/** 最近一次收起时刻（R3.2 归位判定；纯内存，进程重启即失 —— Non-Goal 不落库） */
let lastCollapseAt: number | null = null;
/** 各篇最近锚点段（workId → 段索引 + 内容指纹，用于切篇后指纹校验） */
const anchorMemory = new Map<string, { paragraphIndex: number; contentHash: string }>();

/** 记录锚点段（change reading-experience-polish R3.1 → R3.2 共用，内存级） */
export function recordAnchorMemory(workId: string, paragraphIndex: number, contentHash: string) {
  anchorMemory.set(workId, { paragraphIndex, contentHash });
}

/** 本次收起会话的归位判定缓存（stamp = lastCollapseAt）：同一会话内重复挂载
 *  （StrictMode 双执行 / 字号切换）返回同一结论，不丢闪也不重复闪 */
let reopenDecided: { stamp: number; workId: string; index: number | null } | null = null;

/**
 * 重开归位（R3.2）：收起超 10 秒 + 已读到中途 + 内容指纹一致才返回锚点段索引。
 * 判定按「收起时刻」谓词缓存，切篇（workId 变）即自然不命中。
 */
export function takeReopenFlash(
  workId: string,
  contentHash: string,
  scrollTop: number,
): number | null {
  const stamp = lastCollapseAt;
  if (stamp === null) return null;
  if (reopenDecided?.stamp !== stamp || reopenDecided.workId !== workId) {
    const mem = anchorMemory.get(workId);
    const fired = shouldFlash(stamp, Date.now(), scrollTop, REOPEN_FLASH_THRESHOLD_MS);
    const index = fired && !!mem && mem.contentHash === contentHash ? mem.paragraphIndex : null;
    reopenDecided = { stamp, workId, index };
    debug(
      `[reopen] ${index === null ? "skip" : "flash"} work=${workId} top=${Math.round(scrollTop)} fired=${fired} mem=${mem ? mem.paragraphIndex : "none"}`,
    );
  }
  return reopenDecided.stamp === stamp ? reopenDecided.index : null;
}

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

function pushRegion(kind: RegionKind, rect: Rect) {
  useReaderMachine.setState({ debugRect: rect });
  invoke("set_region", { kind, rect }).catch((e) => console.error(e));
}

interface ReaderMachine {
  phase: Phase;
  /** 微点停靠边（FR-01 镜像）：默认右缘，启动时从持久化锚点校正 */
  edge: Edge;
  /** 队列游标：0..works.length；等于 works.length 时为队尾结束语页 */
  queueIndex: number;
  /** 蓄力被速度过滤拒绝后，必须先离开热区才能再次蓄力 */
  rejected: boolean;
  /** 拖拽进行中（卡片切篇拖拽 / 微点位置拖拽）：抑制收起与蓄力，可交互区临时扩为全包络 */
  dragging: boolean;
  /** 指针是否在卡片内（最近一次 region:enter/exit(card) 裁决；静止隐藏光标判定用） */
  inCard: boolean;
  /** 展开计数器（每次真正展开 +1）：归位高亮以它为触发沿，而不是相位订阅——
   *  收起动画卡住时 WorkBody 不重挂也不见相位边沿，nonce 仍会变 */
  reopenNonce: number;
  /** 滚动保活（R2.4）：GRACE_EXIT 计时中滚动 → 重置收起计时 */
  pokeGrace: () => void;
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
  /** 键盘/手势切篇（←/→/J/K + 拖拽横甩） */
  queueNext: () => void;
  queuePrev: () => void;
  /** 折角点击 / P 键：EXPANDED ⇄ PINNED */
  togglePin: () => void;
  /** 微点停靠边切换（Rust 侧持久化并移动窗口，前端镜像布局） */
  setEdge: (edge: Edge) => void;
  /** 聚焦模式（FR-08，P5）：遮罩窗由 Rust 管理，此处为前端镜像态。
   * focus:changed 事件权威同步；setFocus 乐观翻转 + invoke */
  focusActive: boolean;
  setFocusActive: (on: boolean) => void;
  setFocus: (on: boolean) => void;
  toggleFocus: () => void;
  /** 拖拽生命周期：置 true 时区域扩为全包络并抑制 exit 收起/蓄力；
   *  onForceEnd：拖拽中光标越出窗口（拖拽事件流断供）时的强制结算回调 */
  setDragging: (on: boolean, onForceEnd?: () => void) => void;
  /** [dev] 最近推送的 region 矩形（devFlags.showHotzoneRect 可视化用，不入持久化） */
  debugRect: Rect | null;
}

export const useReaderMachine = create<ReaderMachine>()((set, get) => ({
  phase: "IDLE_DOT",
  edge: "right",
  queueIndex: 0,
  rejected: false,
  dragging: false,
  inCard: false,
  reopenNonce: 0,
  focusActive: false,
  /** [dev] 最近推送的 region 矩形（devFlags.showHotzoneRect 可视化用，不入持久化） */
  debugRect: null,

  enterRegion: (kind) => {
    const { phase, rejected, queueIndex, dragging } = get();
    debug(`[machine] enter(${kind}) phase=${phase} qi=${queueIndex} rej=${rejected}`);
    if (dragging) return; // 拖拽期间区域临时全包络，进出事件不驱动状态机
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
      set({ inCard: true });
      if (phase === "GRACE_EXIT") {
        if (graceTimer !== null) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        set({ phase: "EXPANDED" });
      }
      // PINNED：重入仅恢复鼠标交互，状态不变
    }
  },

  exitRegion: (kind) => {
    const { phase, queueIndex, dragging } = get();
    debug(`[machine] exit(${kind}) phase=${phase} qi=${queueIndex}`);
    if (kind === "hotzone") {
      if (phase === "CHARGING") {
        if (chargeTimer !== null) {
          clearTimeout(chargeTimer);
          chargeTimer = null;
        }
        set({ phase: "IDLE_DOT" });
      } else if (phase === "IDLE_DOT" && get().rejected) {
        // 离开热区即解除蓄力拒绝（P1 文档语义：被拒后先离开才能再次蓄力）。
        // 修复：原实现 rejected 仅在 collapse() 复位，而 collapse 依赖展开、
        // 展开又依赖蓄力 —— 一次拒绝/中断后 hover 永久死锁（P1 遗留，
        // 微点拖拽后的纵向手部动作高频触发，2026-11-09 实测）
        set({ rejected: false });
      }
    } else if (kind === "card") {
      set({ inCard: false });
      // 拖拽跟手中光标越出窗口：webview 事件流断供（pointerup 收不到），
      // 借 Rust 全局 LeftMouseDragged 监听仍在评估的机会，强制结算拖拽（甩出即切篇）
      if (dragging) {
        const f = forceDragEnd;
        forceDragEnd = null;
        f?.();
        return;
      }
      // GRACE_EXIT 仅从 EXPANDED 进入；PINNED 驻留不受离场缓冲影响（FR-05）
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
    const { phase, queueIndex, edge } = get();
    if (phase === "EXPANDED" || phase === "PINNED") return;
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
        ? endCardRect(edge)
        : estimateCardRect(works[queueIndex], edge);
    // estimate 已含缓冲带；lastCardRect 统一存【原始】矩形，转入时 deflate
    lastCardRect = deflate(rect, BUFFER_PX);
    pushRegion("card", rect);
    // 未读主推荐：展开即阅（P2 语义），Rust 侧落库
    if (queueIndex === 0) useLibrary.getState().markMainViewed();
    set((s) => ({ phase: "EXPANDED", reopenNonce: s.reopenNonce + 1 }));
  },

  collapse: () => {
    clearTimers();
    // 隔时重开归位高亮（R3.2）：记收起时刻，纯内存
    lastCollapseAt = Date.now();
    debug(`[machine] collapse stamp=${lastCollapseAt}`);
    // 聚焦依附阅读场景：卡片收起即退聚焦（FR-08）。Esc 链已在 App 层先行
    // 退出（此处 focusActive 已为 false，不重复 invoke）
    if (get().focusActive) {
      get().setFocus(false);
    }
    set({ phase: "IDLE_DOT", rejected: false });
    pushRegion("hotzone", hotzoneRect(get().edge));
  },

  /** 滚动保活（R2.4）：仅在 GRACE_EXIT 且收起计时器活跃时重置 600ms，
   *  不新建计时器（非 GRACE_EXIT 相位滚动不产生任何影响） */
  pokeGrace: () => {
    if (get().phase !== "GRACE_EXIT" || graceTimer === null) return;
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => {
      graceTimer = null;
      get().collapse();
    }, GRACE_MS);
    debug(`[machine] pokeGrace reset GRACE_EXIT → ${GRACE_MS}ms`);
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
    if (phase !== "EXPANDED" && phase !== "GRACE_EXIT" && phase !== "PINNED") return;
    lastCardRect = rect;
    pushRegion("card", clampToEnvelope(inflate(rect, BUFFER_PX)));
  },

  expandRegionForBubble: (bubbleRect) => {
    const { phase } = get();
    if (phase !== "EXPANDED" && phase !== "GRACE_EXIT" && phase !== "PINNED") return;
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
    const { phase, queueIndex, edge } = get();
    if (phase !== "EXPANDED" && phase !== "PINNED") {
      debug(`[machine] next SKIP phase=${phase} qi=${queueIndex}`);
      return; // 手势/键切篇限展开/钉住态
    }
    const works = useLibrary.getState().works;
    if (queueIndex >= works.length) return; // 已在队尾结束语页
    debug(`[machine] next ${queueIndex}->${queueIndex + 1}`);
    const next = queueIndex + 1;
    set({ queueIndex: next });
    const rect =
      next >= works.length ? endCardRect(edge) : estimateCardRect(works[next], edge);
    lastCardRect = deflate(rect, BUFFER_PX);
    pushRegion("card", rect);
  },

  queuePrev: () => {
    const { phase, queueIndex, edge } = get();
    if (phase !== "EXPANDED" && phase !== "PINNED") {
      debug(`[machine] prev SKIP phase=${phase} qi=${queueIndex}`);
      return;
    }
    if (queueIndex === 0) return;
    const works = useLibrary.getState().works;
    const prev = Math.min(queueIndex - 1, works.length - 1);
    debug(`[machine] prev ${queueIndex}->${prev} works=${works.length}`);
    set({ queueIndex: prev });
    const rect = estimateCardRect(works[prev], edge);
    lastCardRect = deflate(rect, BUFFER_PX);
    pushRegion("card", rect);
  },

  togglePin: () => {
    const { phase } = get();
    if (phase === "EXPANDED") {
      debug("[machine] pin");
      set({ phase: "PINNED" });
    } else if (phase === "PINNED") {
      debug("[machine] unpin");
      set({ phase: "EXPANDED" });
      // 解钉后光标若不在卡片上，等待 Rust 下一次 evaluate 触发 GRACE_EXIT
    }
  },

  setEdge: (edge) => {
    if (get().edge === edge) return;
    debug(`[machine] edge=${edge}`);
    set({ edge });
    // IDLE 态热区随停靠边镜像（启动左缘校正 / 拖拽换边）
    if (get().phase === "IDLE_DOT") pushRegion("hotzone", hotzoneRect(edge));
  },

  setFocusActive: (on) => set({ focusActive: on }),

  setFocus: (on) => {
    set({ focusActive: on });
    invoke("set_focus", { on }).catch((e) => console.error(e));
  },

  toggleFocus: () => {
    get().setFocus(!get().focusActive);
  },

  setDragging: (on, onForceEnd) => {
    if (get().dragging === on) return;
    if (on) {
      forceDragEnd = onForceEnd ?? null;
      // 按住即进入拖拽模式：取消进行中的蓄力（微点/边距把手长按）；
      // 缓冲期内按下视为复活（同 enterRegion(card) 语义），防 250ms 定时器中途收起
      if (chargeTimer !== null) {
        clearTimeout(chargeTimer);
        chargeTimer = null;
        set({ phase: "IDLE_DOT" });
      }
      const { phase } = get();
      if (phase === "GRACE_EXIT" && graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
        set({ phase: "EXPANDED" });
      }
      set({ dragging: true });
      // 全包络：拖拽跟手中光标越出卡片+缓冲带也不丢事件、不触发收起
      pushRegion("card", { x: 0, y: 0, width: ENVELOPE.width, height: ENVELOPE.height });
      return;
    }
    set({ dragging: false });
    forceDragEnd = null;
    // 拖拽结束：按当前状态恢复常驻区域。实测优先：零位移点击把手结束时
    // 不再用估算覆盖已实测的矩形（点击后热区错位根因，2026-11-10）
    const { phase, edge, queueIndex } = get();
    if (phase === "IDLE_DOT") {
      pushRegion("hotzone", hotzoneRect(edge));
      return;
    }
    const works = useLibrary.getState().works;
    const rect =
      lastCardRect ??
      (queueIndex >= works.length ? endCardRect(edge) : estimateCardRect(works[queueIndex], edge));
    pushRegion("card", clampToEnvelope(inflate(rect, BUFFER_PX)));
  },
}));

function clampToEnvelope(rect: Rect): Rect {
  const x = Math.max(0, Math.min(rect.x, ENVELOPE.width - 1));
  const y = Math.max(0, rect.y);
  const width = Math.min(rect.width, ENVELOPE.width - x);
  const height = Math.min(rect.height, ENVELOPE.height - y);
  return { x, y, width, height };
}

function inflate(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + by * 2,
    height: rect.height + by * 2,
  };
}

/** estimateCardRect/endCardRect 返回值已含缓冲带；转原始矩形时收缩 */
function deflate(rect: Rect, by: number): Rect {
  return {
    x: rect.x + by,
    y: rect.y + by,
    width: rect.width - by * 2,
    height: rect.height - by * 2,
  };
}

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
    // 聚焦开关（FR-08）：F 键 / 菜单 / 点击外部 / 卡片收起均由 Rust 广播
    listen<{ active: boolean }>("focus:changed", (e) =>
      useReaderMachine.getState().setFocusActive(e.payload.active),
    ),
  ]);

  return () => {
    for (const un of unlisteners) un();
  };
}
