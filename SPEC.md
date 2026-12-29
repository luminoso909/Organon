# Organon — 产品与开发规格说明（SPEC.md）

> **状态**：v1.0 定稿（Single Source of Truth）
> **维护规则**：本文档为 `Organon` 唯一规格说明，后续需求迭代、技术调整与阶段进展均在 `SPEC.md` **原地更新**，不另建分版本文档。
> **最后更新**：2026-12-29

---

## 1. 项目定位与核心原则

- **定位**：面向硬核自学（数学推导、论文精读、课程复习）的**本地优先、按需式交互学习工作台**（开源 AI Agent 学习应用）。
- **核心取舍**：
  - 不做功能堆砌的大杂烩，不做慢且易坏的“整书一次性串行编译”。
  - 坚持**单进程零运维、稳定流畅、学习节奏由用户掌控**。
  - **双引擎协同**：同时支持直接调用各类大模型 API 与通过本地终端调用现成 Agent CLI（Claude Code、Codex CLI、Antigravity CLI 等）。
  - 知识沉淀归用户自己（本地文件 / 可导出 Obsidian Markdown、题库与错题本）。

---

## 2. 核心产品工作流

### 2.1 全局共享知识库 + 隔离式课程目录
- **全局知识库（Global Knowledge Base）**：外挂 PDF 等学习资料**全局只入库一次**（自动切分 chunk 并生成向量数据库），所有课程随时按需调用，不重复上传或重复建索引。
- **相互隔离的课程目录（Isolated Course Workspace）**：每一个学习主题均按**课程（Course）**划分，课程之间完全隔离、各自拥有独立目录，并可按需挂载不同的全局知识库组合（某 1 本书、某几本书，或跨书专题重构，不强依赖原书既有章节顺序）。每个课程目录内部自包含：
  - 该课程专属的局部设置；
  - 自己的学习目标与规划目录；
  - 生成的学习文档与章节内容；
  - 章节练习题与独立归档答案；
  - 该课程下的个人想法与批注。
- **联网参考**：支持联网检索，在生成学习计划、学习文档与练习题时补充资料。

### 2.2 自动大纲规划与人工微调（Human-in-the-Loop）
1. 用户提供一份**学习简述**（目标、侧重点、选定的知识源范围）。
2. AI 结合所选知识库（及必要时的联网信息）自动规划总体方案：拆解章节数量、每章讲什么，并为每章生成**小结概述（Outline/Summary）**。
3. 用户可自由介入修订：
   - 手动编辑任意章节的标题或概述；
   - 指定某章节让 AI 重新生成概述。
4. 方案确认后冻结落地，生成正式的**课程目录与总体概览**。

### 2.3 按需逐章、块级流式生成与「想法」批注机制
- **块级生成与持久化（Notion / DeepTutor 风格）**：
  - 依据已确认的大纲目录，按需逐章生成具体内容；
  - 章节内部**一块一块地生成，每生成一块立即落盘保存一块**；
  - **同块同类型原则**：每个 Block 只承载单一类型，包括：
    - **基础知识 / 精讲块**：极重视排版格式规范，Markdown + LaTeX 渲染；
    - **交互可视化块**：例如 3D 线性空间可拖拽旋转观察等交互式组件，辅助直观理解抽象概念；
    - **代码框块**：独立框出展示，类似 Markdown 语法高亮渲染（`shiki`），仅作为学习笔记与代码示例呈现，支持一键复制或**发送到右侧交互终端**（**不做**网页内代码执行引擎）；
  - **块级重生成（Block-level Regeneration）**：支持针对任意单个块独立重新生成，不影响同一章其余块与已有批注。
- **「想法（Ideas）」批注机制（简洁附属形态）**：
  - 本质上是**依附于正文的批注式附属记录**（底层可汇总或离散归档于所属课程目录，不单独割裂正文主视图）。
  - **正文批注视觉与交互**：
    - 选中正文段落 → 右键 `想法` → 记录精确原文定位锚点；
    - 正文中被批注的文字以**下划虚线**或**浅灰色背景高亮**标出；
    - 鼠标悬停（Hover）在该高亮区域时，下方弹出悬浮批注框以 **Markdown 格式**展示批注内容；
    - 编写批注采用 Markdown 输入，点击保存后直接切换为 Markdown 渲染态，可再次编辑。
  - **AI 回复摘录**：选中右侧 AI 回复段落 → 右键摘录添加到当前课程想法中，**不记录对话定位位置**。

