/*
 * ReadingCard — Phase 1 基础版：静态 Tier M（340px）排版。
 * - 展开动画前锁定行宽：动画只动 clip-path（reveal）与 scaleX（收起），零 Reflow
 * - 正文淡入 140ms，延迟 60ms（DESIGN §2.2）
 * - 注疏气泡 / preface / postscript / 分阕星标渲染留待 Phase 3
 */
import { useLayoutEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { seedQueue } from "../data/seed";
import { useReaderMachine, BUFFER_PX } from "../stores/useReaderMachine";

export const CARD_WIDTH = 340;

export function ReadingCard() {
  const phase = useReaderMachine((s) => s.phase);
  const refreshCardRect = useReaderMachine((s) => s.refreshCardRect);
  const queueIndex = useReaderMachine((s) => s.queueIndex);
  const work = seedQueue[queueIndex];
  const cardRef = useRef<HTMLDivElement>(null);

  const visible = phase === "EXPANDED" || phase === "GRACE_EXIT";

  useLayoutEffect(() => {
    if (phase !== "EXPANDED" && phase !== "GRACE_EXIT") return;
    const el = cardRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    refreshCardRect({ x: r.x, y: r.y, width: r.width, height: r.height });
  }, [phase, work.id, refreshCardRect]);

  const stanzaBreaks = new Set(work.stanza_breaks ?? []);

  return (
    <div
      style={{
        position: "absolute",
        right: BUFFER_PX,
        top: "50%",
        transform: "translateY(-50%)",
        width: CARD_WIDTH,
        pointerEvents: "none",
      }}
    >
      <AnimatePresence>
        {visible && (
          <motion.div
            key={work.id}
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
              background: "var(--cr-bg-paper)",
              borderRadius: "var(--cr-radius-card)",
              boxShadow: "var(--cr-shadow-card)",
              padding: "16px 22px",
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

              {/* 正文（Phase 1：一句一行，无注疏交互） */}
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
                      marginTop:
                        i > 0 && stanzaBreaks.has(i - 1) ? 14 : undefined,
                    }}
                  >
                    {p}
                  </p>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
