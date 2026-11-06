/*
 * ReadingCard — Phase 2：数据经 IPC 接入，宽度按 _computed.target_width_px 三档自适应；
 * Tier L 长文以 maxHeight + 内部滚动兜底（正式 3px 隐形滚动条与三档排印在 Phase 3）。
 *
 * 架构（2026-11-06 定稿）：卡片壳在一次展开会话内持久存在（AnimatePresence 的
 * child 是常量 key，不随 work.id 变化）。切篇 = 内容换页（key 化内容块淡入 140ms），
 * 壳不退出不重挂。揭示动画（clip-path）只在展开时播、坍缩动画（scaleX）只在收起时播
 * ——此前按 work.id 换 key，每次切篇都触发退场+重新揭示（视觉上「浮窗被关闭」），
 * 且退场卡的共享 ref/实测矩形竞态需要多重防御；单一持久壳从结构上消除这些路径。
 * 区域实测：壳私有 ref，useLayoutEffect（依赖 work.id/isEnd）+ 动画完成回调自测自推。
 */
import { useLayoutEffect, useRef } from "react";
import { AnimatePresence, motion, usePresence } from "motion/react";
import { useLibrary } from "../stores/useLibrary";
import { useReaderMachine, BUFFER_PX } from "../stores/useReaderMachine";
import type { Work } from "../types/work";

export function ReadingCard() {
  const phase = useReaderMachine((s) => s.phase);
  const queueIndex = useReaderMachine((s) => s.queueIndex);
  const works = useLibrary((s) => s.works);
  const work = works[queueIndex];
  const isEnd = queueIndex >= works.length;

  const visible = phase === "EXPANDED" || phase === "GRACE_EXIT";

  return (
    <div
      style={{
        position: "absolute",
        right: BUFFER_PX,
        top: "50%",
        transform: "translateY(-50%)",
        // 不设 pointerEvents:none：滚轮滚动长文需要 DOM 接收事件（P1 的纯展示
        // 遗留已不适用）；悬停/点击成键走窗口层与 Rust 全局监听，不受影响
      }}
    >
      <AnimatePresence>
        {visible && <QueueCard key="queue" work={work} isEnd={isEnd} />}
      </AnimatePresence>
    </div>
  );
}

/** 每日队列卡片：展开期间持久的壳，切篇只换内容 */
function QueueCard({ work, isEnd }: { work: Work | undefined; isEnd: boolean }) {
  const [isPresent] = usePresence();
  const ref = useRef<HTMLDivElement>(null);
  const refreshCardRect = useReaderMachine((s) => s.refreshCardRect);

  // 自测自推（仅在场；切换/复活后动画完成时重测覆盖过渡值）
  const measure = () => {
    if (!isPresent) return;
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    refreshCardRect({ x: r.x, y: r.y, width: r.width, height: r.height });
  };
  useLayoutEffect(measure, [isPresent, work?.id, isEnd, refreshCardRect]);

  const cardW = isEnd ? 240 : (work?._computed.target_width_px ?? 340);
  const contentKey = isEnd ? "__end__" : (work?.id ?? "__none__");
  const stanzaBreaks = new Set(work?.stanza_breaks ?? []);

  return (
    <motion.div
      ref={ref}
      onAnimationComplete={measure}
      /* opacity:1 必须显式声明 —— 复活（快速移出又移回，退场动画中途
         presence 翻回 true）时 exit 已把 opacity 归零，animate 目标若不含
         opacity 则永远不会拉回 1，卡片隐形（2026-11-06 trace 实证） */
      initial={{ clipPath: "inset(0 100% 0 0 round 10px)", scaleX: 1, opacity: 1 }}
      animate={{
        clipPath: "inset(0 0% 0 0 round 10px)",
        scaleX: 1,
        opacity: 1,
        transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
      }}
      exit={{
        scaleX: 0,
        opacity: 0,
        transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] },
      }}
      style={{
        transformOrigin: "right center",
        width: cardW,
        background: "var(--cr-bg-paper)",
        borderRadius: "var(--cr-radius-card)",
        boxShadow: "var(--cr-shadow-card)",
        padding: isEnd ? "20px 24px" : "16px 22px",
        maxHeight: 440,
        overflowY: "auto",
      }}
      className="cr-card-scroll"
    >
      {/* 内容换页：key 随篇目变化，新内容淡入；壳与揭示动画不受影响 */}
      <motion.div
        key={contentKey}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.06, duration: 0.14, ease: "easeOut" }}
        style={
          isEnd
            ? {
                color: "var(--cr-ink-muted)",
                fontFamily: "var(--cr-font-reading)",
                fontSize: 13,
                lineHeight: 1.7,
                textAlign: "center",
              }
            : undefined
        }
      >
        {isEnd ? (
          <>
            <p style={{ margin: 0 }}>今日五篇已毕。</p>
            <p style={{ margin: "6px 0 0", fontSize: 11.5 }}>
              按 ← 回看，明日晨间再来。
            </p>
          </>
        ) : work ? (
          <>
            {/* 紧凑元信息行 */}
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 6,
                paddingBottom: 10,
                marginBottom: 10,
                borderBottom: "1px solid rgba(35, 31, 32, 0.08)",
                whiteSpace: "nowrap",
                overflow: "hidden",
              }}
            >
              <span
                style={{
                  fontFamily: "var(--cr-font-reading)",
                  fontWeight: 600,
                  fontSize: 15,
                  color: "var(--cr-ink-primary)",
                }}
              >
                {work.title}
              </span>
              {work.subtitle && (
                <span
                  style={{
                    fontFamily: "var(--cr-font-meta)",
                    fontSize: 10.5,
                    color: "var(--cr-ink-secondary)",
                  }}
                >
                  {work.subtitle}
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
              </span>
            </div>

            {/* 正文（一句一行；注疏交互 P3） */}
            <div
              style={{
                fontFamily: "var(--cr-font-reading)",
                fontSize: 14.5,
                lineHeight: 1.58,
                color: "var(--cr-ink-primary)",
                userSelect: "text",
                WebkitUserSelect: "text",
                cursor: "text",
              }}
            >
              {work.paragraphs.map((p, i) => (
                <p
                  key={i}
                  style={{
                    margin: 0,
                    marginTop: i > 0 && stanzaBreaks.has(i - 1) ? 14 : undefined,
                  }}
                >
                  {p}
                </p>
              ))}
            </div>
          </>
        ) : null}
      </motion.div>
    </motion.div>
  );
}
