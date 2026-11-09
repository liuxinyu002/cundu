/*
 * scripts/lib/compute.ts — 编译期预计算（DATA.md §1 排印确定性）
 * char_count → layout_tier → target_width_px；content_hash 为升级迁移的比对键。
 */
import { createHash } from "node:crypto";
import type { WorkCorpus } from "./schema";

/** 排印调参（2026-11-09 决议：字号 16/16/16，宽度同步加大保证诗类零折行）：
 *  S 310（可用 264 ≥ 七绝联句 256）；M 376（可用 326 ≥ 水调歌头 20 字行 320）；
 *  L 400（散文流排无行宽约束，窗口包络 440 容纳） */
export const TIER_WIDTH = { S: 310, M: 376, L: 400 } as const;
export type LayoutTier = keyof typeof TIER_WIDTH;

/** 非空白字符数（含标点），统计范围：preface + paragraphs + postscript */
export function charCount(w: {
  preface: string | null;
  paragraphs: string[];
  postscript: string | null;
}): number {
  const all = [...w.paragraphs, w.preface ?? "", w.postscript ?? ""].join("");
  return [...all.replace(/\s/g, "")].length;
}

/** 档位判据（ROADMAP §1）：<60 → S，60–300 → M，>300 → L */
export function layoutTier(count: number): LayoutTier {
  if (count < 60) return "S";
  if (count <= 300) return "M";
  return "L";
}

/** 阅读时长：约 350 字/分钟，S/M 记 1 分钟，封顶 15 */
export function readMinutes(count: number): number {
  return Math.max(1, Math.min(15, Math.ceil(count / 350)));
}

/** content_hash：title+author+paragraphs 规范化哈希（8 位 hex） */
export function contentHash(w: { title: string; author: string; paragraphs: string[] }): string {
  const norm = JSON.stringify([w.title, w.author, w.paragraphs]);
  return createHash("sha256").update(norm, "utf8").digest("hex").slice(0, 8);
}

/** 全库汇总 hash：works 升级迁移的触发依据（Rust 侧按 id+content_hash 重算比对） */
export function corpusHash(works: { id: string; _computed: { content_hash: string } }[]): string {
  const joined = works
    .map((w) => `${w.id}:${w._computed.content_hash}`)
    .sort()
    .join("\n");
  return createHash("sha256").update(joined, "utf8").digest("hex").slice(0, 16);
}

export function computeAll(w: WorkCorpus) {
  const count = charCount(w);
  const tier = layoutTier(count);
  return {
    char_count: count,
    layout_tier: tier,
    target_width_px: TIER_WIDTH[tier],
    content_hash: contentHash(w),
  };
}
