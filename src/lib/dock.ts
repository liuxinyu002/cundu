/*
 * 停靠几何（Phase 4，FR-01 左右镜像）：微点可停靠左/右边缘，
 * 全部矩形以「窗口相对逻辑坐标（左上原点）」表达，与 Rust set_region 同一坐标系。
 * 常量原位于 stores/useReaderMachine（Phase 1）——镜像化后上移至此供多组件共用，
 * useReaderMachine 继续转出以维持既有 import 路径。
 */

import type { Work } from "../types/work";

export type Edge = "left" | "right";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 包络尺寸（窗口相对，CSS px）；2026-11-09 排印调参 420→440（与 panel.rs/tauri.conf 同步） */
export const ENVELOPE = { width: 440, height: 480 };
/** 离场安全缓冲带 */
export const BUFFER_PX = 16;

/** IDLE 态可交互热区：停靠缘 20×44（视觉微点居中） */
export function hotzoneRect(edge: Edge): Rect {
  return {
    x: edge === "left" ? 0 : ENVELOPE.width - 20,
    y: ENVELOPE.height / 2 - 22,
    width: 20,
    height: 44,
  };
}

/** 卡片停靠 X：右缘时卡片右对齐缓冲带内侧，左缘镜像 */
export function cardX(edge: Edge, cardW: number): number {
  return edge === "left" ? BUFFER_PX : ENVELOPE.width - BUFFER_PX - cardW;
}

function inflate(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + by * 2,
    height: rect.height + by * 2,
  };
}

function clampToEnvelope(rect: Rect): Rect {
  const x = Math.max(0, Math.min(rect.x, ENVELOPE.width - 1));
  const y = Math.max(0, rect.y);
  const width = Math.min(rect.width, ENVELOPE.width - x);
  const height = Math.min(rect.height, ENVELOPE.height - y);
  return { x, y, width, height };
}

/** 展开动画前预估卡片区域（渲染后由 ReadingCard 实测覆盖），
 * 已含 16px 缓冲带并钳制进包络（与 Phase 1 estimateCardRect 行为一致） */
export function estimateCardRect(work: Work, edge: Edge): Rect {
  const lines = work.paragraphs.length;
  const estH = Math.min(
    440,
    Math.max(140, lines * 26 + 24 /* meta */ + 32 /* padding */),
  );
  const cardW = work._computed.target_width_px;
  const card: Rect = {
    x: cardX(edge, cardW),
    y: ENVELOPE.height / 2 - estH / 2,
    width: cardW,
    height: estH,
  };
  return clampToEnvelope(inflate(card, BUFFER_PX));
}

/** 队尾结束语页的预估卡片（固定小卡；与作品预估一致经 inflate+clamp ——
 * 否则裸矩形边缘盖不住微点，展开即被判 exit、闪现即收） */
export function endCardRect(edge: Edge): Rect {
  return clampToEnvelope(
    inflate(
      {
        x: cardX(edge, 240),
        y: ENVELOPE.height / 2 - 70,
        width: 240,
        height: 110,
      },
      BUFFER_PX,
    ),
  );
}