### 2.4 章节练习题单元、做题交互与题库专页
- **质量硬约束**：每章生成的题目与解答均需经过**审查（Review / Verification）**，保证难度、全章知识点覆盖与逻辑正确性。
- **可扩展的「题目单元（Question Unit）」结构**：
  - **多维属性（Metadata，预留未来扩展字段空间）**：所属课程、第几章、所属章节、知识点标签、难度（`Easy` / `Medium` / `Hard`）、状态（`未做` / `已掌握` / `错题`）、右上角标记（`Flagged / Bookmarked`）等；
  - **三子块主体（预留未来新增子块类型的扩展空间）**：
    1. **`题干`**：题目正文与公式；
    2. **`答案`**：标准解答与解析——**无需强制在答题区输入内容**（允许纸笔演算或跳过），点击 **`完成` 或 `查看答案`** 即可直接显示；
    3. **`想法`**：题干下方的个人想法与解法记录区（可选填写，Markdown 输入，点击 `保存` 后转为 Markdown 渲染预览态，需要修改时点击 `编辑`）。
  - **标记功能**：每道题右上角提供标记图标，标记后在题库/做题集中高亮展示标记状态。
- **专门的「练习题浏览/做题页面（Problem Bank View）」**：
  - 采用 **Master–Detail 左右分栏**：
    - **左侧列表**：**一条一行**紧凑展示每道题的核心属性（课程、章节、知识点、难度、状态、标记图标等），支持筛选与管理；
    - **右侧展开栏**：点击左侧某条题目后，在右侧展开完整题目单元（完整属性 + 题干 + 想法 + 答案）。
- **独立归档**：每道题作为独立单元存储并归档至所属课程与章节目录。

---

## 3. 工作台界面与联动设计

### 3.1 三栏骨架与主题统一
- **左侧栏**：课程（Course）切换、全局知识库入口与挂载管理、当前课程的目录树（标注每章状态：`planned` / `generating` / `ready`）以及题库专页入口。
- **中间主面板**：**以 AI 生成的学习文档为主**，采用 **IDE 式多 Tab + 可选分屏** 布局（支持打开 Markdown 章节文档、**HTML 文件/交互预览视图**、题库专页等，需要对照时开启分屏）；界面保持克制简洁。其中「题库/做题专页」内部采用**左一条一行列表 + 右侧展开详情栏**的分栏视图。
- **右侧栏（`Chat` 与 `Terminal` 分离，支持上下分屏）**：
  - `Chat` 面板与 `Terminal` 面板严格独立，支持**上下分屏同时显示**，也支持折叠为单面板切换。
  - **全局视觉统一**：采用统一的主题皮肤体系（支持浅色/白色、深色/黑色及其他扩展皮肤）；内嵌真实交互终端（如 `xterm.js`）必须同步适配当前界面皮肤配色，避免割裂感。

### 3.2 极简右键菜单与双向面板联动
- **正文选中右键菜单（严格精简为 3 项，固定顺序）**：
  1. **`复制`**：复制选中原文；
  2. **`引用`**：直接将选中段落带文档位置定位发送到右侧 `Chat` 对话框；
  3. **`想法`**：为选中段落添加带原文定位锚点的附属批注/想法。
- **AI 回复选中右键菜单**：支持直接将选中段落摘录添加到当前课程的「想法」中（不记录对话定位）。
- **`Chat` ↔ 主面板（精准定位引用）**：
  - 通过右键 `引用` 将正文段落连同文档标识与坐标发给 `Chat`；
  - `Chat` 回复中的引用锚点可点击，反向实时滚动并高亮定位到主面板对应文档/章节位置。
- **`Terminal` ↔ 主面板（真实交互接管 + 实时操控）**：
  - 前端嵌入真实交互终端（`xterm.js` + 后端 WebSocket PTY），运行本机 Shell，可直接启动并随时人工接管 `claude`（Claude Code）、`codex`（Codex CLI）、`agy`（Antigravity CLI）等会话。
  - **终端实时控制主面板的稳健通道**（不做脆弱的终端文本解析）：
    1. **文件热同步（File Watcher → SSE/WS）**：CLI 修改本地章节、笔记或题库文件后，后端监听变更并推送前端实时刷新；
    2. **本地控制命令桥（Control CLI / HTTP → SSE/WS）**：本地服务暴露极简控制接口/命令（如打开指定章节、跳转文档位置、高亮锚点），CLI Agent 在终端里直接调用即可驱动主面板实时定位与切换。

