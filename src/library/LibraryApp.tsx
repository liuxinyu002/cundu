/*
 * LibraryApp — Phase 6：藏书册二级窗口（FR-07，A8 决议 2026-11-11）
 *
 * 独立 WebView 窗口（普通可激活窗口，Rust 侧 library_window.rs 创建），
 * 仅从菜单栏菜单唤出；目标 Tab 经 URL query（?view=library&tab=…）首注入，
 * 再次唤出经 library:navigate 事件切换。四个 Tab：藏书册（收藏 + 检索）、
 * 历史、快捷键、设置。点击作品 → emit open_work_in_panel 到主窗展开并
 * 关闭本窗口。
 *
 * 偏好读写复用 useSettings（get_settings/set_settings + settings:changed
 * 全局广播，与主窗、常用 ▸ 菜单三方联动）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { debug } from "@tauri-apps/plugin-log";
import { InkProvider } from "@/lib/ink/react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Command, CommandInput } from "@/components/ui/command";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { useSettings, type FocusDepth, type FontScale } from "@/stores/useSettings";

type TabKey = "favorites" | "history" | "shortcuts" | "settings";

/** db.rs LibraryItemDto（snake_case 透传） */
interface LibraryItemDto {
  id: string;
  title: string;
  subtitle: string | null;
  author: string;
  era_or_period: string | null;
  category: string;
  layout_tier: string;
  char_count: number;
  is_favorite: boolean;
  favorited_at: string | null;
  scroll_top_px: number;
  read_completed: boolean;
  last_opened_at: string | null;
}

const CATEGORY_LABEL: Record<string, string> = {
  poem: "诗",
  prose: "文",
  story: "故事",
};

/** 收藏/历史条目：点击 → 主窗展开该作品并关闭本窗口 */
function WorkRow({ item, note }: { item: LibraryItemDto; note: string }) {
  const openInMain = () => {
    emit("open_work_in_panel", item.id)
      .then(() => getCurrentWindow().close())
      .catch((e) => console.error("open_work_in_panel emit failed:", e));
  };
  return (
    <button
      type="button"
      onClick={openInMain}
      className="w-full rounded-md px-3 py-2 text-left transition-colors hover:bg-paper-shade"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium text-ink">
          【{item.title}】
          {item.subtitle && (
            <span className="text-ink-soft"> · {item.subtitle}</span>
          )}
        </span>
        <span className="shrink-0 font-mono text-xs text-ink-muted">{note}</span>
      </div>
      <div className="flex items-center gap-2 text-sm text-ink-soft">
        <span>
          {item.era_or_period ? `〔${item.era_or_period}〕` : ""}
          {item.author}
        </span>
        <span className="font-mono text-xs text-ink-muted">
          {CATEGORY_LABEL[item.category] ?? item.category} · {item.char_count} 字
        </span>
        {item.read_completed && (
          <span className="font-mono text-xs text-red">已读完</span>
        )}
      </div>
    </button>
  );
}

function EmptyHint({ text }: { text: string }) {
  return <p className="py-10 text-center text-sm text-ink-muted">{text}</p>;
}

/* ---------------- 藏书册 Tab：手绘框检索 + 收藏列表 ---------------- */

