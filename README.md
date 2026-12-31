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