### 3.3 设置系统（Settings）
- **外观（Appearance）**：
  - 颜色主题：支持浅色/白色、深色/黑色及多套内置主题皮肤，全局与终端（`xterm.js`）配色严格统一；
  - 字号大小：支持全局/阅读区/终端字号调节；
  - 字体主题：支持多套正文与等宽代码字体主题预设；
  - 代码主题：所有预注册的代码高亮主题全部内置打包（离线开箱即用，不依赖外网拉取）；
  - 预留扩展位：**桌宠（Desktop Pet）**（后续阶段再加入，配置结构与 UI 入口预留）。
- **模型注册（Model & Engine Registry）**：
  - 集中注册与管理 Direct API Provider（Base URL、API Key、模型列表、按任务角色绑定默认模型）；
  - 集中检测与配置本机 CLI Agent 引擎（`claude` / `codex` / `agy` 路径、可用状态、默认运行模式）。
- **关于（About）**：
  - 应用介绍（Organon 定位、使用说明与项目信息）；
  - 版本号展示、版本控制与更新检查/升级指引。

---

## 4. 双引擎 Provider 架构与合规边界

### 4.1 架构理念
上层业务与底层执行引擎通过统一接口解耦，按任务特性分配给最合适的引擎，避免能力重复建设与职责打架。

### 4.2 职责切分（避免重合）

| 引擎类型 | 典型接入 | 核心职责定位 | 典型场景 |
|---|---|---|---|
| **Direct API 引擎** | **V1 默认 DeepSeek API**（从本机环境变量动态读取 Key，不硬编码）；支持 OpenAI / Anthropic / Gemini / Ollama 等 | **低延迟伴读、精准引用问答、轻量局部修改** | 右侧 `Chat` 上下文问答与概念解释；划词精解；局部段落改写/润色；单章概述微调；轻量摘要与检索改写 |
| **Local CLI Agent 引擎** | 本机原生 `claude` / `codex` / `agy`（通过 PTY 终端或官方 headless / ACP 模式） | **重型多步编排、文件与工具执行、深度生成与审校** | 跨多本书的课程大纲规划；整章结构化内容与交互组件生成；练习题的生成—审校闭环；用户在终端直接接管的深度改写与研究任务 |

> 注：两类引擎边界后续可按实际体验继续微调；同时允许在未安装 CLI 时，核心生成流程平滑降级至 Direct API 运行。

### 4.3 合规与安全红线
- **严禁将 `agy`（及同类订阅制 CLI）封装成裸模型反代 API 或提取/轮换其 OAuth 凭证给外部循环调用**（明确违反 Antigravity ToS Section 6，存在封禁 Antigravity 访问权限的风险）。
- 对 `agy` 等 CLI 的集成必须严格走官方允许路径：在真实终端中运行未修改的原生 CLI、使用官方 headless 模式（如 `agy -p`）、或通过官方 **Agent Client Protocol (ACP)** / MCP / Skills 接入。

---

## 5. 存储、解析与检索架构

### 5.1 存储架构：课程本地文件 + SQLite 全局索引
- **课程本地目录（Human & CLI Friendly，真相源/资产归属用户）**：每门课程在磁盘拥有独立文件夹（例如 `courses/<course_slug>/`），分别落盘课程配置、大纲、章节分块文件、独立题目单元文件、想法批注与附带 HTML 交互文件——既方便用户备份与导出 Obsidian，也让右侧终端里的 Claude Code / Codex / Agy 能直接读改本地文件并触发热刷新。
- **SQLite 全局索引库（Fast Query & Search）**：单文件 SQLite 负责全局知识库 chunks、FTS5 全文索引、`sqlite-vec` 向量索引、跨课程题库多维筛选索引与 UI 状态缓存。

### 5.2 分级 PDF 解析与可选 LLM 审核管道
- 调研对照 `HKUDS/DeepTutor`（其采用 `MinerU` 做复杂公式/表格解析 + `PyMuPDF` 做快速提取/页面转图，但检索端引入了较重的 LightRAG/GraphRAG 堆砌），Organon 采取**轻默认 + 可插拔增强 + 可选审核**管道：
  - **统一解析接口**：任何解析器统一产出「规范化 Markdown + 目录树（TOC）+ 带页码的结构化块」，切 chunk 时保护 LaTeX 公式块与表格不被腰斩。
  - **Level 1（V1 默认内置，零运维跑通全流程）**：`PyMuPDF`（快速抽取文本、目录树与页面渲染图）。
  - **Level 2（预留增强公式解析插件）**：后续无缝接入 `MinerU`（本地或 API）或 VLM 视觉解析，高精度还原复杂公式、双栏论文与表格。
  - **可选后处理：LLM 解析审核（Post-Parse Audit）**：解析完成后可按需调用大模型对公式密集页或存疑片段进行审核与 LaTeX 修复，再入库切分。

