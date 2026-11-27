/*
 * LibraryApp — Phase 6：藏书册二级窗口（FR-07，A8 决议 2026-11-11）
 *
 * 独立 WebView 窗口（普通可激活窗口，Rust 侧 library_window.rs 创建；2026-11-27 UI 统一：
 * macOS Overlay 融合标题栏 + 暖纸内容区直排，无 Dialog 遮罩/内嵌 ✕）。
 * 仅从 Dock 图标单击唤出（原生菜单已移除）；目标 Tab 经 URL query（?view=library&tab=…）首注入，
 * 再次唤出经 library:navigate 事件切换。四个 Tab：藏书册（收藏 + 检索）、
 * 历史、快捷键、设置。点击作品 → emit open_work_in_panel 到主窗展开并
 * 关闭本窗口。
 *
 * 偏好读写复用 useSettings（get_settings/set_settings + settings:changed
 * 全局广播，与主窗、常用 ▸ 菜单三方联动）。
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { debug } from "@tauri-apps/plugin-log";
import { InkProvider, useInk } from "@/lib/ink/react";
import { metaDividerRecipe } from "@/lib/ink/recipes/cundu-ink";
import { Icon } from "@/components/ui/icon";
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

/** DESIGN §5 排印 Token（与 ReadingCard 同源的内联写法） */
const FONT_READING = { fontFamily: "var(--cr-font-reading)" } as const;
const FONT_META = { fontFamily: "var(--cr-font-meta)" } as const;

/** 「已读完」朱砂印章徽标（DESIGN §3.2 印章语言；纯 CSS 确定性，无引擎开销） */
function ReadDoneStamp() {
  return (
    <span
      className="inline-block shrink-0 -rotate-2 rounded-[3px] border px-1 py-px text-[10px] leading-none text-red"
      style={{
        ...FONT_READING,
        fontWeight: 600,
        borderColor: "var(--cr-accent-cinnabar)",
        background: "var(--cr-accent-cinnabar-soft)",
      }}
    >
      已读完
    </span>
  );
}

