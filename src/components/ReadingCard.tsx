/*
 * ReadingCard — Phase 3：三档排印自适应 + @looseleaf 墨迹体系。
 *
 * 架构（2026-11-06 定稿，P3 继承）：卡片壳在一次展开会话内持久存在（AnimatePresence
 * 的 child 是常量 key，不随 work.id 变化）。切篇 = 内容换页（key 化内容块淡入 140ms），
 * 壳不退出不重挂；切篇时内容高度以 200ms cubic-bezier(0.25,1,0.5,1) 过渡到新篇自然
 * 高度（ROADMAP P3「切篇高度自适应过渡」）。揭示动画（clip-path）只在展开时播、
 * 坍缩动画（scaleX）只在收起时播。
 *
 * 三档容器（DESIGN §3.1）：
 *   S 240px / 15px·1.65 / 14·20 — Auto-Hug 完全包裹，一句一行
 *   M 340px / 14.5px·1.58 / 16·22 — 优先单屏，超限内部滚动
 *   L 380px / 14px·1.55 / 18·24 — 高 ≤ min(440, 视口)，全文连续滚动不拆页
 *
 * 零 Reflow 与墨迹确定性（DESIGN §6.1 原则 2）：
 *   - 展开动画为 clip-path reveal，宽度在挂载瞬间即由 layout_tier 固定（预锁定
 *     行宽），220ms 动画期间无逐帧文本 Reflow、无 SVG 重生成；
 *   - 墨框 seed 固定 42（--ll-seed-default，DESIGN §5），档位/高度变化时引擎以
 *     同 seed 重入、仅按新 box 重映射，无重新随机；
 *   - 滚动条为 Radix overlay（absolute 定位，零布局宽度），滚动不触发布局折行。
 */
import * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { debug } from "@tauri-apps/plugin-log";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, animate, motion, useMotionValue, usePresence, useReducedMotion } from "motion/react";
import { useDrag } from "@use-gesture/react";
import { useInk } from "@/lib/ink/react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { STRUCTURE_RULE, PROGRESS_MARK } from "@/lib/text-marks";
import { Sticker } from "@/components/ui/Sticker";
import {
  cardFrameRecipe,
  sealStampRecipe,
  stanzaStarRecipe,
} from "@/lib/ink/recipes/cundu-ink";
import { Squiggle } from "@/components/ui/squiggle";
import { swipeCommit } from "../lib/gestures";
import { devFlags } from "../config/dev";
import { useLibrary } from "../stores/useLibrary";
import { useReaderMachine, BUFFER_PX, recordAnchorMemory, takeReopenFlash } from "../stores/useReaderMachine";
import { useSettings, type FontScale } from "../stores/useSettings";
import type { LayoutTier, Work } from "../types/work";
import { isUserDocId } from "../types/work";
import { AnnotatedText, splitTitleAnnotations } from "./AnnotatedText";
import { GestureHint } from "./GestureHint";
import { computePairedRows } from "@/lib/typography";
import { ANCHOR_VIEWPORT_RATIO, SCROLL_EPSILON_PX, clampProgress, computeMask, headerCollapse, isScrollable, locateAnchor } from "@/lib/reading-view";

/** DESIGN §3.1 三档排印参数（2026-11-09 调参：字号统一 16，宽度来自 _computed.target_width_px 310/376/400） */
const TIER_SPEC: Record<
  LayoutTier,
  { fontSize: number; lineHeight: number; padY: number; padX: number; scroll: boolean }
> = {
  S: { fontSize: 16, lineHeight: 1.65, padY: 14, padX: 20, scroll: false },
  M: { fontSize: 16, lineHeight: 1.58, padY: 16, padX: 22, scroll: true },
  L: { fontSize: 16, lineHeight: 1.55, padY: 18, padX: 24, scroll: true },
};

/** Tier M/L 卡片高度上限（宿主包络 480px 减去安全余量，DESIGN §1.2） */
const CARD_MAX_H = 440;

/** 滚动进度：会话内内存缓存（切篇即时恢复）+ P4 起经 save_scroll_progress 持久化 */
const scrollMemory = new Map<string, number>();

/** 切篇拖拽跟手阻尼与微倾角系数（DESIGN §4.2：≤1.5deg） */
const DRAG_DAMPING = 0.5;
const DRAG_TILT_FACTOR = 0.02;
/** 卡片两侧可拖拽边距把手宽度（覆盖 padding 大部，不侵入正文选择区） */
const GUTTER_PX = 18;
/** 顶栏 Overlay 与正文之间的恒定留白（原 MetaBlock 流内 marginBottom，Overlay 后并入 meta 空间） */
const META_GAP_PX = 10;
/** 顶部 Peek 触发热区高度（指针距卡顶 < 此值）与停留延迟（防路过误触，DESIGN D3） */
const PEEK_STRIP_PX = 16;
const PEEK_DELAY_MS = 150;
/** Peek 浮现/淡出补间时长（反向播放塌缩，DESIGN D3） */
const PEEK_TWEEN_MS = 200;

/** 字号三档偏移（ROADMAP P6 提前至 P5 实施，2026-11-11 操作者反馈：菜单快捷切换需实时生效。
 *  正文与标题同步偏移；meta/注音等宽小字保持固定。fit-guard 参数化，舒展档放不下联句时自动回落一句一行 */
const FONT_SCALE_OFFSET: Record<FontScale, number> = { compact: -1, standard: 0, relaxed: 1.5 };

export function ReadingCard() {
  const phase = useReaderMachine((s) => s.phase);
  const queueIndex = useReaderMachine((s) => s.queueIndex);
  const edge = useReaderMachine((s) => s.edge);
  const dragging = useReaderMachine((s) => s.dragging);
  const works = useLibrary((s) => s.works);
  const work = works[queueIndex];
  const isEnd = queueIndex >= works.length;

  const visible = phase === "EXPANDED" || phase === "GRACE_EXIT" || phase === "PINNED";

  return (
    <div
      style={{
        position: "absolute",
        // 左右镜像停靠（FR-01）：卡片在缓冲带内侧，微点留在窗口边缘
        ...(edge === "left" ? { left: BUFFER_PX } : { right: BUFFER_PX }),
        top: "50%",
        transform: "translateY(-50%)",
        // 平时滚轮滚动长文需要 DOM 接收事件，不设 pointerEvents:none；
        // 拖拽期间例外：微点拉动时光标扫过正文，原生选区会抢占拖拽事件流
        // （正文的元素级 userSelect:text 使 body 层禁选失效）。进行中的
        // 手势走 window 监听，不受影响
        pointerEvents: dragging ? "none" : undefined,
      }}
    >
      {/* FR-10 手势说明抽屉：卡片正下方同宽，z 序在卡片之下（先于 AnimatePresence 渲染）。
          折叠态时包裹层零尺寸且抽屉不显示（hintPending 挂起至下次展开） */}
      <GestureHint />
      <AnimatePresence>
        {visible && <QueueCard key="queue" work={work} isEnd={isEnd} />}
      </AnimatePresence>
    </div>
  );
}

