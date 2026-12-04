# Fast-live-Translate

基于 **Gemini Live API** 的 Windows 桌面端实时同声传译与悬浮字幕工具。支持按系统输出或指定进程捕获音频，结合后台 Google Search 联网核验专有名词与热梗，并动态热更新术语表，适用于外语直播、视频观看与跨语言会议等场景。

## 核心特性

- **双模式音频采集**：支持系统默认输出回环（`system_loopback`，基于 `pyaudiowpatch`）以及按目标窗口/进程捕获（`process_loopback`，配合可选 `.NET 8.0` 原生采集程序），自动重采样为 16kHz 单声道 PCM 按 100ms 低延迟推流。
- **实时流式同传**：接入 `google-genai` Gemini Live API，支持输入/输出双路转录、滑动窗口上下文压缩、断线会话恢复与 1.2 秒静音自动定稿。
- **动态术语核验与主题感知**：后台定期批量分析定稿字幕，调用研究模型结合 Google Search 自动识别讨论主题、核验主播昵称/游戏角色/网络热梗等专有名词，并在开启自动同步时平滑重载实时翻译会话。
- **双窗口桌面体验**：
  - **主控制面板（Control Window）**：一站式管理音源选择、语言与模型参数、会话启停、自定义术语表（导入/开关/增删词条）与本地转录历史。
  - **置顶悬浮字幕窗（Overlay Window）**：半透明置顶显示，支持自由拖拽与缩放、双语/单语切换、透明度/字号/最大行数调节、鼠标穿透（Click-through）及历史字幕回看。
- **开箱即用与自动托管**：提供 Windows 一键初始化与启动脚本（`start.ps1` / `start.bat`），Electron 启动时会自动检测并拉起本地 Python 后端服务。

## 系统架构

```mermaid
flowchart LR
    A["Windows 音频源\n(系统回环 / 目标进程)"] --> B["音频采集与重采样\n(16kHz Mono PCM, 100ms 帧)"]
    B --> C["Gemini Live 实时同传\n(live_translator.py)"]
    C --> D["FastAPI + WebSocket\n(127.0.0.1:18765)"]
    D --> E["Electron + React 桌面端\n(主控面板 & 悬浮字幕窗)"]
    C -->|定稿字幕| F["本地转录存储\n(transcripts/)"]
    C -->|定时批量入队| G["后台术语核验\n(term_researcher.py + Google Search)"]
    G --> H["动态术语表\n(glossaries/)"]
    H -->|自动热重载提示词| C
```

## 技术栈

| 模块 | 主要技术 |
| --- | --- |
| **后端服务** | Python >= 3.13, FastAPI, Uvicorn, WebSockets, Pydantic v2, NumPy |
| **AI 能力** | `google-genai` (Gemini Live API + 搜索研究模型), `TRANSLATOR.md` 提示词模板 |
| **Windows 音频** | `pyaudiowpatch`, `pywin32`, `comtypes`, `psutil`（可选 `.NET 8.0` `ProcessAudioCapture.exe`） |
| **桌面前端** | Electron 35, React 19, TypeScript 5.7, Vite 6, `pnpm`, `electron-builder` |
| **测试工具** | `pytest`, `pytest-asyncio`, `httpx`（后端）；`vitest`, `jsdom`（前端） |

## 支持语言

- **源语言**：`auto`（自动检测）、`zh-CN`（中文普通话）、`en`（英语）、`ja`（日语）、`ko`（韩语）、`fr`（法语）
- **目标语言**：默认 `zh-CN`，支持上述全部语言代码

## 环境要求

- **操作系统**：Windows 10 / 11（音频回环与窗口枚举依赖 Windows API）
- **Python**：3.13 及以上
- **Node.js & pnpm**：用于安装前端依赖与运行 Electron 桌面端
- **Gemini API Key**：需要具备访问对应 Live 模型与研究模型的权限

## 快速开始

### 1. 克隆仓库

```bash
git clone [https://github.com/KokuroG/fast-live-translate.git](https://github.com/KokuroG/fast-live-translate.git)
cd fast-live-translate
```

### 2. 配置环境变量

复制 `.env.example` 为 `.env`，并填入你的 `GEMINI_API_KEY`：

```env
GEMINI_API_KEY=your_api_key_here
FLT_LIVE_MODEL=gemini-3.5-live-translate-preview
FLT_RESEARCH_MODEL=gemini-4-hydrogen
FLT_BACKEND_HOST=127.0.0.1
FLT_BACKEND_PORT=18765
```

### 3. 一键启动（推荐）

直接双击运行根目录下的 `start.bat`，或在 PowerShell 中运行 `start.ps1`：

