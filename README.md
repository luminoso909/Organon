# Ω Organon

Local-first、单进程交互式学习工作台。将教材知识库（RAG）、按需生成的块级交互教材、多轮习题演练、划词伴读与本机 AI CLI / 终端整合在同一套自由分栏界面中。

> 详细架构与初始规格见 [SPEC.md](SPEC.md)。

---

## 核心功能（V1.0）

- **按类隔离的本地 RAG 知识库**：支持拖拽上传 PDF / Markdown / 文本，基于 SQLite FTS5 + `sqlite-vec` 混合检索；每个文件独立切块建索引且仅归属单一类别，课程按类别挂载引用，未分类文档不参与检索。
- **课程规划与串行块级教材生成**：先规划章节大纲与块级目录，再严格串行生成 `markdown` / `code` / `interactive`（独立 HTML5 沙箱组件）三类内容块；支持编辑模式（插入、删改、换类型、单块重生成）与磁盘热同步。
- **划词伴读与精准定位**：阅读时划词可添加个人想法或引用到右侧 Chat，点击引用徽章可跳回对应文档段落并高亮闪烁。
- **多维度与章节专属题库**：
  - 全局题库支持 **按课程章节树** 与 **全部题目** 双视图，点击章节直达该章专属题库页；
  - 支持 4 档难度配比、6 种题型、后台生成与自动审校、多轮次动态编号、原地重生成单轮 / 单题、批量勾选与 Obsidian Markdown 导出；
  - 题目的 **交互作答区 / 想法与解法 / 标准答案** 三大面板均支持拖拽停靠（题干下方、题干右侧上下/标签分栏、工作台右侧栏或独立主标签页）。
- **双引擎模型与单终端控制**：统一模型选择器支持 Direct API 与本机 AI CLI（自动发现与实测验证，支持后台静默或右侧 PTY 终端两种执行模式），内置自定义终端快捷命令与占用硬阻断保护。
- **自由分栏与个性化设置**：VSCode 式任意递归分栏与 Obsidian 风格右侧停靠栏，持久化布局；支持明暗主题、内容宽度缩放、自定义本地存储路径与个人头像/资料。

---

## 快速开始

### 环境要求
- Python `3.12` 或 `3.13` + [`uv`](https://docs.astral.sh/uv/)
- Node.js `18+`（用于构建前端静态资源）

### 安装、构建与运行

```bash
# 1. 安装后端依赖
uv sync --extra dev

# 2. 安装前端依赖并构建至 backend/organon/static/
npm --prefix frontend install
npm --prefix frontend run build

# 3. 启动单进程工作台（默认 http://127.0.0.1:8765）
uv run organon
```

### 前端开发模式（热重载）

```bash
# 终端 1：启动后端 API
uv run organon

# 终端 2：启动 Vite 开发服务器（http://localhost:5173，已代理 /api 与 /ws）
npm --prefix frontend run dev
```

### 常用环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ORGANON_DATA_DIR` | `~/projects/data` | SQLite 数据库、知识库、课程与题库默认根目录 |
| `ORGANON_HOST` | `127.0.0.1` | 后端监听地址 |
| `ORGANON_PORT` | `8765` | 后端监听端口 |

> 所有资源路径亦可在应用内 **设置 → 常规** 动态调整；API Key 仅保存在本地 `data/provider_secrets.json`（已 Git 忽略）或读取自环境变量。

---

## 仓库结构

```text
Organon/
├── backend/
│   ├── organon/
│   │   ├── db/         # SQLite 连接、表结构与 sqlite-vec 初始化
│   │   ├── kb/         # PDF/MD 解析、切块、Embedding 与混合检索
│   │   ├── models/     # 设置与数据模型
│   │   ├── providers/  # Direct API 与 Headless CLI 统一调用层
│   │   ├── routers/    # FastAPI REST / SSE 路由
│   │   ├── services/   # 课程、章节、习题、批注、伴读、CLI 任务服务
│   │   ├── storage/    # 本地文件夹原子读写与 watchfiles 热监听
│   │   └── ws/         # WebSocket 票据认证、实时事件总线与 PTY 终端
│   └── tests/          # 后端自动化测试套件
├── frontend/           # React 19 + TypeScript + Vite + Tailwind + Zustand + xterm.js
├── pyproject.toml
└── SPEC.md
```

### 校验与测试

```bash
# 后端代码检查与测试
uv run ruff check backend/
uv run pytest backend/tests -v

# 前端类型检查与生产构建
npm --prefix frontend run typecheck
npm --prefix frontend run build
```

---

## V2 规划与待改进项

以下为 V1 已知边界及计划在 V2 阶段推进的功能与重构项：

### 1. 桌面客户端封装
- **轻量桌面壳子（macOS `.app`）**：基于 Tauri / pywebview 托管本地 Python 单进程后端，双击即用，无需手动开终端运行 `uv run organon`。
- **GUI 启动环境兼容**：启动时通过登录 Shell 继承用户 `PATH`（确保 `~/.local/bin`、`/opt/homebrew/bin` 下的 `agy` / `claude` / `codex` / `ollama` 正常发现）。
- **进程与端口托管**：支持空闲端口自动分配并与 `local_origins` 校验联动；窗口退出时可靠回收后端与 PTY 子进程，避免端口残留。

### 2. 知识库与 RAG 增强
- **扫描版 PDF 内置 OCR**：利用已预留的 `ParserRegistry` 扩展位接入 MinerU / Marker 或本地 VLM OCR，使纯图片扫描教材无需外部工具预处理即可入库检索。
- **跨维度 Embedding 一键重建**：支持更换不同向量维度的 Embedding 模型时，在后台安全重建全库 `doc_chunks_vec` 索引（V1 目前采用拦截保护原索引策略）。

### 3. 多终端与检索扩展
- **多 PTY 终端标签页**：允许在右侧停靠栏同时开启多个独立终端会话，解除 V1 单终端并发占用限制。
- **联网检索多引擎支持**：补齐设置中已预留的 Tavily 与 Brave 联网搜索适配（V1 当前默认使用免 Key 的 DuckDuckGo）。

### 4. 学习复习闭环
- **错题间隔重复（Spaced Repetition）**：基于已有 `status`（未做 / 已掌握 / 错题）与 `flagged` 标记提供错题复习队列与到期提醒。
- **学习进度与掌握度统计**：按课程与章节汇总阅读进度、做题正确率与薄弱知识点分布。

### 5. 代码结构与性能重构
- **拆分大文件**：将 V1 高频迭代后偏长的模块按子功能拆分为更易维护的小组件/子服务（重点：`frontend/src/components/problems/ProblemsView.tsx`、`frontend/src/components/settings/SettingsView.tsx`、`backend/organon/services/question_service.py`、`backend/organon/services/chapter_service.py`）。
- **前端构建分块优化**：通过 Vite `manualChunks` 拆分 Shiki / KaTeX / xterm 等重依赖，缩小首屏 JS bundle 体积。