/** 每日队列卡片：展开期间持久的壳（双轨墨框），切篇只换内容并过渡高度 */
function QueueCard({ work, isEnd }: { work: Work | undefined; isEnd: boolean }) {
  const [isPresent] = usePresence();
  const ref = useRef<HTMLDivElement>(null);
  const refreshCardRect = useReaderMachine((s) => s.refreshCardRect);
  const phase = useReaderMachine((s) => s.phase);
  const edge = useReaderMachine((s) => s.edge);
  const pinned = phase === "PINNED";
  // 系统偏好「减少动态效果」→ 全部动效降级为淡入淡出（FR-10/P7 可访问性）
  const reduced = useReducedMotion();

  // 切篇高度过渡目标（px；null = 自然高度，仅首挂载前）
  const [contentH, setContentH] = useState<number | null>(null);
  // 双墨框常驻层（同 seed 同 box → 几何完全一致）：idle 主墨线 + pinned 朱砂副笔触，
  // 切钉住时 opacity 交叉淡化。不能用单 useInk 换 params —— 两层会渲染同一帧，淡化隐形
  const frameIdle = useInk({ recipe: cardFrameRecipe, params: {}, seed: 42, pad: 8 });
  const framePinned = useInk({
    recipe: cardFrameRecipe,
    params: { pinned: true }, // 钉住态副笔触染朱砂（DESIGN §6.1 原则 3）
    seed: 42, // --ll-seed-default（DESIGN §5），与 idle 层同 seed 保几何一致
    pad: 8,
  });

  // 切篇拖拽（FR-04）：跟手阻尼 + ≤1.5deg 微倾角；达阈值滑入新篇、未达回弹。
  // 位移自测（event.clientX/Y − 按压基线）：引擎 offset/movement 跨手势累积，
  // 强制结算（pointerup 丢失）后残留活跃态会把旧位移灌进新手势——曾致点击
  // 热区即闪动/切篇。按压自测：first 不可靠时用 down 跳变补判。 光标拖出窗口
  // （事件流断供）时由 machine 经 onForceEnd 强制结算（甩出即切篇），残余事件
  // 用 endedRef 屏蔽，新按压重新武装。
  const dragX = useMotionValue(0);
  const tilt = useMotionValue(0);
  const pressRef = useRef(false);
  const endedRef = useRef(false);
  const originX = useRef(0);
  const originY = useRef(0);
  const lastDx = useRef(0);
  const lastDy = useRef(0);

  const finishDrag = (commit: boolean, offset: [number, number]) => {
    useReaderMachine.getState().setDragging(false);
    if (commit && !isEnd) {
      const dir = swipeCommit(offset[0], offset[1]);
      if (dir === "next") useReaderMachine.getState().queueNext();
      else if (dir === "prev") useReaderMachine.getState().queuePrev();
    }
    // 提交后弹回原位（新内容 140ms 淡入 + 200ms 高度过渡覆盖滑入感）；未达阈值回弹。
    // 实测统一由 measure（变换免疫）在切篇 rAF 补测中完成，弹回期间即可推送准确矩形
    animate(dragX, 0, { type: "spring", stiffness: 420, damping: 34 });
    animate(tilt, 0, { duration: 0.18 });
  };

  const bind = useDrag(
    (state) => {
      const ev = state.event as PointerEvent;
      // 新按压：正常手势 first=true；强制结算后引擎残留活跃态（pointerup 丢失，
      // start() 跳过 reset）时 first 不可靠 → 用 down 跳变补判
      if (state.first || (state.down && !pressRef.current)) {
        pressRef.current = true;
        endedRef.current = false;
        originX.current = ev.clientX;
        originY.current = ev.clientY;
        lastDx.current = 0;
        lastDy.current = 0;
        useReaderMachine.getState().setDragging(true, () => {
          if (endedRef.current) return;
          endedRef.current = true;
          finishDrag(true, [lastDx.current, lastDy.current]);
        });
        return;
      }
      if (!state.down) {
        // pointerup / pointercancel（正常结束）与引擎残留手势下的 hover 余波
        pressRef.current = false;
        if (state.last && !endedRef.current) {
          endedRef.current = true;
          finishDrag(!state.canceled, [lastDx.current, lastDy.current]);
        }
        return;
      }
      if (endedRef.current) return; // 强制结算后、按住未松的事件余波
      // 拖拽跟手：阻尼位移 + ≤1.5deg 微倾角
      const dx = ev.clientX - originX.current;
      const dy = ev.clientY - originY.current;
      lastDx.current = dx;
      lastDy.current = dy;
      dragX.set(dx * DRAG_DAMPING);
      tilt.set(Math.max(-1.5, Math.min(1.5, dx * DRAG_TILT_FACTOR)));
    },
    { pointer: { buttons: [1] }, enabled: !isEnd },
  );

  // 自测自推（仅在场）：getBoundingClientRect 只在布局静止时准——
  // 高度过渡中量到的是旧高/中间态（2026-11-10 日志实锭：切篇第一帧推
  // [206,17,234,440]，与视觉卡片完全错位 → 光标相对裁决域错位 → 误收）。
  // 调用时序：首挂载 mount effect（无动画）+ 高度壳动画完成回调（切篇/档变/字体加载）
  // + 切篇 rAF 补测（壳高不变的同档切换）
  //
  // 变换免疫（2026-11-12 操作者要求：拖拽切篇与按键切篇用同一套计算逻辑）：
  // 拖拽变换（x 位移 + ≤1.5° 微倾）会污染 getBoundingClientRect——旋转外接框
  // 抬高高度、x 位移偏移原点，导致实测在弹回期间不可用。旋转绕中心
  // （transform-origin 50%）→ 外接框中心 = 元素中心；布局尺寸取
  // offsetWidth/Height、x 位移由 motion value 扣除 → 任何变换时刻都能得到
  // 无变换布局矩形，三条切篇路径（键盘/双指/gutter 拖拽）统一可靠。
  const measure = () => {
    if (!isPresent) return;
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x = r.x + r.width / 2 - dragX.get() - w / 2;
    const y = r.y + r.height / 2 - h / 2;
    refreshCardRect({ x, y, width: w, height: h });
  };

  // 布局兜底（ResizeObserver）：根尺寸变化即实测推送，覆盖无动画路径——
  // 完结页切换（无 WorkBody 上报）、滚动钳高变化、字体晚载、档位变化。
  // 初始 observe 即回调一次，兼作首挂载兜底（高度壳 initial={false} 首帧
  // 无动画、onAnimationComplete 不触发）；过渡中逐帧收敛到终值。
  // 注：RO 只响应尺寸，换边（x 平移）仍依赖 setDragging(false) 的估算基线
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 切篇补测（2026-11-12）：壳高不变的切换（L→L 等）不触发 RO、高度壳
  // 也无动画（animate 目标不变）→ onAnimationComplete 不响，切篇时推送的
  // 预估区域（estimateCardRect 按段落数估算，偷桃 3 段估 140 实际 440）
  // 永久残留，光标在卡片下半部即被判离开。壳高不等于目标（过渡中）时
  // 不推（2026-11-10：过渡早期量到中间态致误收），留给 RO/完成回调收敛。
  // 守卫读 offsetHeight（布局高，变换免疫）——getBoundingClientRect 的
  // 高度在拖拽弹回期间是旋转外接框（≈450 vs 440），会被误判为过渡中
  // 而跳过（2026-11-12 拖拽切篇实录）。
  useEffect(() => {
    if (!isPresent) return;
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      const h = el.offsetHeight;
      if (contentH === null || Math.abs(h - contentH) < 0.5) measure();
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work?.id, isEnd, isPresent]);

  // 完结页无 WorkBody 上报自然高：清上一篇遗留钳高，壳回 auto，
  // 尺寸变化由上方 RO 实测推送（完结页热区错位根因 2026-11-10）
  useEffect(() => {
    if (isEnd) setContentH(null);
  }, [isEnd]);

  const cardW = isEnd ? 240 : (work?._computed.target_width_px ?? 340);
  const contentKey = isEnd ? "__end__" : (work?.id ?? "__none__");

  return (
    <motion.div
      ref={ref}
      onAnimationComplete={measure}
      /* opacity:1 必须显式声明 —— 复活（快速移出又移回，退场动画中途
         presence 翻回 true）时 exit 已把 opacity 归零，animate 目标若不含
         opacity 则永远不会拉回 1，卡片隐形（2026-11-06 trace 实证）。
         reduced：clip-path 揭示降级为淡入（FR-10） */
      initial={
        reduced
          ? { opacity: 0 }
          : {
              clipPath: edge === "left" ? "inset(0 0 0 100% round 10px)" : "inset(0 100% 0 0 round 10px)",
              scaleX: 1,
              opacity: 1,
            }
      }
      animate={
        reduced
          ? { opacity: 1, transition: { duration: 0.22 } }
          : {
              clipPath: edge === "left" ? "inset(0 0 0 0% round 10px)" : "inset(0 0% 0 0 round 10px)",
              scaleX: 1,
              opacity: 1,
              transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
            }
      }
      exit={
        reduced
          ? { opacity: 0, transition: { duration: 0.18 } }
          : {
              scaleX: 0,
              opacity: 0,
              transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] },
            }
      }
      style={{
        position: "relative", // 折角/边距把手/墨框层叠定位基底
        transformOrigin: edge === "left" ? "left center" : "right center", // 贴边镜像展开原点（FR-01）
        width: cardW,
        background: "var(--cr-bg-paper)",
        borderRadius: "var(--cr-radius-card)",
        boxShadow: "var(--cr-shadow-card)",
        // 展开动画前宽度即已固定（预锁定行宽）；高度由内容决定
        maxHeight: isEnd ? undefined : CARD_MAX_H,
        overflow: "hidden",
        x: dragX,
        rotate: tilt,
      }}
      className="isolate"
    >
      {/* 墨框双层交叉淡化：钉住时副笔触染朱砂。两层 zIndex:-1 在 shell isolate
          上下文中先于内容绘制（纸底之上、正文之下） */}
      <motion.div
        ref={frameIdle.hostRef}
        {...frameIdle.hostProps}
        initial={false}
        animate={{ opacity: pinned ? 0 : 1 }}
        transition={{ duration: 0.22, ease: "easeOut" }}
        style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: -1 }}
      >
        {frameIdle.node}
      </motion.div>
      <motion.div
        ref={framePinned.hostRef}
        {...framePinned.hostProps}
        initial={false}
        animate={{ opacity: pinned ? 1 : 0 }}
        transition={{ duration: 0.22, ease: "easeOut" }}
        style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: -1 }}
      >
        {framePinned.node}
      </motion.div>
      {/* 高度过渡壳：切篇时从旧篇高度 200ms 过渡到新篇（首挂载不动画）。
          过渡完成后的重测挂在这里——根壳的 onAnimationComplete 对切篇
          无效（clipPath/scaleX/opacity 目标不变不触发），热区曾因此停留
          在过渡第一帧的错误矩形上（2026-11-10） */}
      <motion.div
        initial={false}
        animate={{ height: contentH ?? "auto" }}
        transition={{ height: { duration: reduced ? 0.01 : 0.2, ease: [0.25, 1, 0.5, 1] } }}
        onAnimationComplete={measure}
        style={{ overflow: "hidden" }}
      >
        {isEnd ? (
          <EndCard />
        ) : work ? (
          <WorkBody
            key={contentKey}
            work={work}
            dragBind={bind}
            onNaturalHeight={(h) => {
              // 只报自然高度驱动壳动画；此处 getBoundingClientRect 处于
              // 过渡早期，量到旧高，不可直接推送（热区错位根因）
              setContentH(h);
            }}
          />
        ) : null}
      </motion.div>
      {!isEnd && (
        <>
          {/* 卡片两侧边距把手（FR-04 拖拽切篇，正文区不参与——文本选区优先） */}
          <div
            aria-hidden="true"
            {...bind()}
            style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: GUTTER_PX, zIndex: 3, cursor: "grab", touchAction: "none" }}
          />
          <div
            aria-hidden="true"
            {...bind()}
            style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: GUTTER_PX, zIndex: 3, cursor: "grab", touchAction: "none" }}
          />
          <DogEar pinned={pinned} onToggle={() => useReaderMachine.getState().togglePin()} />
        </>
      )}
    </motion.div>
  );
}