```powershell
# 常规启动（自动初始化环境并运行）
.\start.ps1

# 仅初始化 Python 虚拟环境（backend/.venv）与依赖
.\start.ps1 -InitOnly

# 开发模式启动
.\start.ps1 -Dev

# 重新构建前端资源后启动
.\start.ps1 -Rebuild

# 强制重新安装依赖
.\start.ps1 -ForceReinstall
```

### 4. 手动开发启动

如需分别调试前后端：

```powershell
# 1. 创建并激活后端虚拟环境（Python 3.13+）
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"

# 2. 启动后端服务（默认监听 127.0.0.1:18765）
python -m flt_backend.main
```

另开终端启动桌面前端：

```powershell
cd desktop
pnpm install

# 同时拉起后端、Vite（127.0.0.1:5173）与 Electron
pnpm dev
```

## 核心配置说明

除 `.env` 外，应用运行时的个性化配置会持久化至本地数据目录的 `state/config.json`，并可在主控制面板或通过 `PATCH /api/config` 动态调整：

- **音频与同传**：
  - `audio_mode`：`process_loopback`（按进程）或 `system_loopback`（系统回环）
  - `echo_target_language`（默认 `true`）：目标语言回显策略
  - `audio_playback_enabled`（默认 `false`）：是否播放合成译文语音
- **术语核验与主题识别**：
  - `topic_detection_enabled`（默认 `true`）：自动识别当前内容主题
  - `web_research_enabled`（默认 `true`）：开启联网术语核验
  - `auto_sync_glossary`（默认 `true`）：术语表更新后自动热重载翻译会话
  - `research_batch_size`（范围 `1–10`，默认 `3`）：触发核验的定稿字幕条数
  - `research_interval_sec`（范围 `3–60`，默认 `8`）：核验最小时间间隔（秒）
- **悬浮窗外观（`overlay`）**：
  - `visible`（默认 `true`）、`click_through`（默认 `false`）、`show_bilingual`（默认 `true`）
  - `opacity`（`0.2–0.98`，默认 `0.78`）、`font_size`（`14–48`，默认 `24`）、`max_lines`（`1–8`，默认 `3`）
  - 默认窗口尺寸：`780 × 240`

## 目录结构

```text
fast-live-translate/
├── .env.example              # 环境变量示例
├── DESIGN.md                 # UI 设计系统规范（v1.0.0）
├── TRANSLATOR.md             # 实时同传与术语核验系统提示词模板
├── start.bat / start.ps1     # Windows 一键初始化与启动脚本
├── backend/                  # Python 3.13 后端
│   ├── pyproject.toml
│   ├── src/flt_backend/
│   │   ├── config.py         # 配置模型与默认值
│   │   ├── main.py           # 服务入口
│   │   ├── audio/            # 窗口枚举与双模式音频采集重采样
│   │   ├── live/             # Gemini Live 同传引擎与提示词加载
│   │   ├── research/         # 后台联网术语核验与主题识别
│   │   ├── glossary/         # 术语表持久化与管理
│   │   ├── storage/          # 转录历史存储
│   │   └── server/           # FastAPI REST 与 WebSocket 服务
│   └── tests/                # 后端单元测试
└── desktop/                  # Electron + React 19 桌面端
    ├── package.json
    ├── electron/             # Electron 主进程与 preload 脚本
    └── src/
        ├── control/          # 主控制面板（ControlApp）
        ├── overlay/          # 透明置顶字幕悬浮窗（OverlayApp）
        ├── components/       # 通用 UI 组件
        └── styles/           # 全局样式与设计 Token
```

## 后端 API 概览

默认服务地址为 `http://127.0.0.1:18765`，并通过 WebSocket 向前端推送实时音量电平、流式/定稿字幕与术语更新事件：

- **基础与窗口**：`GET /api/health`、`GET /api/windows`
- **配置管理**：`GET /api/config`、`PATCH /api/config`
- **会话控制**：`POST /api/session/start`、`POST /api/session/stop`
- **术语表管理**：`GET /api/glossaries`、`POST /api/glossaries/import`、`POST /api/glossaries/toggle`、`POST /api/glossaries/term`、`DELETE /api/glossaries/term`
- **历史记录**：`GET /api/transcripts`、`POST /api/transcripts/open-dir`
- **调试接口**：设置 `FLT_TEST_MODE=1` 后可使用 `POST /api/test/emit-sample` 推送测试字幕事件

## 测试与打包

```powershell
# 后端单元测试
cd backend
pytest

# 前端类型检查与单元测试
cd desktop
pnpm typecheck
pnpm test

# 构建并打包桌面端（输出至 desktop/release）
pnpm package
```

## 许可证

当前仓库依照 MIT Licence 许可证开源发布。
