/*
 * useSettings — Phase 5：偏好状态（FR-07 get_settings/set_settings 的前端镜像）
 *
 * 单一事实来源在 Rust settings.json；本 store 为镜像缓存（settings:changed
 * 事件权威同步，乐观更新 + 回填）。停靠边不在本 store——settings:changed.edge
 * 转交 useReaderMachine.setEdge 镜像布局（与 P4 拖拽换边同一路径）。
 *
 * 字号 scale / Calm 模式的「生效」（重算三档布局 / 墨迹密度收敛）按 ROADMAP
 * 属 Phase 6 设置页，此处仅承载值；聚焦深度即时生效（Rust 遮罩强度）。
 *
 * FR-10 首次引导：手势提示条 showHint 首次展示时落库 gesture_hint_seen
 * （一次性）；菜单「手势说明」经 hint:show 重看，折叠态挂起 hintPending。
 */
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { debug } from "@tauri-apps/plugin-log";
import { useReaderMachine } from "./useReaderMachine";

export type FontScale = "compact" | "standard" | "relaxed";
export type FocusDepth = "light" | "deep";
export type InkMode = "sketch" | "calm";

/** settings.rs Settings DTO（snake_case 透传） */
export interface SettingsDto {
  font_scale: FontScale;
  edge: "left" | "right";
  focus_depth: FocusDepth;
  ink_mode: InkMode;
  gesture_hint_seen: boolean;
}

/** 手势提示条自动淡出时长（FR-10：自动淡出，不打断阅读） */
const HINT_AUTO_HIDE_MS = 6000;

interface AppSettings {
  fontScale: FontScale;
  /** 停靠边镜像（dot-anchor 为唯一事实来源，settings:changed 实时并入） */
  edge: "left" | "right";
  focusDepth: FocusDepth;
  inkMode: InkMode;
  gestureHintSeen: boolean;
  loaded: boolean;
  /** 提示条当前可见（卡片下方抽屉，GestureHint 渲染） */
  hintVisible: boolean;
  /** 折叠态收到重看请求 → 下次展开时兑现（抽屉依附卡片） */
  hintPending: boolean;
  init: () => Promise<void>;
  applyDto: (s: SettingsDto) => void;
  setFontScale: (v: FontScale) => void;
  /** 贴边切换（P6 设置页）：写路径与菜单/拖拽同源（dot-anchor 唯一事实来源） */
  setEdge: (v: "left" | "right") => void;
  setFocusDepth: (v: FocusDepth) => void;
  setInkMode: (v: InkMode) => void;
  /** 显示提示条；mark=true 时落库一次性标记（首次引导） */
  showHint: (mark: boolean) => void;
  hideHint: () => void;
}

let hintTimer: ReturnType<typeof setTimeout> | null = null;

export const useSettings = create<AppSettings>()((set, get) => ({
  fontScale: "standard",
  edge: "right",
  focusDepth: "light",
  inkMode: "sketch",
  gestureHintSeen: false,
  loaded: false,
  hintVisible: false,
  hintPending: false,

  init: async () => {
    try {
      const s = await invoke<SettingsDto>("get_settings");
      get().applyDto(s);
      set({ loaded: true });
    } catch (e) {
      console.error("get_settings failed:", e);
    }
    const { listen } = await import("@tauri-apps/api/event");
    await Promise.all([
      listen<SettingsDto>("settings:changed", (e) => get().applyDto(e.payload)),
      listen("hint:show", () => {
        // 菜单「手势说明」：展开态抽屉直接滑出；折叠态无卡片可依附 → 挂起
        const phase = useReaderMachine.getState().phase;
        debug(`[hint] event hint:show received phase=${phase}`);
        if (phase === "EXPANDED" || phase === "PINNED") get().showHint(false);
        else set({ hintPending: true });
      }),
    ]);
  },

  applyDto: (s) => {
    set({
      fontScale: s.font_scale,
      edge: s.edge,
      focusDepth: s.focus_depth,
      inkMode: s.ink_mode,
      gestureHintSeen: s.gesture_hint_seen,
    });
    useReaderMachine.getState().setEdge(s.edge);
  },

  setFontScale: (v) => {
    set({ fontScale: v }); // 乐观更新；settings:changed 回填
    invoke("set_settings", { fontScale: v }).catch((e) =>
      console.error("set_settings failed:", e),
    );
  },

  setEdge: (v) => {
    invoke("set_settings", { edge: v }).catch((e) =>
      console.error("set_settings(edge) failed:", e),
    );
  },

  setFocusDepth: (v) => {
    set({ focusDepth: v });
    invoke("set_settings", { focusDepth: v }).catch((e) =>
      console.error("set_settings failed:", e),
    );
  },

  setInkMode: (v) => {
    set({ inkMode: v });
    invoke("set_settings", { inkMode: v }).catch((e) =>
      console.error("set_settings failed:", e),
    );
  },

  showHint: (mark) => {
    debug(`[hint] showHint mark=${mark} seen=${get().gestureHintSeen}`);
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    set({ hintVisible: true, hintPending: false });
    hintTimer = setTimeout(() => {
      hintTimer = null;
      set({ hintVisible: false });
    }, HINT_AUTO_HIDE_MS);
    if (mark && !get().gestureHintSeen) {
      set({ gestureHintSeen: true });
      invoke("mark_gesture_hint_seen").catch((e) => console.error(e));
    }
  },

  hideHint: () => {
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    set({ hintVisible: false });
  },
}));