/** 队尾结束语卡片（`--cr-ink-muted`） */
function EndCard() {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: 0.06, duration: 0.14, ease: "easeOut" }}
      style={{
        padding: "20px 24px",
        color: "var(--cr-ink-muted)",
        fontFamily: "var(--cr-font-reading)",
        fontSize: 14,
        lineHeight: 1.7,
        textAlign: "center",
      }}
    >
      <p style={{ margin: 0 }}>今日五篇已毕。</p>
      <p style={{ margin: "6px 0 0", fontSize: 11.5 }}>按 ← 回看，明日晨间再来。</p>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */
/* 作品正文：元信息 + 小序 + 正文（分阕/注疏）+ 尾评；M/L 内部滚动       */
/* ------------------------------------------------------------------ */

function WorkBody({
  work,
  dragBind,
  onNaturalHeight,
}: {
  work: Work;
  /** 切篇拖拽 bind（与卡片两侧边距把手共用）：元信息区也可发起拖拽 */
  dragBind: () => React.HTMLAttributes<HTMLDivElement>;
  onNaturalHeight: (h: number) => void;
}) {
  const tier = work._computed.layout_tier;
  const reduced = useReducedMotion();
  // 字号三档（FR-07 常用▸快捷切换）：在档位基准上偏移，正文/标题/联句守卫全部跟随
  const fontScale = useSettings((s) => s.fontScale);
  const spec = { ...TIER_SPEC[tier], fontSize: TIER_SPEC[tier].fontSize + FONT_SCALE_OFFSET[fontScale] };

  const rootRef = useRef<HTMLDivElement>(null);
  /** meta 区域：可滚动档为 Overlay 容器，S 档为流内 MetaBlock（两者 metaH 同义） */
  const metaRef = useRef<HTMLDivElement>(null);
  /** 可塌标题/作者带 + 常驻进度线两个 Overlay 子层（D1/D2） */
  const titleBandRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const bodyInnerRef = useRef<HTMLDivElement>(null);
  const scrollRootRef = useRef<HTMLDivElement>(null);

  // 阅读进度（R1.3 分割线染色）：null = 不可滚动（S 档 / M 档单屏不染色）
  const [progress, setProgress] = useState<number | null>(null);
  // 当前阅读段（R3.2 归位高亮基准）：纯内存记录，不渲染任何竖线
  const anchorIndexRef = useRef(-1);
  // 隔时重开归位高亮（R3.2）：锚点段索引，切篇即随 WorkBody 重挂取消
  const [flashIndex, setFlashIndex] = useState<number | null>(null);

  // 顶栏塌缩（change collapsible-overlay-header）：t 由 scrollTop 派生，Peek 时反向回展
  const [collapsed, setCollapsed] = useState(false);
  const [peek, setPeek] = useState(false);
  const peekRef = useRef(false);
  const peekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 顶栏几何与当前塌缩系数（metaH = 塌缩分母；collapseDist = 塌缩位移基准 px） */
  const headerRef = useRef({ metaH: 0, collapseDist: 0, t: 0 });
  /** 已写入的塌缩系数（量化后），重复值不写 style */
  const writtenTRef = useRef(-1);
  /** Peek 补间取消令牌（滚动/重挂即作废在跑补间） */
  const tweenTokenRef = useRef(0);

  const setPeekState = (v: boolean) => {
    peekRef.current = v;
    setPeek(v);
  };

  /** 顶栏塌缩写样式（D2）：仅 opacity / transform，量化后写入避免逐帧重算 */
  const writeHeader = (tEff: number) => {
    const q = Math.round(tEff * 100) / 100;
    if (q === writtenTRef.current) return;
    writtenTRef.current = q;
    const dist = headerRef.current.collapseDist;
    const shift = `translateY(${(-(q * dist)).toFixed(1)}px)`;
    const band = titleBandRef.current;
    if (band) {
      band.style.opacity = String(1 - q);
      band.style.transform = shift;
    }
    if (lineRef.current) lineRef.current.style.transform = shift;
  };

  /** Peek 浮现/淡出：以补间反向播放塌缩（reduced 时直落，D3） */
  useLayoutEffect(() => {
    const token = ++tweenTokenRef.current;
    const target = peek ? 0 : headerRef.current.t;
    const from = writtenTRef.current < 0 ? target : writtenTRef.current;
    if (reduced || from === target) {
      writeHeader(target);
      return;
    }
    const t0 = performance.now();
    const step = () => {
      if (token !== tweenTokenRef.current) return;
      const p = Math.min(1, (performance.now() - t0) / PEEK_TWEEN_MS);
      const eased = 1 - Math.pow(1 - p, 3);
      writeHeader(from + (target - from) * eased);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek, reduced]);

  // 卸载/切篇清理：残留计时回调不得在下一篇误触 Peek（D3）
  useEffect(
    () => () => {
      if (peekTimerRef.current !== null) clearTimeout(peekTimerRef.current);
      tweenTokenRef.current++;
    },
    [],
  );

  /** 顶部窄条 Peek（D3）：指针在卡顶 16px 内静止 150ms 才浮现；离开顶栏区域即淡出 */
  const onRootPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!spec.scroll) return;
    const root = rootRef.current;
    // 展开态（含 M 档单屏）无需 Peek：顶栏本就可见
    if (!root || headerRef.current.t <= 0) return;
    const y = e.clientY - root.getBoundingClientRect().top;
    // 浮现后保持到指针离开顶栏区域（窄条 + 标题带）——否则移到标题带上就会收起，无法拖拽
    if (y >= headerRef.current.collapseDist) {
      if (peekTimerRef.current !== null) {
        clearTimeout(peekTimerRef.current);
        peekTimerRef.current = null;
      }
      if (peekRef.current) setPeekState(false);
      return;
    }
    // 窄条内静止 150ms 才浮现（路过不误触）
    if (!peekRef.current && y < PEEK_STRIP_PX && peekTimerRef.current === null) {
      peekTimerRef.current = setTimeout(() => {
        peekTimerRef.current = null;
        if (headerRef.current.t > 0) setPeekState(true);
      }, PEEK_DELAY_MS);
    }
  };

  /** 记录当前阅读段（R3.2 归位高亮基准）：取视口顶部往下约 1/3 的视线落点所在段
   *  （而非视口最顶端——顶端常是上一段残尾，会导致归位高亮误闪到上一段）；
   *  只写内存 anchorMemory，不渲染竖线。 */
  const recordAnchor = () => {
    const inner = bodyInnerRef.current;
    const scroller =
      scrollRootRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null;
    if (!inner || !scroller || !isScrollable(scroller.scrollHeight - scroller.clientHeight)) return;
    const paras = Array.from(inner.querySelectorAll<HTMLElement>("[data-pi]"));
    if (paras.length === 0) return;
    const viewRect = scroller.getBoundingClientRect();
    const boxes = paras.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, height: r.height };
    });
    const i = locateAnchor(boxes, viewRect.top + viewRect.height * ANCHOR_VIEWPORT_RATIO);
    if (i < 0) return;
    const paraIndex = Number(paras[i].dataset.pi);
    if (paraIndex === anchorIndexRef.current) return;
    anchorIndexRef.current = paraIndex;
    recordAnchorMemory(work.id, paraIndex, work._computed.content_hash);
  };

  // P4：展开即拉取 user_work_state（收藏值 + 持久化滚动进度），每会话一次；
  // loadQueue 已预取，此处兜底异步完成后补恢复（若用户尚未滚动）
  useEffect(() => {
    useLibrary.getState().fetchState(work.id);
  }, [work.id]);

  // 阅读历史（change add-collections）：该篇进入展开/钉住态即记录一次，重复展开刷新时间。
  // 不能只靠 save_scroll_progress——Tier S 短诗无滚动容器，永远不触发滚动事件。
  const phase = useReaderMachine((s) => s.phase);
  useEffect(() => {
    if (phase !== "EXPANDED" && phase !== "PINNED") return;
    invoke("mark_item_opened", {
      itemKind: isUserDocId(work.id) ? "user_doc" : "work",
      itemId: work.id,
    }).catch((e) => console.error("mark_item_opened failed:", e));
  }, [phase, work.id]);

  // 隔时重开归位（R3.2）：以机器「展开计数」为触发沿——收起动画在窗口失活/切 Space
  // 时可能被 rAF 限流卡住，QueueCard 既不卸载也不重挂，相位订阅都可能漏；nonce 每次
  // 真正展开 +1，WorkBody 无论是否重挂都能看到沿。首挂载（ref 初始 null）也覆盖。
  const reopenNonce = useReaderMachine((s) => s.reopenNonce);
  const lastReopenNonceRef = useRef<number | null>(null);
  useEffect(() => {
    const last = lastReopenNonceRef.current;
    lastReopenNonceRef.current = reopenNonce;
    if (last === reopenNonce) return;
    const vp = scrollRootRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const top = vp ? vp.scrollTop : 0;
    debug(`[reopen-effect] nonce=${reopenNonce} work=${work.id} top=${Math.round(top)}`);
    setFlashIndex(takeReopenFlash(work.id, work._computed.content_hash, top));
  }, [reopenNonce, work.id, work._computed.content_hash]);

  // 收藏印章闪现（FR-06 / DESIGN §6.2：仅按 S 收藏那一刻闪现，零 Chrome 不常驻）
  const fav = useLibrary((s) => s.states[work.id]?.isFavorite ?? false);
  const [sealKey, setSealKey] = useState(0);
  const [sealOn, setSealOn] = useState(false);
  const prevFav = useRef(fav);
  useEffect(() => {
    if (fav && !prevFav.current) {
      setSealKey((k) => k + 1);
      setSealOn(true);
    }
    prevFav.current = fav;
  }, [fav]);

  // 挂载瞬间（paint 前）实测：元信息高 + 正文自然高 → 上报壳内容目标高度；
  // 同时恢复该篇滚动进度（P3 内存）
  useLayoutEffect(() => {
    const meta = metaRef.current;
    const body = bodyInnerRef.current;
    if (!meta || !body) return;
    const metaH = meta.offsetHeight;
    debug(`[card-layout] ${work.id} metaH=${metaH} tier=${work._computed.layout_tier}`);
    if (spec.scroll) {
      // 顶栏 Overlay（D1）：滚动内容顶部垫恒定 meta 空白 padding，视口高把 meta 空间算进来——
      // 内容 +meta 空间与视口 +meta 空间相消，卡片总高 / maxScroll / 恢复位置与流内占位数值相等
      const metaSpace = metaH + META_GAP_PX;
      body.style.paddingTop = `${metaSpace}px`;
      const bodyNat = body.scrollHeight - metaSpace;
      // 塌缩位移：标题带 + 间隙 + 顶部留白 → 完全塌缩时进度线贴卡顶
      headerRef.current = {
        metaH: metaSpace,
        collapseDist: (lineRef.current?.offsetTop ?? metaH) + spec.padY,
        t: 0,
      };
      writtenTRef.current = -1;
      const scrollH = Math.min(metaSpace + bodyNat, CARD_MAX_H - spec.padY * 2);
      onNaturalHeight(scrollH + spec.padY * 2);
      debug(`[card-layout] ${work.id} bodyNat=${bodyNat} scrollH=${scrollH}`);
      if (scrollRootRef.current) {
        scrollRootRef.current.style.height = `${scrollH}px`;
        const vp = scrollRootRef.current.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
        if (vp) {
          let raf = 0;
          let persistTimer: ReturnType<typeof setTimeout> | null = null;
          const persist = (top: number, completed: boolean) => {
            // 自存文字（ud_ 前缀）无 user_work_state 行，进度/完成态走 save_user_doc_progress（change add-user-doc-read）
            if (isUserDocId(work.id)) {
              invoke("save_user_doc_progress", {
                id: work.id,
                scrollTopPx: top,
                readCompleted: completed || undefined,
              }).catch((e) => console.error("save_user_doc_progress failed:", e));
              return;
            }
            invoke("save_scroll_progress", {
              workId: work.id,
              scrollTopPx: top,
              // readCompleted 仅在触底/无需滚动时传 true（Rust 侧 MAX 粘滞）；平时不回退完成态
              readCompleted: completed || undefined,
            }).catch((e) => console.error("save_scroll_progress failed:", e));
          };
          // 一屏放得下（无需滚动）= 打开即读完：M/L 档短篇（如 86 字的《江城子》）
          // 永远不触发 scroll 事件、没有触底机会，否则历史永不显示「已读完」
          if (metaSpace + bodyNat <= CARD_MAX_H - spec.padY * 2 + SCROLL_EPSILON_PX) {
            persist(0, true);
          }
          // 恢复滚动进度（P4 持久化；先恢复再挂监听避免保存回写覆盖）。
          // 优先会话内存值；saved_content_hash 与当前不匹配 → 安全重置（DATA.md §3）
          const st = useLibrary.getState().states[work.id];
          const hashOk = !st?.savedHash || st.savedHash === work._computed.content_hash;
          if (hashOk) {
            vp.scrollTop = scrollMemory.get(work.id) ?? st?.scrollTop ?? 0;
          } else {
            scrollMemory.delete(work.id);
            vp.scrollTop = 0;
          }
          // 启动预取未就绪时（直展开竞态）：fetch 完成后补恢复一次
          void useLibrary.getState().fetchState(work.id).then(() => {
            if (scrollMemory.has(work.id)) return; // 会话内已有即时位置
            const s2 = useLibrary.getState().states[work.id];
            if (!s2) return;
            const ok = !s2.savedHash || s2.savedHash === work._computed.content_hash;
            vp.scrollTop = ok ? s2.scrollTop : 0;
          });
          /** 边缘遮罩（R1.1）+ 进度染色（R1.3）：两处共用同一次可滚动度量 */
          const applyScrollView = () => {
            const top = vp.scrollTop;
            const maxScroll = vp.scrollHeight - vp.clientHeight;
            // mask-image 需同时写 webkit 前缀（WKWebView）
            const mask = computeMask(top, maxScroll);
            vp.style.setProperty("-webkit-mask-image", mask ?? "");
            vp.style.setProperty("mask-image", mask ?? "");
            // 进度量化到 1%，避免逐帧重渲染
            const p = isScrollable(maxScroll)
              ? Math.round(clampProgress(top, maxScroll) * 100) / 100
              : null;
            setProgress((prev) => (prev === p ? prev : p));
            // 顶栏塌缩（D2/D3）：滚动即收起 Peek、作废在跑补间，按 scrollTop 直接写样式
            if (peekTimerRef.current !== null) {
              clearTimeout(peekTimerRef.current);
              peekTimerRef.current = null;
            }
            if (peekRef.current) setPeekState(false);
            const sc = headerCollapse(top, headerRef.current.metaH);
            headerRef.current.t = sc.t;
            tweenTokenRef.current++;
            writeHeader(peekRef.current ? 0 : sc.t);
            setCollapsed((prev) => (prev === sc.collapsed ? prev : sc.collapsed));
          };
          // 首帧（恢复 scrollTop 之后）即上遮罩与进度，不等首次滚动
          applyScrollView();
          recordAnchor();
          const onScroll = () => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => {
              const top = vp.scrollTop;
              scrollMemory.set(work.id, top);
              // 滚动保活（R2.4）：GRACE_EXIT 计时中滚动 → 重置收起计时
              useReaderMachine.getState().pokeGrace();
              applyScrollView();
              recordAnchor();
              if (persistTimer !== null) clearTimeout(persistTimer);
              // debounce ~150ms 实时落库；触底判定 read_completed
              persistTimer = setTimeout(() => {
                persistTimer = null;
                const atBottom = top + vp.clientHeight >= vp.scrollHeight - 2;
                persist(top, atBottom);
              }, 150);
            });
          };
          vp.addEventListener("scroll", onScroll, { passive: true });
          return () => {
            vp.removeEventListener("scroll", onScroll);
            cancelAnimationFrame(raf);
            // 切篇/收起时冲刷 debounce 中未落库的位置
            if (persistTimer !== null) {
              clearTimeout(persistTimer);
              persistTimer = null;
              persist(vp.scrollTop, false);
            }
          };
        }
      }
    } else {
      const bodyNat = body.scrollHeight;
      onNaturalHeight(metaH + bodyNat + spec.padY * 2);
      // 不可滚动档（S）：无遮罩/进度/锚点（门槛 maxScroll > 2 统一），归位闪也不触发（scrollTop 恒 0）
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work.id, spec.fontSize, spec.scroll]);

  // 顶栏拖拽三态（D5）：展开态与 Peek 态可拖，塌缩态不挂顶栏拖拽（两侧 gutter 兜底）
  const headerDraggable = !collapsed || peek;
  // dev：绿框标出顶部拖拽热区（outline 不参与布局，不改变 metaH 实测）
  const hotzone =
    import.meta.env.DEV && devFlags.showHotzoneRect
      ? { outline: "1px dashed rgba(22,163,74,.85)", outlineOffset: 2 }
      : {};

  return (
    <motion.div
      ref={rootRef}
      onPointerMove={onRootPointerMove}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: 0.06, duration: 0.14, ease: "easeOut" }}
      style={{
        position: "relative", // 收藏印章闪现 / 顶栏 Overlay 定位基底
        padding: `${spec.padY}px ${spec.padX}px`,
        display: "flex",
        flexDirection: "column",
      }}
    >
      {spec.scroll ? (
        /* 顶栏 Overlay（D1/D2）：可塌标题带 + 常驻进度线两个子层，浮在滚动区之上。
           paddingBottom 等同原 MetaBlock 的 paddingBottom，保证 metaH 与流内占位数值一致 */
        <div
          ref={metaRef}
          style={{
            position: "absolute",
            top: spec.padY,
            left: spec.padX,
            right: spec.padX,
            zIndex: 2,
            paddingBottom: 10,
            pointerEvents: "none", // 容器不拦指针，子层按状态各自开关
            // Peek 浮现态：不透明纸色底衬 + 底部渐变，避免与底层正文叠字（D4）
            ...(peek
              ? {
                  background:
                    "linear-gradient(to bottom, var(--cr-bg-paper) calc(100% - 8px), transparent)",
                }
              : {}),
          }}
        >
          <div
            ref={titleBandRef}
            {...(headerDraggable ? dragBind() : {})}
            style={{
              cursor: "grab",
              touchAction: "none",
              userSelect: "none",
              WebkitUserSelect: "none",
              // 塌缩态不拦指针（顶部正文字选优先，D4）
              pointerEvents: collapsed && !peek ? "none" : "auto",
              ...hotzone,
            }}
          >
            <MetaTitleRow work={work} fontSize={spec.fontSize} />
          </div>
          <div ref={lineRef} style={{ marginTop: 8, pointerEvents: "none" }}>
            <MetaRule work={work} progress={progress} />
          </div>
        </div>
      ) : (
        /* S 档无滚动：顶栏保持流内常驻占位与完整可见（D7） */
        <div
          {...dragBind()}
          style={{
            flex: "0 0 auto",
            cursor: "grab",
            touchAction: "none",
            userSelect: "none",
            WebkitUserSelect: "none",
            ...hotzone,
          }}
        >
          <MetaBlock ref={metaRef} work={work} fontSize={spec.fontSize} progress={progress} />
        </div>
      )}
      <BodyArea
        work={work}
        spec={spec}
        scrollRootRef={scrollRootRef}
        bodyInnerRef={bodyInnerRef}
        flashIndex={flashIndex}
        onFlashEnd={() => setFlashIndex(null)}
      />
      {sealOn && (
        <motion.div
          key={sealKey}
          initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 1.18, rotate: -6 }}
          animate={
            reduced
              ? { opacity: [0, 0.92, 0.92, 0] }
              : {
                  opacity: [0, 0.92, 0.92, 0],
                  scale: [1.18, 1, 1, 0.98],
                  rotate: [-6, -2.5, -2.5, -2.5],
                }
          }
          transition={{
            duration: 0.9,
            times: [0, 0.16, 0.55, 1],
            // P7 终调：盖章按压减速（easeOut）→ 停留（linear）→ 淡出加速衰减（easeInOut），
            // 替换原单一 easeOut（淡出段慢尾拖泥带水）
            ease: ["easeOut", "linear", "easeInOut"],
          }}
          onAnimationComplete={() => setSealOn(false)}
          style={{ position: "absolute", left: 6, top: 6, width: 44, height: 44, zIndex: 5, pointerEvents: "none" }}
        >
          <SealStamp />
        </motion.div>
      )}
    </motion.div>
  );
}

