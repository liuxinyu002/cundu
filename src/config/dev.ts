/*
 * 开发辅助开关 —— 仅 Vite dev 环境读取：
 * `import.meta.env.DEV` 在 `pnpm tauri dev` 下为 true，`pnpm build` 产物中为 false，
 * 下述逻辑连同本模块在生产包中被 tree-shake，零运行时开销。
 * 修改本文件即时热更新，无需重编译 Rust。
 */
export const devFlags = {
  /** 自动展开/收起循环：肉眼验证状态机与视觉，无需真实鼠标交互 */
  autoExpandLoop: false,
  autoExpandIntervalMs: 3000,
  /** 常显热区：红框 = Rust 裁决域（含 16px 离场缓冲），蓝框 = 内缩缓冲后的推算视觉卡片。
   *  对照贴纸/把手等控件位置，排查「鼠标在浮窗内却 exit 收卡」的贴缘误判 */
  showHotzoneRect: false,
};