### 5.3 两层检索架构（TOC 结构层 + 混合 Chunk 细节层）
- **结构层（Document Map / TOC）**：PDF 入库时提取目录树与小节概要，供大纲规划阶段把握整书/多书全貌。
- **细节层（FTS5 + `sqlite-vec` 混合检索）**：
  - 全文检索（SQLite FTS5，精准匹配定理名/专有名词）+ 向量语义检索（`sqlite-vec`，单 SQLite 文件内嵌）融合排序；
  - **可插拔 Embedding 层**：默认复用本机 Ollama `bge-m3`，设置页支持切换 OpenAI-compatible Embedding API。

### 5.4 核心数据模型（全局资料库 + 隔离课程目录 + 块级持久化 + 可扩展习题单元）
- **全局层（Global Shared）**：
  - `SourceDocument`：全局共享的外挂资料元信息、目录树（TOC）、解析状态、chunks 与向量索引。
- **课程隔离层（Per-Course Isolated Directory）**：
  - `Course`：独立课程目录，包含课程级局部配置、挂载的全局 `SourceDocument` 列表、学习简述、学习目标与总体概览。
  - `Chapter`：所属课程、章节序号（`chapter_number`）、标题、章节概述（可编辑/重生成）、生成状态。
  - `ChapterBlock`：章节内有序、同质化内容块（每生成一块立即持久化，支持块级独立重生成），按 `type` 严格区分：`markdown`（基础精讲/定理）、`interactive`（3D/2D 交互可视化沙箱块）、`code`（独立语法高亮代码笔记块，可复制/发往终端，不内建执行），预留新块类型扩展空间。
  - `IdeaAnnotation`：归属所属课程的附属想法/批注记录（Markdown 格式）；源于正文时记录精确原文锚点（`chapter_id` / `block_id` / 文本偏移，用于下划虚线或浅灰底高亮与 Hover 浮框），摘录自 AI 回复时无定位锚点。
  - `QuestionUnit`：独立题目单元，核心可筛选字段建独立列（`course_id`、`chapter_number`、`chapter_id`、`knowledge_points`、`difficulty: easy|medium|hard`、`status: todo|mastered|wrong`、`flagged: bool`、`answer_revealed: bool`），**通过 `extra_meta`（JSON）预留扩展属性**；内容主体采用可扩展子块结构（初始含 `stem` 题干、`answer` 标准解答、`idea` 个人想法/解法 Markdown，预留未来新增子块如提示/变式题等）。

---

## 6. 技术栈

| 层级 | 选型方案 | 说明 |
|---|---|---|
| 前端语言与框架 | **TypeScript + React + Vite + Tailwind CSS + shadcn/ui**（打包静态文件由 FastAPI 托管） | 现代前端主流方案，强类型极适合复杂工作台与 AI 协写 |
| 后端语言与框架 | **Python + FastAPI（`uv` 管理）**，原生异步 + SSE/WebSocket | 贴合 AI 生态，单进程兼顾流式块生成与 PTY 终端 |
| 存储与数据库 | **课程本地文件夹 + 单文件 SQLite**（内置 FTS5 全文检索 + JSON 扩展列） | 资产本地可读、终端 CLI 可直接读写，SQLite 保障高速筛选与扩展性 |
| 终端组件 | `xterm.js` + 后端 PTY（WebSocket），主题色跟随全局皮肤 | 嵌入真实交互终端，随时接管本机 CLI |
| 文档、HTML 与 3D 交互渲染 | `react-markdown` + `rehype-katex` + `shiki`（代码主题全量内置打包）+ **沙箱 `iframe` HTML 查看器与交互块**（本地静态打包 `Three.js` / `KaTeX` 等库） | 同时支持独立 HTML 页面查看与离线 3D/2D 交互块，隔离不崩主页面 |
| PDF/文档解析 | **V1 默认 `PyMuPDF`**（预留插件接口后续接 `MinerU` / VLM 增强公式解析，支持可选 LLM 审核修复） | 先零运维跑通全流程，后期平滑升级公式精度 |
| 向量检索与 Embedding | **`sqlite-vec` + FTS5 混合检索** + 可插拔 Embedding（默认本地 Ollama `bge-m3`，支持 API 切换） | 全量内嵌单 SQLite 文件，零运维 |
| LLM 测试基准 | **V1 默认 DeepSeek API**（OpenAI-compatible，从本机环境变量动态读取 Key，严禁明文入库） | 支持在设置页注册更多 API Provider 与本地 CLI |
| 联网检索 | V1 优先复用 CLI 原生联网或轻量免 Key 搜索（如 DuckDuckGo），预留 Tavily/Brave API | 零配置起步，后续按需增强 |
| 分发形态 | 前期 `uvx` 一键启动本地 Web App；后期可选轻量 Tauri 桌面壳 | Rust 仅作壳层，核心留在 Python |

