/*
 * 寸读自定义墨迹 recipes（ROADMAP P3「基于入库的 lib/ink 引擎编写自定义 recipes」）。
 * 全部 recipe 遵循 DESIGN §6.1：
 *  - 确定性：同 seed 同尺寸输出逐字节一致（快照单测 ink-snapshots.test.ts）；
 *  - 零噪点：不用 grain 贴图/滤镜，仅手绘描边与纯色 wash；
 *  - 主线不透明度 0.55（DESIGN §5 --ll-ink-opacity）：ink 系笔 pen.alpha≈0.92，
 *    stroke opts.alpha 补偿 0.55/0.92≈0.6 → 净不透明度 0.55。
 * 主墨线/副笔触线宽由 tokens.css 守护块 --ll-stroke-fine:1.56 全局调校
 * （engine width knob = 1.56/1.7 → 主 1.56px / 副 1.06px）。
 * Calm 模式（ctx.calm）：隐藏副笔触、线宽由主题 [data-density="calm"] 收敛。
 */
import { box, line, star } from "@/lib/ink/shapes";
import { defineRecipe } from "@/lib/ink/recipes";

/** DESIGN §5 主线不透明度（--ll-ink-opacity 调校值的 recipe 内常量） */
const MAIN_INK_ALPHA = 0.6; // × pen.alpha 0.92 ≈ 0.55

/** 卡片双轨外框：主墨线 + 轻微错位的副笔触；pinned 时副笔触转朱砂 */
export interface CardFrameParams {
  pinned?: boolean;
}

export const cardFrameRecipe = defineRecipe<CardFrameParams>({
  id: "cundu-card-frame",
  kind: "card-frame",
  layers: ["rest"],
  pad: 8,
  draw(ink, { w, h }, p, ctx) {
    const r = ink.next("frame");
    const rr = Math.min(10, Math.min(w, h) * 0.08);
    // 双轨偏移量：随尺寸微调，保持手工错位感（确定性 rng）
    const off = ctx.calm ? 0 : r.range(0.7, 1.1);
    ink.layer("rest", () => {
      // 主墨轨
      ink.group({ opacity: MAIN_INK_ALPHA }, () => {
        box(ink, 0.4, 0.4, w - 0.8, h - 0.8, {
          pen: "ink",
          corner: rr,
          opts: { width: 1, alpha: 1 },
        });
      });
      if (!ctx.calm) {
        // 副笔触：错位轻描；钉住态转朱砂（DESIGN §6.1 原则 3）
        ink.group(
          { opacity: p.pinned ? 0.62 : 0.4 },
          () => {
            box(ink, off, off * 0.6, w - 0.8 - off, h - 0.8 - off, {
              pen: p.pinned ? "redfelt.fine" : "ink.fine",
              corner: rr,
              loose: 0.8,
              opts: { width: 1, alpha: p.pinned ? 0.9 : 0.75 },
            });
          },
        );
      }
    });
  },
});

/** 右上折角（Dog-Ear，24×24）：pinned 时纸角翻起染朱砂 */
export interface DogEarParams {
  pinned?: boolean;
}

export const dogEarRecipe = defineRecipe<DogEarParams>({
  id: "cundu-dog-ear",
  kind: "dog-ear",
  layers: ["rest"],
  pad: 4,
  draw(ink, { w, h }, p) {
    const r = ink.next("dogear");
    ink.layer("rest", () => {
      if (p.pinned) {
        // 翻起态：实心朱砂三角 + 折痕线
        ink.poly("wash", [[0.5, 1], [w - 1, h - 1], [0.5, h - 1]], "red", 0.16);
        line(ink, w - 1.2, 1.2, 1.4, h - 1.2, {
          pen: "redfelt",
          opts: { width: 1.05, end: "flick", wobble: 0.3 },
        });
        line(ink, 1.2, h - 1.4, 1.2, 1.2, {
          pen: "redfelt.fine",
          opts: { width: 1, start: "soft", wobble: 0.4 },
        });
      } else {
        // 未钉：隐形折角只留极淡折痕（hover 由 P4 接入）
        line(ink, w - 1, 1.4, 1.6, h - 1.2, {
          pen: "pencil.fine",
          opts: { width: 0.85, alpha: 0.5, start: "soft", end: "soft" },
        });
      }
      r.gauss(0, 0.2); // 保持 rng 消费稳定（同 seed 同输出）
    });
  },
});

