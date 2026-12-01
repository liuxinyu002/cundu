/*
 * LibraryApp — Phase 6：藏书册二级窗口（FR-07，A8 决议 2026-11-11）
 *
 * 独立 WebView 窗口（普通可激活窗口，Rust 侧 library_window.rs 创建；2026-11-27 UI 统一：
 * macOS Overlay 融合标题栏 + 暖纸内容区直排，无 Dialog 遮罩/内嵌 ✕）。
 * 仅从 Dock 图标单击唤出（原生菜单已移除）；目标 Tab 经 URL query（?view=library&tab=…）首注入，
 * 再次唤出经 library:navigate 事件切换。四个 Tab：合集（change add-collections 取代原收藏 Tab）、
 * 历史、快捷键、设置。点击条目 → emit open_work_in_panel / open_user_doc_in_panel
 * 到主窗展开并关闭本窗口。
 *
 * 偏好读写复用 useSettings（get_settings/set_settings + settings:changed
 * 全局广播，与主窗、常用 ▸ 菜单三方联动）。
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { homeDir, join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { debug } from "@tauri-apps/plugin-log";
import { InkProvider, useInk } from "@/lib/ink/react";
import { metaDividerRecipe } from "@/lib/ink/recipes/cundu-ink";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Command, CommandInput } from "@/components/ui/command";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { useSettings, type FocusDepth, type FontScale } from "@/stores/useSettings";
import type {
  CollectionDto,
  CollectionItemDto,
  HistoryItemDto,
  UserDocDto,
  UserDocSummaryDto,
} from "@/types/work";

type TabKey = "collections" | "history" | "shortcuts" | "settings";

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

/** 系统合集 id（与 collections.rs 常量一一对应） */
const SYS_FAVORITES = "sys_favorites";
const SYS_MINE = "sys_mine";

/** 归属记忆（change add-user-doc-shelf）：「默认沿用上次归入的合集」，用户每次仍可改 */
const LAST_SHELF_KEY = "cundu:shelf:last";

function readLastShelf(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(LAST_SHELF_KEY) ?? "[]");
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeLastShelf(ids: string[]) {
  try {
    localStorage.setItem(LAST_SHELF_KEY, JSON.stringify(ids));
  } catch {
    /* 隐私模式等写入失败不应影响归入结果 */
  }
}

/** 防御性硬上限（D13）：与 collections.rs MAX_DOC_CHARS 同值 */
const MAX_DOC_CHARS = 200_000;

/** DESIGN §5 排印 Token（与 ReadingCard 同源的内联写法） */
const FONT_READING = { fontFamily: "var(--cr-font-reading)" } as const;
const FONT_META = { fontFamily: "var(--cr-font-meta)" } as const;

/** 表单与操作控件（DESIGN §5 Token：次级墨描边 + 暖纸 hover，聚焦/危险态朱砂） */
const INPUT_CLASS =
  "w-full rounded-md border border-ink-muted/45 bg-transparent px-2.5 py-1.5 text-sm text-ink outline-none transition-colors placeholder:text-ink-muted focus:border-red disabled:pointer-events-none disabled:text-ink-muted";
const BTN_CLASS =
  "rounded-md border border-ink-muted/45 px-2.5 py-1 font-hand text-xs text-ink transition-colors hover:bg-paper-shade disabled:pointer-events-none disabled:text-ink-muted";
const BTN_RED_CLASS =
  "rounded-md border border-red/50 px-2.5 py-1 font-hand text-xs text-red transition-colors hover:bg-paper-shade disabled:pointer-events-none disabled:opacity-60";
const ROW_ACTION_CLASS =
  "shrink-0 rounded-md px-2 py-1 font-hand text-xs text-ink-muted transition-colors hover:bg-paper-shade hover:text-red";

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

/** 列表行归一形状：策展作品与自存文字共用同一行渲染 */
interface RowItem {
  /** React key（collection_items 混排时用 kind+id 消歧） */
  key: string;
  id: string;
  kind: "work" | "user_doc";
  title: string;
  subtitle: string | null;
  author: string;
  era_or_period: string | null;
  category: string;
  char_count: number;
  read_completed?: boolean;
}