---

## 7. 工程契约（目录树 + SQLite Schema + V1 API）

### 7.1 本地数据目录树（资产归属用户，CLI 可直接读写）
```text
data/
├── organon.db                  # 单文件 SQLite（FTS5 + sqlite-vec + 元数据与筛选索引）
├── kb/                         # 全局共享知识库（一次入库，所有课程复用）
│   └── <doc_id>/
│       ├── original.pdf        # 原始上传文件
│       ├── parsed.md           # 解析后规范 Markdown
│       └── toc.json            # 提取的目录树与页码映射
└── courses/                    # 互相隔离的课程目录
    └── <course_slug>/
        ├── course.json         # 课程局部配置、挂载的 doc_ids、学习简述与大纲目录
        ├── chapters/           # 每章结构化块文件（每生成一块立即落盘）
        │   └── 01_<slug>.json
        ├── questions/          # 每道题独立文件（含可扩展属性 + 题干/答案/想法三子块）
        │   └── q_<id>.json
        ├── ideas/              # 课程想法批注（正文锚点批注 + AI 回复摘录）
        │   └── ideas.json
        └── html/               # 课程下独立 HTML 预览页与交互块资源
```

### 7.2 SQLite 核心表 Schema（最小够用 + 预留扩展）
- `source_documents`：`id`, `title`, `file_path`, `parser_type`, `status`, `toc_json`, `page_count`, `created_at`
- `doc_chunks`：`id`, `doc_id`, `chunk_index`, `page_start`, `page_end`, `heading_path`, `content`, `meta_json`
  - 伴随虚拟表：`doc_chunks_fts`（FTS5 全文索引）、`doc_chunks_vec`（`sqlite-vec` 向量表）
- `courses`：`id`, `slug`, `title`, `brief`, `overview_md`, `mounted_doc_ids_json`, `settings_json`, `outline_status`, `created_at`, `updated_at`
- `chapters`：`id`, `course_id`, `chapter_number`, `title`, `summary_md`, `status`（`planned|generating|ready`）, `updated_at`
- `chapter_blocks`：`id`, `chapter_id`, `ord`, `block_type`（`markdown|interactive|code|...`）, `content`, `meta_json`, `updated_at`
- `idea_annotations`：`id`, `course_id`, `source_type`（`document|chat`）, `chapter_id`, `block_id`, `anchor_json`（仅正文批注有值）, `quote_text`, `content_md`, `created_at`, `updated_at`
- `question_units`：
  - 高频筛选列：`id`, `course_id`, `chapter_id`, `chapter_number`, `difficulty`（`easy|medium|hard`）, `status`（`todo|mastered|wrong`）, `flagged`（`0|1`）, `answer_revealed`（`0|1`）
  - 扩展与内容列：`knowledge_points_json`, `extra_meta_json`（预留未来扩充属性）, `blocks_json`（有序子块列表，默认含 `stem` / `answer` / `idea`，预留未来新增子块）, `review_json`（审校记录）, `updated_at`
- `app_settings`：`key`, `value_json`（外观皮肤/字号/字体/代码主题、模型与 CLI 注册配置；敏感 API Key 仅存环境变量引用名，不落明文）

### 7.3 V1 核心 API 契约（REST + SSE + WebSocket）
- **知识库（KB）**：
  - `POST /api/kb/upload`（上传 PDF 并触发解析/切块/向量化）
  - `GET /api/kb/documents` / `DELETE /api/kb/documents/{doc_id}`
  - `POST /api/kb/search`（按指定 `doc_ids` 做 FTS5 + `sqlite-vec` 混合检索）
