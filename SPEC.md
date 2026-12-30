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

### 2.1 全局共享知识库（强制分类引用）+ 隔离式课程目录
- **全局知识库与严格单一分类（Global KB with Categories）**：
  - 支持直接拖拽上传 PDF / Markdown 等外挂资料，**每个文件独立切块建向量**，全局只入库一次；
  - 知识库内部通过**类别（Category）**组织（如按学科/专题建类），**每个文件最多只能归属 1 个类别**，随时支持新建/重命名/删除类别及更改文件类别（删除类别时原文件保留并安全退回未分类）；
  - **强制归类引用规则**：**只有被分到某个类别的文件才会被 RAG 检索引用**；创建或编辑课程时，**只能按类别整类挂载 RAG，不支持挂载单个散落文件**。
- **相互隔离的课程目录（Isolated Course Workspace）**：每一个学习主题均按**课程（Course）**划分，课程之间完全隔离、各自拥有独立目录，并按需挂载不同的全局知识库类别组合（不强依赖原书既有章节顺序）。每个课程目录内部自包含：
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

### 2.3 按需逐章、块级流式生成、编辑模式与「想法」批注机制
- **先规划块目录、再严格隔离串行生成、最后全章审计（DeepTutor 风格）**：
  - 依据已确认的大纲目录，按需逐章生成具体内容；
  - 第一阶段先规划全章**块目录（Block Catalog）**——确定每个块的序号、块类型、精简标题（`short_title`）与 2–3 行简介（`summary`），并立即在右侧块目录中呈现；
  - 第二阶段按块顺序**串行生成**，每个后续块生成前都会读取前面已完成块的标题、摘要与关键上下文，保证教学承接连贯；每生成一块立即清洗落盘保存一块；
  - **严格类型隔离与全章后置审计**：按块类型执行独立格式清洗（`interactive` 块严格剥离 Markdown 围栏与 `</html>` 后的说明性 prose，`code` 块剥离外层围栏，`markdown` 块校验未闭合公式），全章完成后统一执行全章审计修复并落盘同步；
  - **丰富的块元数据模型**：每个块包含 `short_title`（精简标题，用于章内目录、块头与侧栏交互项显示）、`summary`（简要功能说明）、`block_type`（`markdown` / `interactive` / `code`）、归属课程/章节与正文内容；
  - **同块同类型原则**：每个 Block 只承载单一类型，包括：
    - **基础知识 / 精讲块（文档）**：极重视排版格式规范，Markdown + LaTeX 渲染；
    - **交互可视化块（交互）**：例如 3D 线性空间可拖拽旋转观察等交互式组件，磁盘文件严格归档在对应章节目录（`chapters/chNN_<chapter_id>/html/chNN_<block_id>.html`），不在课程根目录堆放；无论应用内独立打开还是外部打开均自动归入对应章节目录；侧边栏与独立标签页展示有意义的中文 `short_title`，并**嵌套归属到所属章节下方（展开可见）**；
    - **代码框块（代码）**：独立框出展示，类似 Markdown 语法高亮渲染（`shiki`），仅作为学习笔记与代码示例呈现，支持一键复制或**发送到右侧交互终端**（**不做**网页内代码执行引擎）；
  - **章内右侧悬浮块目录**：章节阅读区右侧边缘提供极简导航点轨（AGY 风格），高亮当前阅读块；鼠标悬停展开卡片，列出全部块序号、类型标识、`short_title` 与 `summary`，点击平滑跳转定位。
  - **极简编辑模式与块增删改（Jupyter 风格插入）**：
    - 章节顶部右上角仅保留四个无冗余文字的图标按钮（顺序从左到右）：**从磁盘手动刷新同步**（CLI 生成期间实时拉取最新落盘进度、已生成文档重新载入外部修改）、**生成/管理练习题**（支持最小化到后台静默运行，带当前章题数角标）、**编辑模式开关**与**重新生成全章**；
    - 未开启编辑模式时保持纯粹阅读态，隐藏全部块级编辑控件；
    - 开启编辑模式后：每个块右上角出现 **改变块类型（文档/交互/代码）**、**重新生成此块**、**编辑块内容与元信息**、**删除此块**（并预留后续扩展位）；相邻块之间及首尾显示单条窄长 Jupyter 风格 **`+ 插入块`** 按钮，点击弹出输入面板填写希望生成的内容并选择块类型，支持 AI 结合上下文插入生成或手动插入空白块。
