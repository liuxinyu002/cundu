/*
 * useLibrary — 每日队列数据（Phase 2）：
 * 启动时 invoke get_today_queue 拉取 5 篇作品与主推荐未读状态；
 * 阅读主推荐（queue_index 0 展开）后 invoke mark_main_pick_viewed 清除朱砂提示。
 *
 * Phase 4 增量：user_work_state 前端缓存（收藏切换 + 滚动进度恢复）。
 * fetchState 于作品展开时拉取一次；toggleFavorite 乐观翻转后落库（失败回滚）。
 */
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { isUserDocId, type Work } from "../types/work";

interface TodayQueueDto {
  works: Work[];
  main_index: number;
  main_viewed: boolean;
  date_key: string;
}

/** get_work_state DTO（db.rs WorkStateDto，snake_case 透传） */
interface WorkStateDto {
  work_id: string;
  is_favorite: boolean;
  scroll_top_px: number;
  read_completed: boolean;
  last_opened_at: string | null;
  saved_content_hash: string | null;
}

/** 前端侧作品状态缓存（按 work_id） */
export interface WorkStateLite {
  isFavorite: boolean;
  /** 持久化的滚动位置（恢复时 scrollMemory 内存值优先于此） */
  scrollTop: number;
  savedHash: string | null;
  fetched: boolean;
}

interface Library {
  /** 今日队列（5 篇）；加载中/失败为空数组 */
  works: Work[];
  /** 主推荐（queue_order 0）是否已读：false 时微点显示朱砂细外圈 */
  mainViewed: boolean;
  /** 今日 date_key（mark_main_pick_viewed 需要） */
  dateKey: string | null;
  loadFailed: boolean;
  /** user_work_state 缓存（Phase 4） */
  states: Record<string, WorkStateLite>;
  loadQueue: () => Promise<void>;
  markMainViewed: () => void;
  fetchState: (workId: string) => Promise<void>;
  /** 收藏切换：乐观更新 + set_favorite 落库，返回新值 */
  toggleFavorite: (workId: string) => boolean;
}

export const useLibrary = create<Library>()((set, get) => ({
  works: [],
  mainViewed: true,
  dateKey: null,
  loadFailed: false,
  states: {},

  loadQueue: async () => {
    try {
      const q = await invoke<TodayQueueDto>("get_today_queue");
      set({
        works: q.works,
        mainViewed: q.main_viewed,
        dateKey: q.date_key,
        loadFailed: false,
      });
      // 状态预取（收藏/持久化滚动进度）：展开前就绪，避免首次展开恢复竞态
      for (const w of q.works) void get().fetchState(w.id);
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

  fetchState: async (workId) => {
    if (get().states[workId]?.fetched) return;
    // 自存文字无 user_work_state：滚动位置回读走 get_user_doc_state（change add-user-doc-read）
    if (isUserDocId(workId)) {
      try {
        const s = await invoke<{ id: string; scroll_top_px: number; read_completed: boolean }>(
          "get_user_doc_state",
          { id: workId },
        );
        set({
          states: {
            ...get().states,
            [workId]: { isFavorite: false, scrollTop: s.scroll_top_px, savedHash: null, fetched: true },
          },
        });
      } catch (e) {
        console.error("get_user_doc_state failed:", e);
      }
      return;
    }
    try {
      const s = await invoke<WorkStateDto>("get_work_state", { id: workId });
      const existing = get().states[workId];
      set({
        states: {
          ...get().states,
          [workId]: {
            // 乐观翻转过则保留本地值（fetch 与 set_favorite 并发时以本地为准）
            isFavorite: existing?.isFavorite ?? s.is_favorite,
            scrollTop: s.scroll_top_px,
            savedHash: s.saved_content_hash,
            fetched: true,
          },
        },
      });
    } catch (e) {
      console.error("get_work_state failed:", e);
    }
  },

  toggleFavorite: (workId) => {
    const cur = get().states[workId]?.isFavorite ?? false;
    const next = !cur;
    const prevEntry = get().states[workId];
    set({
      states: {
        ...get().states,
        [workId]: {
          isFavorite: next,
          scrollTop: prevEntry?.scrollTop ?? 0,
          savedHash: prevEntry?.savedHash ?? null,
          fetched: true,
        },
      },
    });
    invoke("set_favorite", { workId, favorite: next }).catch((e) => {
      console.error("set_favorite failed:", e);
      // 失败回滚乐观更新
      set({
        states: { ...get().states, [workId]: { ...get().states[workId], isFavorite: cur } },
      });
    });
    return next;
  },
}));