function FavoritesTab() {
  const [favorites, setFavorites] = useState<LibraryItemDto[]>([]);
  const [results, setResults] = useState<LibraryItemDto[] | null>(null); // null = 未在检索态
  const [query, setQuery] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadFavorites = useCallback(() => {
    invoke<LibraryItemDto[]>("list_favorites")
      .then((rows) => {
        debug(`[library] list_favorites rows=${rows.length}`);
        setFavorites(rows);
      })
      .catch((e) => {
        debug(`[library] list_favorites FAILED: ${String(e)}`);
        console.error("list_favorites failed:", e);
      });
  }, []);

  useEffect(loadFavorites, [loadFavorites]);

  const onQueryChange = (q: string) => {
    setQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!q.trim()) {
      setResults(null); // 空查询回退收藏列表
      return;
    }
    debounceRef.current = setTimeout(() => {
      invoke<LibraryItemDto[]>("search_works", { query: q })
        .then(setResults)
        .catch((e) => console.error("search_works failed:", e));
    }, 150);
  };

  const list = results ?? favorites;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <Command className="h-auto shrink-0 rounded-lg border border-ink/20">
        <CommandInput
          placeholder="检索标题、词题、作者或朝代…"
          value={query}
          onValueChange={onQueryChange}
        />
      </Command>
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {list.length === 0 ? (
          results !== null ? (
            <EmptyHint text="无匹配作品" />
          ) : (
            <EmptyHint text="还没有收藏。展开作品后按 S 键收藏。" />
          )
        ) : (
          <div className="flex flex-col gap-1">
            {list.map((w) => (
              <WorkRow key={w.id} item={w} note={w.favorited_at?.slice(5, 10) ?? ""} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- 历史 Tab：按 last_opened_at 倒序 ---------------- */

function HistoryTab() {
  const [items, setItems] = useState<LibraryItemDto[] | null>(null);
  useEffect(() => {
    invoke<LibraryItemDto[]>("list_history")
      .then((rows) => {
        debug(`[library] list_history rows=${rows.length}`);
        setItems(rows);
      })
      .catch((e) => {
        debug(`[library] list_history FAILED: ${String(e)}`);
        console.error("list_history failed:", e);
        setItems([]);
      });
  }, []);
  if (items === null) return <EmptyHint text="载入中…" />;
  if (items.length === 0) return <EmptyHint text="暂无阅读记录。" />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-1">
      <div className="flex flex-col gap-1">
        {items.map((w) => (
          <WorkRow key={w.id} item={w} note={w.last_opened_at?.slice(5, 16) ?? ""} />
        ))}
      </div>
    </div>
  );
}

/* ---------------- 快捷键 Tab：DESIGN §4.2 速查表 ---------------- */

const SHORTCUTS: [string, string][] = [
  ["Esc", "退出聚焦、取消钉住并立即折叠"],
  ["P", "切换手绘折角钉住态"],
  ["S", "收藏 / 取消收藏并盖朱砂藏书章"],
  ["F", "开启 / 关闭视觉聚焦模式"],
  ["→ / J", "下一篇作品"],
  ["← / K", "上一篇作品"],
  ["Space / ↓", "正文向下自然滚动"],
  ["Cmd/Ctrl + C", "复制已选中的正文文本"],
];

function ShortcutsTab() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-1">
      <p className="mb-3 text-xs text-ink-muted">
        仅展开/钉住态生效；修饰键组合与输入框内输入不受影响。
      </p>
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2.5">
        {SHORTCUTS.map(([key, desc]) => (
          <div key={key} className="col-span-2 grid grid-cols-subgrid">
            <dt className="font-mono text-sm text-red">{key}</dt>
            <dd className="text-sm text-ink">{desc}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ---------------- 设置 Tab：radio-group + switch（DESIGN §6.2 白名单） ---------------- */

function SettingsRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-mono text-xs text-ink-soft">{label}</h3>
      {children}
    </section>
  );
}

function SettingsTab() {
  const { fontScale, edge, focusDepth, inkMode, loaded, setFontScale, setFocusDepth, setInkMode } =
    useSettings();
  if (!loaded) return <EmptyHint text="载入中…" />;
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
      <SettingsRow label="字号">
        <RadioGroup value={fontScale} onValueChange={(v) => setFontScale(v as FontScale)} className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="compact" />
            紧凑
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="standard" />
            标准
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="relaxed" />
            舒展
          </label>
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="聚焦深度">
        <RadioGroup value={focusDepth} onValueChange={(v) => setFocusDepth(v as FocusDepth)} className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="light" />
            轻（10%）
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="deep" />
            深（18%）
          </label>
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="贴边">
        {/* 写路径走 setEdge → set_settings(edge)；Rust 侧经 dot-anchor 单一事实来源落库 */}
        <RadioGroup value={edge} onValueChange={(v) => useSettings.getState().setEdge(v as "left" | "right")} className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="left" />
            贴左缘
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <RadioGroupItem value="right" />
            贴右缘
          </label>
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="手绘模式">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
          <Switch checked={inkMode === "calm"} onCheckedChange={(c) => setInkMode(c ? "calm" : "sketch")} />
          Calm 静谧（收敛墨迹抖动，隐藏副笔触）
        </label>
      </SettingsRow>
    </div>
  );
}

/* ---------------- 根组件 ---------------- */

export default function LibraryApp() {
  const initialTab = (): TabKey => {
    const t = new URLSearchParams(window.location.search).get("tab");
    return (["favorites", "history", "shortcuts", "settings"] as const).includes(t as TabKey)
      ? (t as TabKey)
      : "favorites";
  };
  const [tab, setTab] = useState<TabKey>(initialTab);
  const inkMode = useSettings((s) => s.inkMode);

  // 偏好镜像（get_settings + settings:changed 订阅，与主窗共用 store 逻辑）
  useEffect(() => {
    void useSettings.getState().init();
  }, []);

  // 再次从菜单唤出 → 切换到目标 Tab
  useEffect(() => {
    let un: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<TabKey>("library:navigate", (e) => setTab(e.payload)),
    ).then((unFn) => {
      if (disposed) unFn();
      else un = unFn;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);

  // Esc 关闭二级窗口（对话框惯例；主窗 Esc 链不适用本窗口）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        getCurrentWindow().close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <InkProvider tier="lo" density={inkMode === "calm" ? "calm" : undefined}>
      {/* 普通窗口需不透明底（透明 body 规则为 NSPanel 而设） */}
      <div className="fixed inset-0 bg-desk">
        <Dialog open modal={false} onOpenChange={(o) => !o && getCurrentWindow().close()}>
          <DialogContent
            showCloseButton
            className="grid h-[calc(100vh-2rem)] max-w-none grid-rows-[auto_1fr] overflow-hidden"
          >
            <header>
              <h1 className="font-hand text-lg text-ink">藏书册与阅读足迹</h1>
              <p className="text-xs text-ink-muted">寸读 · 本地 SQLite，数据不出设备</p>
            </header>
            <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)} className="flex min-h-0 flex-col">
              <TabsList>
                <TabsTrigger value="favorites">♥ 藏书册</TabsTrigger>
                <TabsTrigger value="history">🕒 历史</TabsTrigger>
                <TabsTrigger value="shortcuts">⌨️ 快捷键</TabsTrigger>
                <TabsTrigger value="settings">⚙️ 设置</TabsTrigger>
              </TabsList>
              <TabsContent value="favorites" className="flex min-h-0 flex-1 flex-col mt-3">
                <FavoritesTab />
              </TabsContent>
              <TabsContent value="history" className="flex min-h-0 flex-1 flex-col mt-3">
                <HistoryTab />
              </TabsContent>
              <TabsContent value="shortcuts" className="flex min-h-0 flex-1 flex-col mt-3">
                <ShortcutsTab />
              </TabsContent>
              <TabsContent value="settings" className="flex min-h-0 flex-1 flex-col mt-3">
                <SettingsTab />
              </TabsContent>
            </Tabs>
          </DialogContent>
        </Dialog>
      </div>
    </InkProvider>
  );
}