- **「想法（Ideas）」批注机制（简洁附属形态）**：
  - 本质上是**依附于正文的批注式附属记录**（底层可汇总或离散归档于所属课程目录，不单独割裂正文主视图）。
  - **正文批注视觉与交互**：
    - 选中正文文字后，**直接在选区正上方弹出极简悬浮工具条**（无需右键）：`复制` · `引用` · `想法`；
    - 正文中被批注的文字以**下划虚线**或**浅灰色背景高亮**标出；
    - 鼠标悬停（Hover）在该高亮区域时，下方弹出悬浮批注框以 **Markdown 格式**展示批注内容；
    - 编写批注采用 Markdown 输入，点击保存后直接切换为 Markdown 渲染态，可再次编辑。
  - **AI 回复摘录**：选中右侧 AI 回复段落后，直接在选区正上方弹出 `复制` · `摘录到想法`，添加到当前课程想法中，**不记录对话定位位置**。

### 2.4 章节练习题单元、多轮生成审校与主从分栏题库专页
- **章节入口与预填配置**：
  - 在章节右上角「生成练习题」按钮点击弹窗，可配置：**题目方向**（默认留空）、**四档难度配比**（`easy`: 100% easy；`medium`: 40% easy + 60% medium；`hard`: 20% easy + 40% medium + 40% hard；`expert`: 30% medium + 40% hard + 30% expert）、**题目数量**（默认 10 题覆盖全章）与**多选题型**（`选择` / `大题` / `简答` / `论述` / `交互`（依赖交互式 HTML 图像/画图/填数才成立）/ `创新`）。
  - 在规划章节块目录阶段，LLM 已根据课程深度与本章结构预填该章默认的难度、数量与最契合的题型组合（题目方向始终留空）。
- **质量硬约束与多小问梯度**：每道题可来自教材 RAG、AI 原创或混合，尽量包含多小问递进梯度曲线，所有题目与解答生成后均经过**数值与逻辑精确审校（Review / Verification）**，交互题 HTML 严格清洗并内嵌至题干下方的沙箱交互作答区。
- **多轮次生成与动态紧致重排（`round_number`）**：
  - 支持对同一章节反复生成多轮练习题（归入该章题库并标记 `第 1 轮` / `第 2 轮`...）；
  - 支持删除单题或删除整轮；任意删除单题（删至该轮无题）或删除整轮后，该章节剩余所有轮次的 `round_number` 自动紧致重排为连续正整数 `1, 2, ...`（数据库与磁盘同步更新）。
- **可扩展的「题目单元（Question Unit）」结构**：
  - **多维属性（Metadata，预留未来扩展字段空间）**：所属课程、第几章、所属章节、**生成轮次（`round_number`）**、**题型（`choice|problem|short_answer|essay|interactive|creative`）**、精炼标题、知识点标签、四档难度（`easy|medium|hard|expert`）、状态（`未做` / `已掌握` / `错题`）、右上角标记（`Flagged / Bookmarked`）等；
  - **子块主体（预留未来新增子块类型的扩展空间）**：
    1. **`题干`**：题目正文与公式（`interactive` 题型紧随其下嵌入依赖的交互式 HTML 视图）；
    2. **`想法`**：题干下方的个人想法与解法记录区（可选填写，Markdown 输入，点击 `保存` 后转为 Markdown 渲染预览态，需要修改时点击 `编辑`）；
    3. **`答案`**：标准解答与分步数值解析——**无需强制在答题区输入内容**（允许纸笔演算或跳过），点击 **`完成 / 查看答案`** 即可直接显示。
  - **个人想法与标准答案自由分栏组装**：题目详情中的「想法与解法」与「标准答案」均支持直接拖拽或通过栏头定位选择器自由摆放至：题干下方（内联）、题干右侧上/下分栏或合并标签栏、工作台右侧 Dock（上方或下方与 Chat/Terminal 混排）、或独立主标签页（可拖拽至任意 VSCode 风格分栏），切换题目时全部停靠视图实时同步。
- **专门的「练习题浏览/做题页面（Problem Bank View）」**：
  - 采用 **Master–Detail 左右分栏**：
    - **左侧列表**：**一条一行**紧凑展示每道题的核心属性（标记、章节与轮次 `C1·R1`、题型、标题、难度、状态与快捷删除），支持按课程/章节/轮次/题型/难度/状态/标记/关键词筛选及一键删除整轮；
    - **右侧展开栏**：点击左侧某条题目后，在右侧展开完整题目单元（完整属性 + 题干 + 交互作答区 + 想法 + 答案）。