const workRowItem = (w: LibraryItemDto): RowItem => ({
  key: w.id,
  id: w.id,
  kind: "work",
  title: w.title,
  subtitle: w.subtitle,
  author: w.author,
  era_or_period: w.era_or_period,
  category: w.category,
  char_count: w.char_count,
  read_completed: w.read_completed,
});

const collectionRowItem = (i: CollectionItemDto): RowItem => ({
  key: `${i.item_kind}|${i.item_id}`,
  id: i.item_id,
  kind: i.item_kind,
  title: i.title,
  subtitle: i.subtitle,
  author: i.author,
  era_or_period: null,
  category: i.category,
  char_count: i.char_count,
});

/** 条目行：点击 → 主窗展开并关闭本窗口；action 为行尾操作（移除/删除） */
function ItemRow({
  item,
  note,
  action,
  selectable,
}: {
  item: RowItem;
  note?: string;
  action?: React.ReactNode;
  selectable?: { checked: boolean; onToggle: () => void };
}) {
  const openInMain = () => {
    const event = item.kind === "user_doc" ? "open_user_doc_in_panel" : "open_work_in_panel";
    emit(event, item.id)
      .then(() => getCurrentWindow().close())
      .catch((e) => console.error(`${event} emit failed:`, e));
  };
  return (
    <div className="flex items-start gap-1">
      <button
        type="button"
        onClick={selectable ? selectable.onToggle : openInMain}
        className="min-w-0 flex-1 rounded-md px-3 py-2 text-left transition-colors hover:bg-paper-shade"
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-semibold text-ink" style={FONT_READING}>
            {selectable && (
              <span className="mr-1 text-red" style={FONT_META}>
                {selectable.checked ? "✓" : "○"}
              </span>
            )}
            【{item.title}】
            {item.subtitle && <span className="text-ink-soft"> · {item.subtitle}</span>}
          </span>
          {note && (
            <span className="shrink-0 text-xs text-ink-muted" style={FONT_META}>
              {note}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-sm text-ink-soft">
          <span>
            {item.era_or_period ? `〔${item.era_or_period}〕` : ""}
            {item.author}
          </span>
          <span className="text-xs text-ink-muted" style={FONT_META}>
            {item.kind === "user_doc"
              ? `自存 · ${item.char_count} 字`
              : `${CATEGORY_LABEL[item.category] ?? item.category} · ${item.char_count} 字`}
          </span>
          {item.read_completed && <ReadDoneStamp />}
        </div>
      </button>
      {action}
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return <p className="py-10 text-center text-sm text-ink-muted">{text}</p>;
}

function ErrorHint({ text }: { text: string }) {
  return (
    <p className="text-xs text-red" style={FONT_META}>
      {text}
    </p>
  );
}

/** 检索条（原收藏 Tab 的本地检索，随 Tab 合并移入合集页顶层） */
function useWorkSearch() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LibraryItemDto[] | null>(null); // null = 未在检索态
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onQueryChange = (q: string) => {
    setQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!q.trim()) {
      setResults(null); // 空查询回退合集列表
      return;
    }
    debounceRef.current = setTimeout(() => {
      invoke<LibraryItemDto[]>("search_works", { query: q })
        .then(setResults)
        .catch((e) => console.error("search_works failed:", e));
    }, 150);
  };

  return { query, results, onQueryChange };
}

/* ---------------- 合集 Tab：系统合集 + 我的合集 + 新建 ---------------- */

function CollectionsTab() {
  const [collections, setCollections] = useState<CollectionDto[] | null>(null);
  const [current, setCurrent] = useState<CollectionDto | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { query, results, onQueryChange } = useWorkSearch();

  const reload = useCallback(() => {
    invoke<CollectionDto[]>("list_collections")
      .then((rows) => {
        debug(`[library] list_collections rows=${rows.length}`);
        setCollections(rows);
      })
      .catch((e) => {
        debug(`[library] list_collections FAILED: ${String(e)}`);
        console.error("list_collections failed:", e);
        setCollections([]);
      });
  }, []);

  useEffect(reload, [reload]);

  const createCollection = () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    invoke<CollectionDto>("create_collection", { name })
      .then(() => {
        setName("");
        setCreating(false);
        reload();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  if (current) {
    return (
      <CollectionDetail
        collection={current}
        onBack={() => {
          setCurrent(null);
          reload();
        }}
        onRenamed={(next) => setCurrent(next)}
      />
    );
  }

  const system = collections?.filter((c) => c.kind === "system") ?? [];
  const mine = collections?.filter((c) => c.kind === "user") ?? [];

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

      {results !== null ? (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {results.length === 0 ? (
            <EmptyHint text="无匹配作品" />
          ) : (
            <div className="flex flex-col gap-1">
              {results.map((w, i) => (
                <Fragment key={w.id}>
                  <ItemRow item={workRowItem(w)} note={w.favorited_at?.slice(5, 10) ?? ""} />
                  {i < results.length - 1 && <RowDivider seedKey={w.id} />}
                </Fragment>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {collections === null ? (
            <EmptyHint text="载入中…" />
          ) : (
            <div className="flex flex-col gap-1">
              {system.map((c, i) => (
                <Fragment key={c.id}>
                  <CollectionRow collection={c} onOpen={() => setCurrent(c)} />
                  {i < system.length - 1 && <RowDivider seedKey={c.id} />}
                </Fragment>
              ))}

              <div className="mt-4 flex items-center justify-between">
                <h3 className="font-hand text-xs text-ink-soft">我的合集</h3>
                {!creating && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreating(true);
                      setError(null);
                    }}
                    className="flex items-center gap-1 font-hand text-xs text-ink-muted transition-colors hover:text-red"
                  >
                    <Icon name="plus" className="size-3.5" />
                    新建合集
                  </button>
                )}
              </div>

              {creating && (
                <form
                  className="flex flex-col gap-1.5 py-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    createCollection();
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="合集名称"
                      maxLength={100}
                      className={INPUT_CLASS}
                    />
                    <button type="submit" disabled={!name.trim() || busy} className={BTN_CLASS}>
                      {busy ? "创建中…" : "创建"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setCreating(false);
                        setName("");
                        setError(null);
                      }}
                      className={BTN_CLASS}
                    >
                      取消
                    </button>
                  </div>
                  {error && <ErrorHint text={error} />}
                </form>
              )}

              {mine.length === 0 ? (
                <p className="py-6 text-center text-sm text-ink-muted">
                  还没有自建合集。
                </p>
              ) : (
                mine.map((c, i) => (
                  <Fragment key={c.id}>
                    <CollectionRow collection={c} onOpen={() => setCurrent(c)} />
                    {i < mine.length - 1 && <RowDivider seedKey={c.id} />}
                  </Fragment>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CollectionRow({
  collection,
  onOpen,
}: {
  collection: CollectionDto;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-baseline justify-between gap-2 rounded-md px-3 py-2 text-left transition-colors hover:bg-paper-shade"
    >
      <span className="min-w-0 truncate font-semibold text-ink" style={FONT_READING}>
        {collection.name}
      </span>
      <span className="shrink-0 text-xs text-ink-muted" style={FONT_META}>
        {collection.item_count} 篇
      </span>
    </button>
  );
}

/* ---------------- 合集详情：条目列表 + 添加选择器 + 删除确认 ---------------- */

function CollectionDetail({
  collection,
  onBack,
  onRenamed,
}: {
  collection: CollectionDto;
  onBack: () => void;
  onRenamed: (next: CollectionDto) => void;
}) {
  const [items, setItems] = useState<CollectionItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pasting, setPasting] = useState(false);
  /** 导入 JSON（change add-user-doc-import）：读取解析中禁点，文案「导入中…」 */
  const [importing, setImporting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(collection.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 待确认删除的自存文字 id（二次确认） */
  const [confirmDoc, setConfirmDoc] = useState<string | null>(null);
  /** 待归入合集的文字 id（导入完成 / 行内「加入合集」触发，change add-user-doc-shelf） */
  const [shelfIds, setShelfIds] = useState<string[] | null>(null);
  /** 我的 Tab：文字搜索（标题/作者）与批量多选 */
  const [docFilter, setDocFilter] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const editable = collection.kind === "user";
  const isFavorites = collection.id === SYS_FAVORITES;
  const isMine = collection.id === SYS_MINE;

  /** 我的 Tab：搜索过滤后的可见条目（全选与列表渲染共用） */
  const keyword = docFilter.trim();
  const visibleItems =
    keyword && isMine
      ? (items ?? []).filter((i) => i.title.includes(keyword) || i.author.includes(keyword))
      : (items ?? []);
  const allVisibleSelected =
    visibleItems.length > 0 && visibleItems.every((i) => selected.has(i.item_id));

  const loadItems = useCallback(() => {
    invoke<CollectionItemDto[]>("list_collection_items", { id: collection.id })
      .then((rows) => {
        debug(`[library] list_collection_items(${collection.id}) rows=${rows.length}`);
        setItems(rows);
      })
      .catch((e) => {
        debug(`[library] list_collection_items FAILED: ${String(e)}`);
        console.error("list_collection_items failed:", e);
        setItems([]);
      });
  }, [collection.id]);

  useEffect(loadItems, [loadItems]);

  const addItem = (item_kind: "work" | "user_doc", item_id: string) => {
    setBusy(true);
    setError(null);
    invoke("add_to_collection", { id: collection.id, itemKind: item_kind, itemId: item_id })
      .then(() => {
        setPickerOpen(false);
        loadItems();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  const removeItem = (item_kind: "work" | "user_doc", item_id: string) => {
    setError(null);
    invoke("remove_from_collection", { id: collection.id, itemKind: item_kind, itemId: item_id })
      .then(loadItems)
      .catch((e) => setError(String(e)));
  };

  const deleteDoc = (id: string) => {
    setBusy(true);
    setError(null);
    invoke("delete_user_doc", { id })
      .then(() => {
        setConfirmDoc(null);
        loadItems();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  /** 导入 JSON 文件：文件选择器多选 → 逐篇 invoke（一篇一个 user_doc）。
   *  用户取消时静默 no-op；某篇失败不影响其余篇目，事后汇总报错。 */
  const importDoc = async () => {
    if (importing) return;
    setImporting(true);
    setError(null);
    try {
      // skill 默认产出目录（design D8）
      const defaultPath = await join(await homeDir(), "Documents", "藏书册导入");
      const paths = await open({
        multiple: true,
        directory: false,
        defaultPath,
        filters: [{ name: "导入 JSON", extensions: ["json"] }],
      });
      if (!paths || paths.length === 0) return;
      const failed: string[] = [];
      const created: string[] = [];
      for (const path of paths) {
        try {
          const doc = await invoke<UserDocDto>("import_user_doc", { path });
          created.push(doc.id);
        } catch (e) {
          failed.push(`${path.split("/").pop() || path}：${String(e)}`);
        }
      }
      loadItems();
      // 导入后顺手问归属：多篇一次落定，省去逐篇「加入合集」
      if (created.length > 0) setShelfIds(created);
      if (failed.length > 0) {
        setError(`导入 ${paths.length - failed.length} 篇，${failed.length} 篇失败：${failed.join("；")}`);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setImporting(false);
    }
  };

  /** 归入合集：docIds × collectionIds 逐对 add_to_collection（已属即 no-op），
   *  失败汇总不中断，成功后记住本批合集供下次默认勾选。 */
  const shelve = async (docIds: string[], collectionIds: string[]) => {
    setShelfIds(null);
    setBusy(true);
    setError(null);
    const failed: string[] = [];
    for (const collectionId of collectionIds) {
      for (const docId of docIds) {
        try {
          await invoke("add_to_collection", { id: collectionId, itemKind: "user_doc", itemId: docId });
        } catch (e) {
          failed.push(String(e));
        }
      }
    }
    writeLastShelf(collectionIds);
    setBusy(false);
    setSelectMode(false);
    setSelected(new Set());
    loadItems();
    if (failed.length > 0) setError(`归入失败 ${failed.length} 处：${failed[0]}`);
  };

  const rename = () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    invoke("rename_collection", { id: collection.id, name })
      .then(() => {
        onRenamed({ ...collection, name: name.trim() });
        setRenaming(false);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  const removeCollection = () => {
    setBusy(true);
    setError(null);
    invoke("delete_collection", { id: collection.id })
      .then(() => onBack())
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="返回合集列表"
          className="flex items-center gap-1 font-hand text-xs text-ink-muted transition-colors hover:text-red"
        >
          <Icon name="chevron-left" className="size-3.5" />
          合集
        </button>
        {renaming ? (
          <form
            className="flex min-w-0 flex-1 items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              rename();
            }}
          >
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              className={INPUT_CLASS}
            />
            <button type="submit" disabled={!name.trim() || busy} className={BTN_CLASS}>
              {busy ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRenaming(false);
                setName(collection.name);
                setError(null);
              }}
              className={BTN_CLASS}
            >
              取消
            </button>
          </form>
        ) : (
          <>
            <h2 className="min-w-0 flex-1 truncate font-semibold text-ink" style={FONT_READING}>
              {collection.name}
            </h2>
            <span className="shrink-0 text-xs text-ink-muted" style={FONT_META}>
              {items?.length ?? collection.item_count} 篇
            </span>
            {editable && (
              <>
                <button
                  type="button"
                  aria-label="重命名合集"
                  onClick={() => {
                    setRenaming(true);
                    setError(null);
                  }}
                  className={ROW_ACTION_CLASS}
                >
                  <Icon name="pencil" className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="删除合集"
                  onClick={() => {
                    setConfirmDelete(true);
                    setError(null);
                  }}
                  className={ROW_ACTION_CLASS}
                >
                  <Icon name="trash" className="size-3.5" />
                </button>
              </>
            )}
          </>
        )}
      </div>

      {confirmDelete && (
        <div className="flex shrink-0 items-center gap-2 rounded-md bg-paper-shade px-2.5 py-1.5">
          <span className="flex-1 text-xs text-ink-soft">
            删除合集「{collection.name}」？合集内的作品与文字不会被删除。
          </span>
          <button type="button" disabled={busy} onClick={removeCollection} className={BTN_RED_CLASS}>
            确认删除
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmDelete(false)}
            className={BTN_CLASS}
          >
            取消
          </button>
        </div>
      )}

      {error && <ErrorHint text={error} />}

      {/* 添加入口：自建合集可加策展作品与自存文字；「我的」可粘贴新文字 / 导入 JSON */}
      {(editable || isMine) && (
        <div className="flex shrink-0 items-center gap-2">
          {editable && (
            <button
              type="button"
              onClick={() => setPickerOpen((v) => !v)}
              className={BTN_CLASS}
            >
              添加现有作品
            </button>
          )}
          {isMine && (
            <Fragment>
              <input
                value={docFilter}
                onChange={(e) => setDocFilter(e.target.value)}
                placeholder="搜索我的文字（标题/作者）…"
                className={`${INPUT_CLASS} min-w-0 flex-1`}
              />
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => !v);
                  setSelected(new Set());
                  setConfirmDoc(null);
                }}
                className={selectMode ? BTN_RED_CLASS : BTN_CLASS}
              >
                {selectMode ? "取消选择" : "选择"}
              </button>
              {selectMode && (
                <Fragment>
                  <button
                    type="button"
                    onClick={() => {
                      const visibleIds = visibleItems.map((i) => i.item_id);
                      setSelected((prev) => {
                        const next = new Set(prev);
                        for (const id of visibleIds) {
                          if (allVisibleSelected) next.delete(id);
                          else next.add(id);
                        }
                        return next;
                      });
                    }}
                    className={BTN_CLASS}
                  >
                    {allVisibleSelected ? "取消全选" : "全选"}
                  </button>
                  <button
                    type="button"
                    disabled={selected.size === 0}
                    onClick={() => setShelfIds([...selected])}
                    className={BTN_CLASS}
                  >
                    归入合集{selected.size > 0 ? ` (${selected.size})` : ""}
                  </button>
                </Fragment>
              )}
              <button
                type="button"
                onClick={() => {
                  setPasting((v) => !v);
                  setPickerOpen(false);
                }}
                className={BTN_CLASS}
              >
                {pasting ? "收起粘贴" : "粘贴新文字"}
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={importDoc}
                className={BTN_CLASS}
              >
                {importing ? "导入中…" : "导入文件"}
              </button>
            </Fragment>
          )}
        </div>
      )}

      {pickerOpen && (
        <WorkPicker onPick={(kind, id) => addItem(kind, id)} onClose={() => setPickerOpen(false)} />
      )}
      {pasting && (
        <PasteForm
          onCreated={() => {
            setPasting(false);
            loadItems();
          }}
          onClose={() => setPasting(false)}
        />
      )}
      {shelfIds && (
        <ShelfPicker
          docIds={shelfIds}
          onConfirm={(ids) => void shelve(shelfIds, ids)}
          onClose={() => setShelfIds(null)}
        />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {items === null ? (
          <EmptyHint text="载入中…" />
        ) : items.length === 0 ? (
          <EmptyHint text={editable ? "合集里还没有条目。" : "这里还空着。"} />
        ) : (
          <div className="flex flex-col gap-1">
            {visibleItems.map((item, i) => {
              const row = collectionRowItem(item);
              const removable = editable || (isFavorites && item.item_kind === "work");
              const deletable = isMine && item.item_kind === "user_doc";
              const inSelect = selectMode && isMine;
              return (
                <Fragment key={row.key}>
                  <ItemRow
                    item={row}
                    selectable={
                      inSelect
                        ? {
                            checked: selected.has(item.item_id),
                            onToggle: () =>
                              setSelected((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.item_id)) next.delete(item.item_id);
                                else next.add(item.item_id);
                                return next;
                              }),
                          }
                        : undefined
                    }
                    action={
                      inSelect ? undefined : deletable ? (
                        confirmDoc === item.item_id ? (
                          <span className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => deleteDoc(item.item_id)}
                              className={BTN_RED_CLASS}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDoc(null)}
                              className={BTN_CLASS}
                            >
                              取消
                            </button>
                          </span>
                        ) : (
                          <span className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setShelfIds([item.item_id])}
                              className={ROW_ACTION_CLASS}
                            >
                              加入合集
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDoc(item.item_id)}
                              className={ROW_ACTION_CLASS}
                            >
                              删除
                            </button>
                          </span>
                        )
                      ) : removable ? (
                        <button
                          type="button"
                          onClick={() => removeItem(item.item_kind, item.item_id)}
                          className={ROW_ACTION_CLASS}
                        >
                          {isFavorites ? "取消收藏" : "移除"}
                        </button>
                      ) : undefined
                    }
                  />
                  {i < visibleItems.length - 1 && <RowDivider seedKey={row.key} />}
                </Fragment>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 添加现有条目选择器：三分体裁系统合集 + 「我的」自存文字合并为一个池子，本地过滤（无新增 IPC）
 */
function WorkPicker({
  onPick,
  onClose,
}: {
  onPick: (kind: "work" | "user_doc", id: string) => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<PickRow[] | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const load = async () => {
      const [poems, proses, stories, docs] = await Promise.all([
        invoke<CollectionItemDto[]>("list_collection_items", { id: "sys_poem" }),
        invoke<CollectionItemDto[]>("list_collection_items", { id: "sys_prose" }),
        invoke<CollectionItemDto[]>("list_collection_items", { id: "sys_story" }),
        invoke<UserDocSummaryDto[]>("list_user_docs"),
      ]);
      setRows([
        ...[poems, proses, stories].flat().map(workPickRow),
        ...docs.map(docPickRow),
      ]);
    };
    load().catch((e) => {
      console.error("load picker rows failed:", e);
      setRows([]);
    });
  }, []);

  const keyword = filter.trim();
  const list = (rows ?? []).filter(
    (r) => !keyword || r.title.includes(keyword) || r.author.includes(keyword),
  );

  return (
    <div className="flex max-h-56 shrink-0 flex-col gap-1.5 rounded-md bg-paper-shade px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="按标题或作者筛选…"
          className={INPUT_CLASS}
        />
        <button type="button" onClick={onClose} className={BTN_CLASS}>
          收起
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows === null ? (
          <p className="py-3 text-center text-xs text-ink-muted">载入中…</p>
        ) : list.length === 0 ? (
          <p className="py-3 text-center text-xs text-ink-muted">无匹配条目</p>
        ) : (
          list.map((r) => (
            <button
              key={`${r.kind}:${r.id}`}
              type="button"
              onClick={() => onPick(r.kind, r.id)}
              className="flex w-full items-baseline justify-between gap-2 rounded px-2 py-1 text-left transition-colors hover:bg-background"
            >
              <span className="min-w-0 truncate text-sm text-ink" style={FONT_READING}>
                {r.title}
                <span className="text-ink-soft"> · {r.author}</span>
              </span>
              <span className="shrink-0 text-xs text-ink-muted" style={FONT_META}>
                {r.meta}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** 选择器统一行（策展作品 + 自存文字同池） */
interface PickRow {
  kind: "work" | "user_doc";
  id: string;
  title: string;
  author: string;
  meta: string;
}

function workPickRow(item: CollectionItemDto): PickRow {
  return {
    kind: "work",
    id: item.item_id,
    title: item.title,
    author: item.author,
    meta: CATEGORY_LABEL[item.category] ?? item.category,
  };
}

function docPickRow(doc: UserDocSummaryDto): PickRow {
  return {
    kind: "user_doc",
    id: doc.id,
    title: doc.title,
    author: doc.author,
    meta: `自存 · ${doc.char_count} 字`,
  };
}

/**
 * 归入合集选择器（change add-user-doc-shelf）：只列自建合集，可多选、可就地新建。
 * 默认勾选「上次归入的合集」与「已含全部所选文字的合集」，用户仍可改。
 * 复用 add_to_collection（user_doc 已支持，重复为 no-op），无新增 IPC。
 */
function ShelfPicker({
  docIds,
  onConfirm,
  onClose,
}: {
  docIds: string[];
  onConfirm: (collectionIds: string[]) => void;
  onClose: () => void;
}) {
  const [cols, setCols] = useState<CollectionDto[] | null>(null);
  /** collectionId → 已含所选文字条数（=docIds.length 时显示「已归入」） */
  const [members, setMembers] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [newName, setNewName] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const all = await invoke<CollectionDto[]>("list_collections");
      const users = all.filter((c) => c.kind === "user");
      const counts: Record<string, number> = {};
      await Promise.all(
        users.map(async (c) => {
          const items = await invoke<CollectionItemDto[]>("list_collection_items", { id: c.id });
          const ids = new Set(items.map((i) => i.item_id));
          counts[c.id] = docIds.filter((d) => ids.has(d)).length;
        }),
      );
      if (!alive) return;
      const last = readLastShelf();
      setCols(users);
      setMembers(counts);
      setPicked(
        new Set(
          users
            .filter((c) => counts[c.id] === docIds.length || last.includes(c.id))
            .map((c) => c.id),
        ),
      );
    })().catch((e) => {
      console.error("load shelf collections failed:", e);
      if (alive) setCols([]);
    });
    return () => {
      alive = false;
    };
  }, [docIds]);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const createAndPick = () => {
    const name = newName.trim();
    if (!name) return;
    setErr(null);
    invoke<CollectionDto>("create_collection", { name })
      .then((c) => {
        setCols((prev) => [...(prev ?? []), c]);
        setPicked((prev) => new Set(prev).add(c.id));
        setNewName("");
      })
      .catch((e) => setErr(String(e)));
  };

  const total = (cols ?? []).length;

  return (
    <div className="flex max-h-64 shrink-0 flex-col gap-1.5 rounded-md bg-paper-shade px-2.5 py-2">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {cols === null ? (
          <p className="py-3 text-center text-xs text-ink-muted">载入中…</p>
        ) : total === 0 ? (
          <p className="py-3 text-center text-xs text-ink-muted">还没有自建合集，先在下面新建一个。</p>
        ) : (
          (cols ?? []).map((c) => {
            const full = members[c.id] === docIds.length;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => toggle(c.id)}
                className="flex w-full items-baseline justify-between gap-2 rounded px-2 py-1 text-left transition-colors hover:bg-background"
              >
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="shrink-0 text-xs text-red" style={FONT_META}>
                    {picked.has(c.id) ? "✓" : "○"}
                  </span>
                  <span className="min-w-0 truncate text-sm text-ink" style={FONT_READING}>
                    {c.name}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-ink-muted" style={FONT_META}>
                  {full ? "已归入" : `${c.item_count} 篇`}
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <button type="button" onClick={onClose} className={BTN_CLASS}>
          取消
        </button>
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") createAndPick();
          }}
          placeholder="新建合集并选中…"
          className={INPUT_CLASS}
        />
        <button type="button" disabled={!newName.trim()} onClick={createAndPick} className={BTN_CLASS}>
          新建
        </button>
        <button
          type="button"
          disabled={picked.size === 0}
          onClick={() => onConfirm([...picked])}
          className={BTN_RED_CLASS}
        >
          {picked.size > 0 ? `归入 ${picked.size} 个合集` : "归入合集"}
        </button>
      </div>
      {err && <ErrorHint text={err} />}
    </div>
  );
}

/** 档位软提示口径：与 collections.rs layout_tier_of 同源（<60 S / 60–300 M / >300 L） */
function tierOf(count: number): "S" | "M" | "L" {
  if (count < 60) return "S";
  if (count <= 300) return "M";
  return "L";
}

/** 正文非空白字符数（含标点），与 ETL / collections.rs char_count_of 同口径 */
function docCharCount(text: string): number {
  return [...text.replace(/\s/g, "")].length;
}

/** 粘贴/输入新文字表单（title/author 必填，正文按空行拆段由 Rust 侧完成） */
function PasteForm({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = docCharCount(text);
  const tooLong = [...text].length > MAX_DOC_CHARS;
  const canSubmit = !!title.trim() && !!author.trim() && count > 0 && !tooLong && !busy;

  const submit = () => {
    if (!canSubmit) {
      if (!title.trim()) setError("请输入标题");
      else if (!author.trim()) setError("请输入作者");
      else if (count === 0) setError("请输入正文");
      else if (tooLong) setError("内容过长");
      return;
    }
    setBusy(true);
    setError(null);
    invoke("create_user_doc", { title, author, text })
      .then(() => {
        setTitle("");
        setAuthor("");
        setText("");
        onCreated();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <form
      className="flex shrink-0 flex-col gap-1.5 rounded-md bg-paper-shade px-2.5 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="标题（必填）"
          maxLength={200}
          className={INPUT_CLASS}
        />
        <input
          value={author}
          onChange={(e) => setAuthor(e.target.value)}
          placeholder="作者（必填，可填「佚名」）"
          maxLength={100}
          className={INPUT_CLASS}
        />
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="粘贴或输入正文，空行分段…"
        rows={6}
        className={`${INPUT_CLASS} resize-y leading-relaxed`}
        style={FONT_READING}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-muted" style={FONT_META}>
          {tooLong
            ? `当前 ${count} 字 · 超出上限 ${MAX_DOC_CHARS} 字，无法提交`
            : count > 0
              ? `当前 ${count} 字 → 档位 ${tierOf(count)}`
              : "空行分段，档位随字数自动识别"}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <button type="submit" disabled={busy} className={BTN_CLASS}>
            {busy ? "保存中…" : "保存到我的"}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={BTN_CLASS}>
            取消
          </button>
        </span>
      </div>
      {error && <ErrorHint text={error} />}
    </form>
  );
}

/* ---------------- 历史 Tab：按 last_opened_at 倒序（策展作品 + 自存文字） ---------------- */

const historyRowItem = (h: HistoryItemDto): RowItem => ({
  key: `${h.item_kind}|${h.item_id}`,
  id: h.item_id,
  kind: h.item_kind,
  title: h.title,
  subtitle: h.subtitle,
  author: h.author,
  era_or_period: h.era_or_period,
  category: h.category,
  char_count: h.char_count,
  read_completed: h.read_completed,
});

function HistoryTab() {
  const [items, setItems] = useState<HistoryItemDto[] | null>(null);
  const load = useCallback(() => {
    invoke<HistoryItemDto[]>("list_history")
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

  useEffect(load, [load]);

  // 窗口从后台回前台时重拉：主窗读完后回到本窗（历史 Tab 未切走）也能看到刷新后的时间/完成态
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  if (items === null) return <EmptyHint text="载入中…" />;
  if (items.length === 0) return <EmptyHint text="暂无阅读记录。" />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-1">
      <div className="flex flex-col gap-1">
        {items.map((h, i) => (
          <Fragment key={`${h.item_kind}|${h.item_id}`}>
            <ItemRow
              item={historyRowItem(h)}
              note={h.last_opened_at?.slice(5, 16) ?? ""}
            />
            {i < items.length - 1 && (
              <RowDivider seedKey={`${h.item_kind}|${h.item_id}`} />
            )}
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
    return (["collections", "history", "shortcuts", "settings"] as const).includes(t as TabKey)
      ? (t as TabKey)
      : "collections";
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
            <TabsTrigger value="collections"><Icon name="folder" />合集</TabsTrigger>
            <TabsTrigger value="history"><Icon name="clock" />历史</TabsTrigger>
            <TabsTrigger value="shortcuts"><Icon name="command" />快捷键</TabsTrigger>
            <TabsTrigger value="settings"><Icon name="settings" />设置</TabsTrigger>
          </TabsList>
          <TabsContent value="collections" className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
            <CollectionsTab />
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
