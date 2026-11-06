import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { devFlags } from "./config/dev";
import { useReaderMachine } from "./stores/useReaderMachine";
import "./index.css";

// 开发辅助：自动展开/收起循环（仅 Vite dev 生效；生产构建 tree-shake 移除）
if (import.meta.env.DEV && devFlags.autoExpandLoop) {
  setInterval(() => {
    const { phase, expand, collapse } = useReaderMachine.getState();
    if (phase === "IDLE_DOT") expand();
    else if (phase === "EXPANDED") collapse();
  }, devFlags.autoExpandIntervalMs);
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