- **独立归档**：每道题作为独立纯 ASCII 文件夹（`q_<id>/question.json`，交互题附 `interactive.html`）归档在默认练习题路径中。

---

## 3. 工作台界面与联动设计

### 3.1 三栏骨架与主题统一
- **左侧栏**：顶部主导航依次为 **`课程`**、**`知识库`**、**`练习题库`**；下方课程工作区正下方提供醒目大圆角 **`+ 新建课程`** 按钮与刷新按钮，每门课程作为可展开树主条目（点击左侧 `>`/`v` 展开旗下章节列表；含交互块的章节同样支持 `>`/`v` 展开，内部显示有意义中文 `short_title` 的交互子项；点击课程条目：已规划完毕展示课程信息/概述/目录总览，规划中展示规划编辑页；支持直接打开本地文件夹），底部放设置入口。
- **中间主面板**：默认总览保持极致简洁，仅浏览全部课程、全局知识库（按类别）与全部练习题；打开具体内容时采用 **IDE 式多 Tab + VSCode 风格自由递归分栏** 布局（支持 Markdown 章节文档、**HTML 文件/交互预览视图**、题库专页等）：支持拖动任意顶部标签页到主页面或已有分栏的上/下/左/右边缘或中央区域自由组合任意嵌套的左右/上下/网格分栏，也支持在点击分栏按钮后将标签页直接拖到另一分栏顶部横栏或栏内重排，并支持拖动分隔线自由调整分栏比例，空分栏自动折叠回收。其中「题库/做题专页」内部采用**左一条一行列表 + 右侧展开详情栏**的分栏视图。
- **右侧栏（可自由拖拽组合 Dock + 后台保活单终端）**：
  - 顶栏左右两侧各仅保留**一个**隐藏/展开切换按钮，展开收起配丝滑抽屉动画；隐藏右侧栏时 `Terminal` 与 `Chat` **永不卸载**，正在运行的 CLI/Shell 进程继续在后台保活；
  - `Chat`、`Terminal`（以及可选停靠的题目「想法」「答案」）均可在右侧栏内自由拖拽：拖入同一横栏即合并为标签切换（「仅对话」「仅终端」），拖至上/下边缘即上下分屏并支持拖动分隔线调比例；
  - 三个原生 CLI（`claude` / `codex` / `agy`）共享同一持久化单终端；后端基于 PTY 前台进程组实时检测占用状态，进程运行期间点击任一 CLI 快捷按钮或派发任务将禁止覆盖并明确提示当前正在运行的进程；
  - **全局视觉统一**：采用统一的主题皮肤体系（支持浅色/白色、深色/黑色及其他扩展皮肤）；左侧品牌图标采用极简纯线稿 Ω 标志（无底色方框）；内嵌真实交互终端（`xterm.js`）同步适配当前界面皮肤配色。

### 3.2 极简划词悬浮栏与双向面板联动
- **正文选中上方悬浮栏（严格精简为 3 项，固定顺序，划词即现）**：
  1. **`复制`**：复制选中原文；
  2. **`引用`**：直接将选中段落带文档位置定位发送到右侧 `Chat` 对话框；
  3. **`想法`**：为选中段落添加带原文定位锚点的附属批注/想法。
- **AI 回复选中上方悬浮栏**：选中即弹出 `复制` · `摘录到想法`，支持直接将选中段落摘录添加到当前课程的「想法」中（不记录对话定位）。
- **`Chat` ↔ 主面板（精准定位引用）**：
  - 通过右键 `引用` 将正文段落连同文档标识与坐标发给 `Chat`；
  - `Chat` 回复中的引用锚点可点击，反向实时滚动并高亮定位到主面板对应文档/章节位置。
- **`Terminal` ↔ 主面板（真实交互接管 + 实时操控）**：
  - 前端嵌入真实交互终端（`xterm.js` + 后端 WebSocket PTY），运行本机 Shell，可直接启动并随时人工接管 `claude`（Claude Code）、`codex`（Codex CLI）、`agy`（Antigravity CLI）等会话。
  - **终端实时控制主面板的稳健通道**（不做脆弱的终端文本解析）：
    1. **文件热同步（File Watcher → SSE/WS）**：CLI 修改本地章节、笔记或题库文件后，后端监听变更并推送前端实时刷新；
    2. **本地控制命令桥（Control CLI / HTTP → SSE/WS）**：本地服务暴露极简控制接口/命令（如打开指定章节、跳转文档位置、高亮锚点），CLI Agent 在终端里直接调用即可驱动主面板实时定位与切换。

