/*
 * useLibrary — 每日队列数据（Phase 2）：
 * 启动时 invoke get_today_queue 拉取 5 篇作品与主推荐未读状态；
 * 阅读主推荐（queue_index 0 展开）后 invoke mark_main_pick_viewed 清除朱砂提示。
 */
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { Work } from "../types/work";

interface TodayQueueDto {
  works: Work[];
  main_index: number;
  main_viewed: boolean;
  date_key: string;
}

interface Library {
  /** 今日队列（5 篇）；加载中/失败为空数组 */
  works: Work[];
  /** 主推荐（queue_order 0）是否已读：false 时微点显示朱砂细外圈 */
  mainViewed: boolean;
  /** 今日 date_key（mark_main_pick_viewed 需要） */
  dateKey: string | null;
  loadFailed: boolean;
  loadQueue: () => Promise<void>;
  markMainViewed: () => void;
}

export const useLibrary = create<Library>()((set, get) => ({
  works: [],
  mainViewed: true,
  dateKey: null,
  loadFailed: false,

  loadQueue: async () => {
    try {
      const q = await invoke<TodayQueueDto>("get_today_queue");
      set({
        works: q.works,
        mainViewed: q.main_viewed,
        dateKey: q.date_key,
        loadFailed: false,
      });
    } catch (e) {
      console.error("get_today_queue failed:", e);
      set({ loadFailed: true });
    }
  },

  markMainViewed: () => {
    if (get().mainViewed) return;
    set({ mainViewed: true });
    const { dateKey } = get();
    if (!dateKey) return;
    invoke("mark_main_pick_viewed", { dateKey }).catch((e) =>
      console.error("mark_main_pick_viewed failed:", e),
    );
  },
}));