/** 收藏印章闪现：朱砂手绘「藏書」方印（sealStampRecipe，同 seed 确定性） */
function SealStamp() {
  const ink = useInk({ recipe: sealStampRecipe, params: {}, seed: "seal|flash", pad: 4 });
  return (
    <div
      ref={ink.hostRef}
      {...ink.hostProps}
      className="isolate"
      style={{ position: "absolute", inset: 0 }}
    >
      {ink.node}
    </div>
  );
}

/** 右上角钉住切换（@looseleaf 贴纸）：未钉 hand-point-right，钉住 hand-point-up（FR-05）。
 *  贴纸为离线渲染的确定性静态 SVG，无动画；未钉淡显、hover/钉住常驻 */
function DogEar({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  const [hover, setHover] = useState(false);
  const reduced = useReducedMotion();
  return (
    <motion.button
      type="button"
      tabIndex={-1}
      aria-label={pinned ? "取消钉住（P）" : "钉住（P）"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      // P7 终调：折角翻起手感——hover 微升、按压下翻（纯 transform 零重排）；
      // 减少动态效果时退化为原 opacity 渐显
      whileHover={reduced ? undefined : { scale: 1.12 }}
      whileTap={reduced ? undefined : { scale: 0.9, rotate: -5 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        width: 30,
        height: 30,
        zIndex: 4, // 高于右侧边距把手，点击优先命中贴纸
        cursor: "pointer",
        background: "transparent",
        border: "none",
        padding: 0,
        display: "grid",
        placeItems: "center",
        opacity: pinned || hover ? 1 : 0.45,
        transition: "opacity 150ms ease",
      }}
    >
      <Sticker name={pinned ? "hand-point-up" : "hand-point-right"} size={22} />
    </motion.button>
  );
}

/** 元信息行「【标题】· 副标 · 〔朝代〕作者（译者）」；title 注疏锚定。
 *  可滚动档作为 Overlay 可塌子层，S 档作为流内 MetaBlock 的一部分。 */
function MetaTitleRow({ work, fontSize = 16 }: { work: Work; fontSize?: number }) {
  const { titleSegs, subSegs } = splitTitleAnnotations(work);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "baseline",
        gap: 6,
        whiteSpace: "nowrap",
        overflow: "hidden",
      }}
    >
      <span
        style={{
          fontFamily: "var(--cr-font-reading)",
          fontWeight: 600,
          fontSize,
          color: "var(--cr-ink-primary)",
        }}
      >
        {titleSegs.map((seg, i) =>
          seg.anchor ? (
            <AnnotatedText key={i} single={seg} seedBase={`title|${work.id}|t`} />
          ) : (
            <span key={i}>{seg.text}</span>
          ),
        )}
      </span>
      {work.subtitle && (
        <span style={{ fontFamily: "var(--cr-font-meta)", fontSize: 10.5, color: "var(--cr-ink-secondary)" }}>
          {subSegs.map((seg, i) =>
            seg.anchor ? (
              <AnnotatedText key={i} single={seg} seedBase={`title|${work.id}|s`} />
            ) : (
              <span key={i}>{seg.text}</span>
            ),
          )}
        </span>
      )}
      <span
        style={{
          fontFamily: "var(--cr-font-meta)",
          fontSize: 10.5,
          color: "var(--cr-ink-secondary)",
          marginLeft: "auto",
        }}
      >
        {work.era_or_period ? `〔${work.era_or_period}〕` : ""}
        {work.author}
        {work.translator ? `（${work.translator}）` : ""}
      </span>
    </div>
  );
}