### 3.3 设置系统（Settings）
- **浏览记忆**：自动记住上次停留的设置分区（常规 / 外观 / 模型注册 / 关于）及各分区的滚动位置，切出设置页再切回时自动恢复原位，不重置回默认入口。
- **常规（General）**：
  - 支持配置**默认课程路径**、**默认知识库路径**与**默认练习题路径**（默认指向 `/Users/lucius/projects/data/{courses,kb,questions}`，可随时修改并立即生效）；
  - 所有磁盘文件夹与文件名统一采用**纯 ASCII 编码/哈希命名**（`course_<id>/`、`kb_<id>/`、`q_<id>/`、`ch01_<id>.json`），避免路径含中文导致终端 CLI 或脚本引用出错，应用界面内始终展示用户设定的显示名称；
  - 课程、知识库、练习题库均支持**一键打开本地文件夹**与**独立刷新同步本地目录**；若本地文件夹在未刷新前已消失，操作该条目或打开本地目录时直接报错提醒。
- **外观（Appearance）**：
  - 颜色主题：极简 3 种子色（背景 / 前景 / 强调色）自动派生全站与 `xterm.js` 配色，内置 6 套简洁明亮美式现代预设与「Markdown 分层配色」开关；
  - 界面尺寸与字号：一行一个属性，均同时支持滑动条与仅限整数输入框（界面整体尺寸 `%`、**内容块宽度 `50%`–`100%`**（默认 `50%`，`100%` 仅留窄边距；窗口变窄时优先压缩两侧留白再缩放内容块）、界面字号 `px`、阅读区字号 `px`、代码与终端字号 `px`）；
  - 字体主题：支持多套正文与等宽代码字体主题预设；
  - 代码主题：所有预注册的代码高亮主题全部内置打包（离线开箱即用，不依赖外网拉取）；
  - 预留扩展位：**桌宠（Desktop Pet）**（后续阶段再加入，配置结构与 UI 入口预留）。
- **模型注册（Model & Engine Registry）**：
  - 顶部提供统一的**「当前使用模型（Active Model）」**主选择器，无缝覆盖所有已注册的 **Direct API 模型**与本机检测到的 **CLI Agent 引擎（`agy` / `codex` / `claude`）**，并在工作台顶栏展示当前激活模型角标（点击直达切换）；选择 CLI 时**不要求填写任何 API Key**；
  - 当选中 CLI 引擎时，支持两种执行媒介随时切换：
    1. **后台静默流式（Headless CLI）**：后端直接调用官方非交互 CLI（`agy -p` / `claude -p` / `codex exec`）流式输出并自动完成格式清洗与全章审计；
    2. **经由右侧终端执行（Terminal PTY）**：后端将完整 RAG 与 Schema 要求写入课程任务文件，自动在右侧 `xterm.js` 终端启动原生交互 CLI（如 `agy -i` / `codex` / `claude`），全程可见执行与验算并随时支持人工接管，落盘后经 `watcher` 自动热同步主阅读页与题库；
  - 支持在选中 CLI 时可选为伴读 `Chat` 单独指定低延迟 Direct API，亦保留可折叠的按任务角色分别绑定高级选项；
  - 集中注册与管理 Direct API Provider（Base URL、API Key、模型列表）及本机 CLI 检测状态与一键设为当前模型。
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
        ├── chapters/           # 每章独立子目录（块文件与该章交互 HTML 隔离存放）
        │   └── ch01_<id>/
        │       ├── chapter.json
        │       └── html/
        │           └── ch01_<block_id>.html
        ├── questions/          # 每道题独立文件（含可扩展属性 + 题干/交互/想法/答案子块）
        │   └── q_<id>/question.json
        └── ideas/              # 课程想法批注（正文锚点批注 + AI 回复摘录）
            └── ideas.json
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
- **章节块级生成、编辑与 HTML 查看**：
  - `POST /api/chapters/{id}/generate`（SSE，先规划块目录再串行逐块生成、类型隔离清洗与全章审计）
  - `POST /api/chapters/{id}/blocks/insert`（SSE，支持在任意位置按 AI 规划或手动方式插入新块）
  - `POST /api/blocks/{block_id}/regenerate`（SSE，单块独立重生成并支持切换块类型）
  - `PATCH /api/blocks/{block_id}` / `DELETE /api/blocks/{block_id}`（编辑块元信息/类型/正文、删除块并重排索引）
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
