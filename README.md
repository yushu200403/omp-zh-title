# omp-zh-title

零侵入 `oh-my-pi` 插件：在 AI 自动总结会话标题时微调提示词，追加一句**使用简体中文输出标题**的要求。

- **官方钩子实现**：仅监听 `before_provider_request`，不修改 `omp.exe` 或任何核心逻辑。
- **零副作用**：仅命中包含 `<title-request>...</title-request>`（默认 `fork` 模式）或 `You are a title function for a coding agent.`（`title-system`）的请求；主对话请求与提示缓存完全不受影响。
- **保留卡片格式**：保留 Nerd Font/Emoji 图标与 1–6 位 ASCII 大写短码（`code`），仅要求标题正文为简体中文。
- **全协议兼容**：支持 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses API / Codex、Google Gemini / Vertex 请求体结构。

## 安装

```powershell
omp plugin link C:\Users\yushu\Documents\FullRepo\omp-zh-title
```

## 控制指令

- `/zh-title` 或 `/zh-title status`：查看状态与本次会话注入次数
- `/zh-title on`：开启中文标题提示词（持久化至 `~/.omp/zh-title.json`）
- `/zh-title off`：关闭，恢复原版英文标题总结
