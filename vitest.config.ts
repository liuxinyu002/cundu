import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // 与 vite.config.ts 保持一致：@looseleaf 源码与自有组件的 @/ 别名
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
    },
  },
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/._*", "**/.git/**"],
  },
});