/** 行间手绘分隔线（metaDividerRecipe alpha 0.5 轻档，疏朗呼吸感；仅渲染于列表项之间） */
function RowDivider({ seedKey }: { seedKey: string }) {
  const { hostRef, hostProps, node } = useInk({
    recipe: metaDividerRecipe,
    params: { alpha: 0.5 },
    kind: "meta-divider",
    seed: `row-divider|${seedKey}`,
    pad: 3,
  });
  return (
    <div
      ref={hostRef}
      {...hostProps}
      className="isolate"
      style={{ position: "relative", height: 3, marginInline: 12 }}
    >
      {node}
    </div>
  );
}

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
        <span className="font-semibold text-ink" style={FONT_READING}>
          【{item.title}】
          {item.subtitle && (
            <span className="text-ink-soft"> · {item.subtitle}</span>
          )}
        </span>
        <span className="shrink-0 text-xs text-ink-muted" style={FONT_META}>
          {note}
        </span>
      </div>
      <div className="flex items-center gap-2 text-sm text-ink-soft">
        <span>
          {item.era_or_period ? `〔${item.era_or_period}〕` : ""}
          {item.author}
        </span>
        <span className="text-xs text-ink-muted" style={FONT_META}>
          {CATEGORY_LABEL[item.category] ?? item.category} · {item.char_count} 字
        </span>
        {item.read_completed && <ReadDoneStamp />}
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
      {/* sheet={false}：不渲染 Paper 底块/投影/渐变，仅留 commandInputRecipe 手绘双轨底线 */}
      <Command sheet={false} className="h-auto shrink-0">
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
            {list.map((w, i) => (
              <Fragment key={w.id}>
                <WorkRow item={w} note={w.favorited_at?.slice(5, 10) ?? ""} />
                {i < list.length - 1 && <RowDivider seedKey={w.id} />}
              </Fragment>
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
        {items.map((w, i) => (
          <Fragment key={w.id}>
            <WorkRow item={w} note={w.last_opened_at?.slice(5, 16) ?? ""} />
            {i < items.length - 1 && <RowDivider seedKey={w.id} />}
          </Fragment>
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
            <dt className="text-sm text-red" style={FONT_META}>{key}</dt>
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
      <h3 className="mb-2 font-hand text-xs text-ink-soft">{label}</h3>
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
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="compact" />
            紧凑
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="standard" />
            标准
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="relaxed" />
            舒展
          </label>
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="聚焦深度">
        <RadioGroup value={focusDepth} onValueChange={(v) => setFocusDepth(v as FocusDepth)} className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="light" />
            轻（10%）
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="deep" />
            深（18%）
          </label>
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="贴边">
        {/* 写路径走 setEdge → set_settings(edge)；Rust 侧经 dot-anchor 单一事实来源落库 */}
        <RadioGroup value={edge} onValueChange={(v) => useSettings.getState().setEdge(v as "left" | "right")} className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="left" />
            贴左缘
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
            <RadioGroupItem value="right" />
            贴右缘
          </label>
        </RadioGroup>
      </SettingsRow>
      <SettingsRow label="手绘模式">
        <label className="flex cursor-pointer items-center gap-2 font-hand text-sm text-ink">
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
      {/* 独立原生窗口（2026-11-27 UI 统一）：Overlay 融合标题栏 + 暖纸内容区直排。
          红绿灯由 header 的 pt-9 避让；header 全宽拖拽区（h1/p pointer-events-none
          使点击落到 header）；标题区与 Tab 栏吸顶，仅内容区滚动。 */}
      <div className="fixed inset-0 flex flex-col bg-background">
        <header data-tauri-drag-region className="shrink-0 px-6 pt-9 pb-4">
          {/* 应用字标（logo lockup）：宋体宽字距 + 朱砂点睛，呼应 App 图标（暖纸底 + 墨线框 + 朱砂点） */}
          <h1 className="pointer-events-none flex items-baseline gap-1.5 text-xl text-ink">
            <span
              className="tracking-[0.18em]"
              style={{ ...FONT_READING, fontWeight: 600, lineHeight: 1.2 }}
            >
              寸读
            </span>
            <span
              aria-hidden="true"
              className="inline-block size-[5px] shrink-0 translate-y-[-2px] rounded-full"
              style={{ background: "var(--cr-accent-cinnabar)" }}
            />
          </h1>
        </header>
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as TabKey)}
          className="flex min-h-0 flex-1 flex-col px-6 pb-6"
        >
          {/* line 变体：激活项朱砂手绘运笔下划线（default 变体明黄填充弃用）。
              激活态仅保留下划线：Radix 鼠标点击会程序化 focus（roving focus），WKWebView 判为
              `:focus-visible` 从而浮出 tabs-ink 的手绘 focus 环（圆角框）——此处隐藏 focus 层
              并去掉 CSS 兜底 outline；焦点即激活项，下划线本身承担状态/焦点指示。 */}
          <TabsList variant="line" className="shrink-0 [&_[data-layer=focus]]:hidden [&_[data-slot=tabs-trigger]]:focus-visible:outline-none">
            <TabsTrigger value="favorites"><Icon name="heart" />藏书册</TabsTrigger>
            <TabsTrigger value="history"><Icon name="clock" />历史</TabsTrigger>
            <TabsTrigger value="shortcuts"><Icon name="command" />快捷键</TabsTrigger>
            <TabsTrigger value="settings"><Icon name="settings" />设置</TabsTrigger>
          </TabsList>
          <TabsContent value="favorites" className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
            <FavoritesTab />
          </TabsContent>
          <TabsContent value="history" className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
            <HistoryTab />
          </TabsContent>
          <TabsContent value="shortcuts" className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
            <ShortcutsTab />
          </TabsContent>
          <TabsContent value="settings" className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
            <SettingsTab />
          </TabsContent>
        </Tabs>
      </div>
    </InkProvider>
  );
}