/** 手绘分割线：@looseleaf/squiggle（墨色波浪，DESIGN §6.2）。
 *  进度染色（R1.3）：上层同 seed 同参叠一层朱砂红，按 scrollTop/maxScroll
 *  以 clip-path 自左向右显形；不可滚动（S/M 单屏）时不渲染上层，保持原样 */
function MetaRule({ work, progress = null }: { work: Work; progress?: number | null }) {
  return (
    <div style={{ position: "relative", height: 3 }}>
      <Squiggle
        kind="wavy"
        tone="ink"
        weight="fine"
        seed={`divider|${work.id}`}
        className="h-[3px] opacity-60"
      />
      {progress !== null && (
        <Squiggle
          {...PROGRESS_MARK}
          seed={`divider|${work.id}`}
          className="h-[3px]"
          style={{
            position: "absolute",
            inset: 0,
            clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)`,
          }}
        />
      )}
    </div>
  );
}

/** 元信息区（S 档流内常驻）：标题行 + 手绘分割线 */
const MetaBlock = React.forwardRef<
  HTMLDivElement,
  { work: Work; fontSize?: number; progress?: number | null }
>(
  function MetaBlock({ work, fontSize = 16, progress = null }, ref) {
    return (
      <div ref={ref} style={{ flex: "0 0 auto", paddingBottom: 10, marginBottom: 10 }}>
        <MetaTitleRow work={work} fontSize={fontSize} />
        <div style={{ marginTop: 8 }}>
          <MetaRule work={work} progress={progress} />
        </div>
      </div>
    );
  },
);

/** 正文区：preface（朱砂竖线小序）→ 段落（分阕星标/注疏/小标题）→ postscript（暖纸底块）。
 *  export 仅为渲染单测（reading-structure.test.ts）。 */
export function BodyArea({
  work,
  spec,
  scrollRootRef,
  bodyInnerRef,
  flashIndex = null,
  onFlashEnd,
}: {
  work: Work;
  spec: (typeof TIER_SPEC)[LayoutTier];
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  bodyInnerRef: React.RefObject<HTMLDivElement | null>;
  /** 隔时重开归位高亮的段落索引（R3.2） */
  flashIndex?: number | null;
  /** 归位高亮动画结束回调（R3.2）：清空 flashIndex 以支持同段重播 */
  onFlashEnd?: () => void;
}) {
  const stanzaBreaks = new Set(work.stanza_breaks ?? []);
  const headings = new Set(work.headings ?? []);

  // 联句同行：五言/七言等长偶数段，全档 fit-guard（S 档随 310px 宽自然解锁），
  // 守卫见 lib/typography.ts；段落 span 原样保留，注疏锚定零影响，只是两句并排一行。
  const pairedRows = computePairedRows({
    category: work.category,
    paragraphs: work.paragraphs,
    stanzaBreaks: work.stanza_breaks ?? [],
    fontPx: spec.fontSize,
    usableW: work._computed.target_width_px - spec.padX * 2 - 6,
    headings: work.headings ?? [],
  });
  // 诗类正文居中（DESIGN §3.2）：小序/尾评/清言/故事不在此列
  const center = work.category === "poem";

  const renderPara = (i: number) => (
    <AnnotatedText
      text={work.paragraphs[i]}
      annotations={work.annotations}
      emphases={work.emphases ?? []}
      target="body"
      paragraphIndex={i}
      seedBase={`${work.id}|b${i}`}
    />
  );

  /** 段落宿主属性：data-pi 供归位段测位（R3.2），归位高亮只在目标段上 */
  const paraProps = (pi: number) => ({
    "data-pi": pi,
    // 归位高亮（R3.2）：background-color 呼吸淡出，零 Reflow；
    // 动画结束清空，保证同段落连续重开时 class 重加、CSS 动画重播（否则 React 同值跳过）
    className: flashIndex === pi ? "cr-reopen-flash" : undefined,
    onAnimationEnd:
      flashIndex === pi && onFlashEnd
        ? (e: React.AnimationEvent<HTMLParagraphElement>) => {
            if (e.animationName === "cr-reopen-flash") onFlashEnd();
          }
        : undefined,
  });

  const inner = (
    <div
      ref={bodyInnerRef}
      style={{
        fontFamily: "var(--cr-font-reading)",
        fontSize: spec.fontSize,
        lineHeight: spec.lineHeight,
        color: "var(--cr-ink-primary)",
        userSelect: "text",
        WebkitUserSelect: "text",
        cursor: "text",
      }}
    >
      {work.preface && <PrefaceBlock work={work} />}
      {pairedRows
        ? pairedRows.map(([a, b], ri) => (
            <React.Fragment key={a}>
              <p
                {...paraProps(a)}
                style={{
                  margin: 0,
                  marginTop: ri > 0 && stanzaBreaks.has(a - 1) ? 14 : undefined,
                  textAlign: center ? "center" : undefined,
                }}
              >
                {renderPara(a)}
                {/* 出句/对句间隔 0.75em（inline-block 占位，保基线） */}
                <span aria-hidden="true" style={{ display: "inline-block", width: "0.75em" }} />
                {renderPara(b)}
              </p>
              {stanzaBreaks.has(b) && <StanzaStar seedBase={`${work.id}|star${b}`} />}
            </React.Fragment>
          ))
        : work.paragraphs.map((_, i) => {
            const isHeading = headings.has(i);
            return (
              <React.Fragment key={i}>
                <p
                  {...paraProps(i)}
                  style={{
                    margin: 0,
                    marginTop: isHeading
                      ? i > 0
                        ? 12
                        : undefined
                      : i > 0 && stanzaBreaks.has(i - 1)
                        ? 14
                        : undefined,
                    textAlign: center ? "center" : undefined,
                    fontWeight: isHeading ? 600 : undefined,
                    letterSpacing: isHeading ? "0.02em" : undefined,
                  }}
                >
                  {renderPara(i)}
                </p>
                {isHeading && <HeadingDivider seedBase={`${work.id}|h${i}`} />}
                {stanzaBreaks.has(i) && <StanzaStar seedBase={`${work.id}|star${i}`} />}
              </React.Fragment>
            );
          })}
      {work.postscript && <PostscriptBlock work={work} />}
      {work.source_reference && <SourceReference text={work.source_reference} />}
    </div>
  );

  if (!spec.scroll) return inner;
  return (
    <div
      ref={scrollRootRef}
      style={{ flex: "0 1 auto", minHeight: 0, position: "relative" }}
    >
      <ScrollArea type="scroll" className="h-full">{inner}</ScrollArea>
    </div>
  );
}

/** 题记小序：次级墨色缩进排印 + 左侧 2px 朱砂细竖线（DESIGN §3.2） */
function PrefaceBlock({ work }: { work: Work }) {
  return (
    <div
      style={{
        margin: "0 0 10px",
        padding: "2px 0 2px 10px",
        borderLeft: "2px solid var(--cr-accent-cinnabar)",
        color: "var(--cr-ink-secondary)",
        fontSize: "0.93em",
        lineHeight: 1.6,
      }}
    >
      <AnnotatedText
        text={work.preface ?? ""}
        annotations={work.annotations}
        target="preface"
        paragraphIndex={null}
        seedBase={`${work.id}|pre`}
      />
    </div>
  );
}

/** 尾评/眉批/译本说明：暖纸底块（DESIGN §3.2） */
function PostscriptBlock({ work }: { work: Work }) {
  return (
    <div
      style={{
        marginTop: 12,
        padding: "8px 12px",
        background: "var(--cr-bg-paper-hover)",
        borderRadius: 6,
        color: "var(--cr-ink-secondary)",
        fontSize: "0.9em",
        lineHeight: 1.6,
      }}
    >
      {work.postscript}
    </div>
  );
}

/** 底本信息：卡片正文底部浅墨小字（change add-user-doc-import D6，策展与导入文字共用） */
function SourceReference({ text }: { text: string }) {
  return (
    <div
      style={{
        marginTop: 10,
        color: "var(--cr-ink-muted)",
        fontSize: "0.8em",
        lineHeight: 1.5,
      }}
    >
      底本：{text}
    </div>
  );
}

/** 章内小标题下方分隔线：铅笔灰实笔（语义常量 STRUCTURE_RULE，DESIGN §6.2）。
 *  笔性分层：实笔 = 结构分节，墨波浪 = 作者强调，朱虚线 = 读者批注。 */
function HeadingDivider({ seedBase }: { seedBase: string }) {
  return <Separator variant={STRUCTURE_RULE.variant} seed={seedBase} className="mt-1 mb-1.5" />;
}

/** 分阕朱砂微星标：14px 留白带中心的手绘小星（cundu-stanza-star） */
function StanzaStar({ seedBase }: { seedBase: string }) {
  const { hostRef, hostProps, node } = useInk({
    recipe: stanzaStarRecipe,
    params: {},
    seed: seedBase,
    pad: 3,
  });
  return (
    <div
      aria-hidden="true"
      ref={hostRef}
      {...hostProps}
      className="isolate"
      style={{ position: "relative", height: 14 }}
    >
      {node}
    </div>
  );
}
