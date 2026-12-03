/*
 * Cundu 文本标记语义常量（DESIGN §6.2 笔性分层）。
 *
 * 调用点只准写语义（structure / emphasis / annotation / progress），笔名与颜色不暴露：
 *   - 结构分节 = 铅笔灰实笔（@looseleaf/separator，variant="pencil"）
 *   - 作者强调 = 墨色波浪（@looseleaf/underline，tone="ink"）
 *   - 阅读进度 = 朱砂红波浪（已读段染色，红线即 --ll-red → --cr-accent-cinnabar）
 *   - 读者批注 = 自研朱砂虚线（cundu annotUnderlineRecipe，不经过 looseleaf tone）
 *
 * 这张表是「规定的颜色/组件」唯一事实来源；ink-guard 断言业务代码不裸写
 * looseleaf 的 blue/red/green/orange/marker/pencil tone。
 */

export type TextMarkKind = "structure" | "emphasis";

/** 行内强调：墨色波浪下划线 */
export const EMPHASIS_MARK = {
  kind: "wavy",
  tone: "ink",
  weight: "fine",
} as const;

/** 结构分节：铅笔灰实笔细线 */
export const STRUCTURE_RULE = {
  variant: "pencil",
} as const;

/** 阅读进度：朱砂红波浪（已读段染色，R1.3） */
export const PROGRESS_MARK = {
  kind: "wavy",
  tone: "red",
  weight: "fine",
} as const;
