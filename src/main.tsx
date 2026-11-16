import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import LibraryApp from "./library/LibraryApp";
import { devFlags } from "./config/dev";
import { useReaderMachine } from "./stores/useReaderMachine";
import "./index.css";

// 双窗口路由（Phase 6）：藏书册二级窗口经 ?view=library 注入目标 Tab；
// 主微窗无 query，走原 App（NSPanel 状态机）。
const isLibraryWindow = new URLSearchParams(window.location.search).get("view") === "library";

if (isLibraryWindow) {
  window.addEventListener("error", (e) => console.error("[library-boot] error:", e.message));
  window.addEventListener("unhandledrejection", (e) =>
    console.error("[library-boot] rejection:", String(e.reason)),
  );
}

// 开发辅助：自动展开/收起循环（仅 Vite dev 生效；生产构建 tree-shake 移除）
if (import.meta.env.DEV && devFlags.autoExpandLoop) {
  setInterval(() => {
    const { phase, expand, collapse } = useReaderMachine.getState();
    if (phase === "IDLE_DOT") expand();
    else if (phase === "EXPANDED") collapse();
  }, devFlags.autoExpandIntervalMs);
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{isLibraryWindow ? <LibraryApp /> : <App />}</React.StrictMode>,
);
