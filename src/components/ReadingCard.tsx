/*
 * ReadingCard — Phase 2：数据经 IPC 接入，宽度按 _computed.target_width_px 三档自适应；
 * Tier L 长文以 maxHeight + 内部滚动兜底（正式 3px 隐形滚动条与三档排印在 Phase 3）。
 * - 展开动画前锁定行宽：动画只动 clip-path（reveal）与 scaleX（收起），零 Reflow
 * - 正文淡入 140ms，延迟 60ms（DESIGN §2.2）
 * - 注疏气泡 / preface / postscript 渲染留待 Phase 3（stanza_breaks 留白已生效）
 */
import { useLayoutEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useLibrary } from "../stores/useLibrary";
import { useReaderMachine, BUFFER_PX } from "../stores/useReaderMachine";
import type { Work } from "../types/work";

/** 队尾结束语（queueIndex === works.length） */
function EndOfQueueCard({ cardRef }: { cardRef: React.RefObject<HTMLDivElement | null> }) {
  return (
    <motion.div
      key="__end__"
      ref={cardRef}
      initial={{ clipPath: "inset(0 100% 0 0 round 10px)" }}
      animate={{
        clipPath: "inset(0 0% 0 0 round 10px)",
        transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
      }}
      exit={{
        scaleX: 0,
        opacity: 0,
        transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] },
      }}
      style={{
        transformOrigin: "right center",
        width: 240,
        background: "var(--cr-bg-paper)",
        borderRadius: "var(--cr-radius-card)",
        boxShadow: "var(--cr-shadow-card)",
        padding: "20px 24px",
        color: "var(--cr-ink-muted)",
        fontFamily: "var(--cr-font-reading)",
        fontSize: 13,
        lineHeight: 1.7,
        textAlign: "center",
      }}
    >
      <p style={{ margin: 0 }}>今日五篇已毕。</p>
      <p style={{ margin: "6px 0 0", fontSize: 11.5 }}>
        按 ← 回看，明日晨间再来。
      </p>
    </motion.div>
  );
}

export function ReadingCard() {
  const phase = useReaderMachine((s) => s.phase);
  const refreshCardRect = useReaderMachine((s) => s.refreshCardRect);
  const queueIndex = useReaderMachine((s) => s.queueIndex);
  const works = useLibrary((s) => s.works);
  const work = works[queueIndex];
  const isEnd = queueIndex >= works.length;
  const cardRef = useRef<HTMLDivElement>(null);

  const visible = phase === "EXPANDED" || phase === "GRACE_EXIT";

  useLayoutEffect(() => {
    if (phase !== "EXPANDED" && phase !== "GRACE_EXIT") return;
    const el = cardRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    refreshCardRect({ x: r.x, y: r.y, width: r.width, height: r.height });
  }, [phase, work?.id, isEnd, refreshCardRect]);

  return (
    <div
      style={{
        position: "absolute",
        right: BUFFER_PX,
        top: "50%",
        transform: "translateY(-50%)",
        pointerEvents: "none",
      }}
    >
      <AnimatePresence>
        {visible &&
          (isEnd ? (
            <EndOfQueueCard cardRef={cardRef} />
          ) : work ? (
            <WorkCard key={work.id} cardRef={cardRef} work={work} />
          ) : null)}
      </AnimatePresence>
    </div>
  );
}

function WorkCard({
  work,
  cardRef,
}: {
  work: Work;
  cardRef: React.RefObject<HTMLDivElement | null>;
}) {
  const cardW = work._computed.target_width_px;
  const stanzaBreaks = new Set(work.stanza_breaks ?? []);

  return (
    <motion.div
      ref={cardRef}
      initial={{ clipPath: "inset(0 100% 0 0 round 10px)" }}
      animate={{
        clipPath: "inset(0 0% 0 0 round 10px)",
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
        padding: "16px 22px",
        maxHeight: 440,
        overflowY: "auto",
      }}
    >
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.06, duration: 0.14, ease: "easeOut" }}
      >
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
      </motion.div>
    </motion.div>
  );
}