- **课程与大纲**：
  - `POST /api/courses` / `GET /api/courses` / `GET /api/courses/{id}` / `PATCH /api/courses/{id}`
  - `POST /api/courses/{id}/outline/generate`（SSE，结合知识库 TOC 与简述生成大纲）
  - `PATCH /api/chapters/{id}`（手动改标题/概述） / `POST /api/chapters/{id}/summary/regenerate`（AI 重生成单章概述）
  - `POST /api/courses/{id}/outline/confirm`（冻结目录落地）
- **章节块级生成与 HTML 查看**：
  - `POST /api/chapters/{id}/generate`（SSE，逐块生成并每块落盘）
  - `POST /api/blocks/{block_id}/regenerate`（SSE，单块独立重生成）
  - `GET /api/courses/{id}/html/{filename}`（读取课程下 HTML 文件供前端沙箱查看）
- **想法批注**：
  - `GET /api/courses/{id}/ideas` / `POST /api/courses/{id}/ideas` / `PATCH /api/ideas/{id}` / `DELETE /api/ideas/{id}`
- **练习题单元与题库专页**：
  - `POST /api/chapters/{id}/questions/generate`（SSE，出题 + 审校闭环）
  - `GET /api/questions`（支持按 `course_id` / `chapter_id` / `difficulty` / `status` / `flagged` / `keyword` 筛选，供左栏一条一行列表）
  - `GET /api/questions/{id}` / `PATCH /api/questions/{id}`（更新 `status` / `flagged` / `answer_revealed` / `idea` 子块 Markdown）
- **右侧联动与设置**：
  - `POST /api/chat/stream`（SSE，附带文档引用上下文与定位锚点）
  - `WS /ws/terminal`（真实 PTY 交互终端，支持 resize、输入输出流）
  - `WS /ws/events` + `POST /api/ui/command`（文件热同步 + 终端 CLI 控制主面板跳转/高亮/刷新）
  - `GET /api/settings` / `PATCH /api/settings` / `GET /api/about`

---

## 8. 分阶段开发路线

- **Stage 1 · 最小学习工作台闭环（V1 MVP）**：
  - 搭通三栏工作台骨架、设置系统（外观统一多皮肤含 `xterm.js`、模型注册、关于）与 IDE 式多 Tab（含 Markdown 与 HTML 查看）；
  - PDF 上传 → `PyMuPDF` 解析 + 自动切分 chunk + `sqlite-vec`/FTS5 混合检索（全局知识库）；
  - 接入 DeepSeek API（读环境变量）与双引擎骨架，跑通「课程创建 → 大纲规划与微调 → 按需逐块生成章节文档（含语法高亮代码框） → 正文下划虚线/浅灰批注与 Hover 浮框」；
  - 右侧栏落盘 `Chat`（极简三项右键联动 + 反向定位）与 `Terminal`（真实 PTY 交互终端，支持上下分屏、代码框一键发送与基础主面板控制联动）。
- **Stage 2 · 3D 交互块与严格审校题库**：
  - 补齐本地打包 `Three.js`/`KaTeX` 的沙箱 3D/2D 交互块与单块独立重生成；
  - 完善练习题「生成 → 审校 → 修正」闭环、左一条一行 + 右展开题库专页、`Easy/Medium/Hard`、右上角标记、免强填直接完成/查看答案与独立文件归档；
  - 接入可选 LLM 解析审核与增强公式解析插件接口（如 `MinerU`）。
- **Stage 3 · 沉淀与开源发布**：
  - 一键导出 Obsidian Markdown / 错题本 / Anki，补全测试、文档与 `uvx` 打包分发（预留桌宠与 Tauri 壳扩展位）。

---

## 9. 开发分工

- **你负责把控**：数据表与归档 Schema 设计、API 接口契约、双引擎职责/Agent 循环与审校流程、RAG 效果评估、真实使用体验验收。
- **AI 协写**：前端工作台页面组件（含 `Chat`/`Terminal` 分屏与主题皮肤）、状态管理与样板接口代码。

---

## 10. 启动与开发准备（Bootstrap）

1. 在 `/Users/lucius/projects/personal-Dev/Organon` 将规格文档重命名为大写 `SPEC.md` 并初始化 Git 仓库（`main` 分支）。
2. 将开发工作区切换至 `/Users/lucius/projects/personal-Dev/Organon`，验证本机 DeepSeek 环境变量与 Ollama `bge-m3` 可用性。
3. 严格按 **Stage 1（V1 MVP）** 初始化 Python（`uv` + FastAPI）与前端（Vite + React + TypeScript）工程骨架，先跑通最小闭环再逐步加料。