/** 元信息下手绘分割线：一条带弧度的手绘细墨线 */
export const metaDividerRecipe = defineRecipe({
  id: "cundu-meta-divider",
  kind: "meta-divider",
  layers: ["rest"],
  pad: 3,
  draw(ink, { w }) {
    const r = ink.next("divider");
    const bow = r.range(0.5, 1.2);
    ink.layer("rest", () => {
      ink.group({ opacity: MAIN_INK_ALPHA }, () => {
        ink.stroke(
          [
            [1, 1.5 + r.gauss(0, 0.2)],
            [w * 0.5, 1.5 - bow],
            [w - 1, 1.5 + r.gauss(0, 0.2)],
          ],
          "ink.fine",
          { width: 1, start: "soft", end: "soft", wobble: 0.35 },
        );
      });
    });
  },
});

/** 注疏虚线下划线：朱砂手绘短划段（DESIGN §3.2 虚线/微波浪）。
 * 画在 span box 底部（y ≈ h-2.5）：inline span 的 offsetHeight ≈ 字体 em 框，
 * 字形基线在 ~0.8h 处，底部才是字下位置（y=2 会飘到字上方，实测教训）。 */
export const annotUnderlineRecipe = defineRecipe({
  id: "cundu-annot-underline",
  kind: "annot-underline",
  layers: ["rest"],
  pad: 3,
  draw(ink, { w, h }) {
    const r = ink.next("annot");
    ink.layer("rest", () => {
      const y = h - 2.5;
      const dash = r.range(3.2, 4.2);
      const gap = r.range(2.2, 3.0);
      let x = 0.6;
      while (x < w - 1) {
        const len = Math.min(dash * r.range(0.85, 1.15), w - 1 - x);
        if (len < 1) break;
        line(ink, x, y + r.gauss(0, 0.25), x + len, y + r.gauss(0, 0.25), {
          pen: "redfelt.fine",
          opts: { width: 0.95, alpha: 0.8, start: "soft", end: "soft", wobble: 0.5 },
        });
        x += len + gap;
      }
    });
  },
});

/** 分阕朱砂微星标（stanza_breaks，14px 留白带中心的小五角星） */
export const stanzaStarRecipe = defineRecipe({
  id: "cundu-stanza-star",
  kind: "stanza-star",
  layers: ["rest"],
  pad: 3,
  draw(ink, { w, h }) {
    ink.layer("rest", () => {
      star(ink, w / 2, h / 2, Math.min(3.4, h / 2 - 1), {
        pen: "redfelt",
        opts: { width: 0.85, alpha: 0.85 },
      });
    });
  },
});

/** 「藏書」印章：朱砂手绘方框 + 竖排二字，盖印斜置 */
export const sealStampRecipe = defineRecipe({
  id: "cundu-seal-stamp",
  kind: "seal-stamp",
  layers: ["rest"],
  pad: 4,
  draw(ink, { w, h }) {
    const r = ink.next("seal");
    const rot = r.range(-3.5, 3.5);
    ink.layer("rest", () => {
      ink.group(
        {
          opacity: 0.88,
          transform: `rotate(${rot.toFixed(2)} ${(w / 2).toFixed(1)} ${(h / 2).toFixed(1)})`,
        },
        () => {
          box(ink, 1.2, 1.2, w - 2.4, h - 2.4, {
            pen: "redfelt",
            corner: 2.2,
            opts: { width: 1.15, alpha: 0.9 },
          });
          // 竖排两字（右→左，传统印章读序）
          const fs = Math.min(h * 0.4, w * 0.42);
          ink.text(w * 0.71, h * 0.33 + fs * 0.36, "藏", { size: fs, fill: "red" });
          ink.text(w * 0.29, h * 0.33 + fs * 0.36, "書", { size: fs, fill: "red" });
        },
      );
    });
  },
});

/** 注疏气泡内框：深墨底上的手绘浅暖纸细框（DESIGN §6.2 opacity 0.28） */
export const bubbleFrameRecipe = defineRecipe({
  id: "cundu-bubble-frame",
  kind: "bubble-frame",
  layers: ["rest"],
  pad: 3,
  draw(ink, { w, h }) {
    ink.layer("rest", () => {
      box(ink, 1.6, 1.6, w - 3.2, h - 3.2, {
        corner: 5,
        loose: 0.55,
        opts: { color: "paper", alpha: 0.28, width: 0.8, simple: true, start: "soft", end: "soft" },
      });
    });
  },
});

/* 供 Determinism 快照测试枚举 */
export const CUNDU_RECIPES = {
  cardFrameRecipe,
  dogEarRecipe,
  metaDividerRecipe,
  annotUnderlineRecipe,
  stanzaStarRecipe,
  sealStampRecipe,
  bubbleFrameRecipe,
} as const;
