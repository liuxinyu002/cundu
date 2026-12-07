# 寸读 · Cundu

<p align="center">
  <img src="docs/images/cundu.svg" alt="寸读 logo" width="120" />
</p>

**驻留在桌面边缘的轻量文学阅读伴侣。** 平时收敛为一颗 10px 的手绘墨点，悬停 180ms 后展开一篇完整的古诗、散文或短故事，移开即收起——为编译等待、切任务间隙等 1–10 分钟的碎片时间而设计。零抢焦、本地优先。

## 演示

![寸读演示](docs/images/cundu-demo.gif)

## 自存文字：导入网页与文档

![自存文字导入演示](docs/images/cundu-import-demo.gif)

除内置语料外，可以把任意网页文章、博客或本地文档剪藏为带注疏的自存文字（仅存本地、不进每日推荐）：

1. **生成导入 JSON** —— 用仓库自带的 [`cundu-import` skill](.claude/skills/cundu-import/SKILL.md)（配合 Claude 使用）：给它 URL、文档路径或直接粘贴正文，产出带注疏气泡、小序、尾评、底本信息的 JSON 到 `~/Documents/藏书册导入/`。
2. **导入 App** —— 打开「我的」合集 → 点「导入」→ 选中 JSON 文件（可多选），即可在桌面墨点中阅读。

## 下载

- **macOS（Apple Silicon / Intel，Universal）**：[cundu_universal.dmg](https://github.com/liuxinyu002/cundu/releases/download/latest/cundu_universal.dmg)（每次 push 到 main 由 CI 自动编译，链接永久有效）
- 历史版本见 [Releases](https://github.com/liuxinyu002/cundu/releases)

### 安装与首次启动

1. 下载 DMG，打开并将 **cundu** 拖入「应用程序」。
2. 应用为 ad-hoc 签名、未公证，首次打开若提示「无法验证开发者」：
   - 在「应用程序」中**右键 cundu → 打开 → 打开**；或
   - 「系统设置 → 隐私与安全性」底部点「仍要打开」。
3. 启动后桌面右缘出现墨点，鼠标移上去即可阅读。
