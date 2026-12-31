"""Right-terminal PTY task dispatch bridge for native CLI agents (agy / claude / codex)."""

from __future__ import annotations

import asyncio
import json
import shlex
import shutil
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from organon.db.connection import Database
from organon.kb.retriever import KBService
from organon.models.settings import AppSettings
from organon.services.chapter_service import ChapterService
from organon.services.course_service import DIFFICULTY_LABELS, CourseService
from organon.services.question_service import (
    QUESTION_TYPE_LABELS,
    QuestionService,
    compute_difficulty_plan,
    compute_type_plan,
)
from organon.storage.course_fs import CourseFS, atomic_write_text

CLITaskKind = Literal["outline", "chapter", "block_regen", "block_insert", "questions"]


def build_interactive_cli_command(cli_command: str, workdir: Path, prompt: str) -> str:
    """Build a safe shell command to launch the native interactive CLI inside xterm.js PTY."""
    quoted_dir = shlex.quote(str(workdir))
    quoted_prompt = shlex.quote(prompt)
    cmd = cli_command.strip()
    if cmd == "agy":
        return f"cd {quoted_dir} && agy -i {quoted_prompt}"
    if cmd in {"claude", "codex", "gemini", "qwen"}:
        return f"cd {quoted_dir} && {cmd} {quoted_prompt}"
    if cmd == "opencode":
        return f"cd {quoted_dir} && opencode run {quoted_prompt}"
    if cmd == "aider":
        return f"cd {quoted_dir} && aider --message {quoted_prompt}"
    return f"cd {quoted_dir} && {shlex.quote(cmd)} {quoted_prompt}"


class CLITerminalService:
    def __init__(
        self,
        db: Database,
        course_fs: CourseFS,
        kb: KBService,
        course_service: CourseService,
        chapter_service: ChapterService,
        question_service: QuestionService,
    ) -> None:
        self.db = db
        self.course_fs = course_fs
        self.kb = kb
        self.course_service = course_service
        self.chapter_service = chapter_service
        self.question_service = question_service

    async def prepare_task(
        self,
        task_kind: CLITaskKind,
        settings: AppSettings,
        course_id: str,
        chapter_id: str | None = None,
        block_id: str | None = None,
        params: dict[str, Any] | None = None,
        cli_override: str | None = None,
    ) -> dict[str, Any]:
        opts = params or {}
        bindings = settings.models.bindings
        selected = bindings.preferred_cli if bindings.use_role_overrides else bindings.active_cli
        cli = (cli_override or selected).strip()
        if not cli:
            raise ValueError("请先选择 CLI 模型")
        reg = next(
            (
                a
                for a in settings.models.registered_cli_agents
                if a.command == cli or a.id == cli
            ),
            None,
        )
        if reg:
            cli = reg.command
        resolved = shutil.which(cli) or (reg.path if reg and Path(reg.path).is_file() else None)
        if not resolved:
            raise RuntimeError(
                f"本机 PATH 中未检测到 CLI「{cli}」，"
                "请在「设置 → 模型」重新扫描或切换其他模型。"
            )

        course = self.course_service.require_course_folder(course_id)
        course_dir = self.course_fs.course_dir(course["slug"])
        tasks_dir = course_dir / ".organon_tasks"
        tasks_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(UTC).strftime("%Y%m%d_%H%M%S")
        short_uid = uuid.uuid4().hex[:6]

        if task_kind == "outline":
            if course["outline_protected"] and opts.get("existing_content") != "preserve":
                raise ValueError("课程已有内容，终端模式仅支持确认保留章节并更新概览")
            task_md, summary = await self._build_outline_task(course, course_dir, settings, opts)
            task_file = tasks_dir / f"task_outline_{stamp}_{short_uid}.md"
        elif task_kind == "chapter":
            if not chapter_id:
                raise ValueError("缺少 chapter_id")
            task_md, summary = await self._build_chapter_task(
                course, course_dir, chapter_id, settings, opts
            )
            task_file = tasks_dir / f"task_chapter_{stamp}_{short_uid}.md"
        elif task_kind == "block_regen":
            if not chapter_id or not block_id:
                raise ValueError("缺少 chapter_id 或 block_id")
            task_md, summary = await self._build_block_regen_task(
                course, course_dir, chapter_id, block_id, settings, opts
            )
            task_file = tasks_dir / f"task_block_regen_{stamp}_{short_uid}.md"
        elif task_kind == "block_insert":
            if not chapter_id:
                raise ValueError("缺少 chapter_id")
            task_md, summary = await self._build_block_insert_task(
                course, course_dir, chapter_id, settings, opts
            )
            task_file = tasks_dir / f"task_block_insert_{stamp}_{short_uid}.md"
        elif task_kind == "questions":
            if not chapter_id:
                raise ValueError("缺少 chapter_id")
            task_md, summary = await self._build_questions_task(
                course, course_dir, chapter_id, settings, opts
            )
            task_file = tasks_dir / f"task_questions_{stamp}_{short_uid}.md"
        else:
            raise ValueError(f"未知任务类型：{task_kind}")

        atomic_write_text(task_file, task_md)
        brief_prompt = (
            f"请先完整阅读任务文件 {task_file} ，严格按照其中的目标文件路径、"
            "JSON Schema 与质量要求完成生成并写入磁盘。"
        )
        shell_command = build_interactive_cli_command(
            cli if shutil.which(cli) else resolved, course_dir, brief_prompt
        )
        interactive_tui = cli.strip() in {"agy", "claude", "codex", "gemini", "qwen"}
        return {
            "cli": cli,
            "task_kind": task_kind,
            "task_file": str(task_file),
            "working_dir": str(course_dir),
            "shell_command": shell_command,
            "summary": summary,
            "auto_submit_enter": interactive_tui,
            "auto_submit_delay_ms": 1800 if interactive_tui else 0,
        }

    async def _gather_rag(
        self, course: dict[str, Any], query: str, settings: AppSettings, top_k: int | None = None
    ) -> str:
        cat_ids = course.get("mounted_category_ids", [])
        if not cat_ids:
            return "（当前课程未挂载知识库类别，请基于严谨的学科教材标准编写）"
        if settings.rag.auto_refresh_before_generation:
            await asyncio.to_thread(self.kb.sync_for_generation)
        hits = await self.kb.search(
            query=query,
            embedding_cfg=settings.models.embedding,
            category_ids=cat_ids,
            top_k=top_k if top_k is not None else settings.rag.top_k,
            enable_doc_diversity=settings.rag.enable_doc_diversity,
        )
        if not hits:
            return "（未检索到直接匹配的片段）"
        return "\n\n".join(
            f"- [{h['doc_title']} p.{h['page_start']} · {h['heading_path']}]\n"
            f"  {h['content'][:600]}"
            for h in hits
        )

    async def _build_outline_task(
        self,
        course: dict[str, Any],
        course_dir: Path,
        settings: AppSettings,
        opts: dict[str, Any],
    ) -> tuple[str, str]:
        instruction = str(opts.get("instruction", "")).strip()
        diff = course.get("difficulty", "intermediate")
        diff_desc = DIFFICULTY_LABELS.get(diff, diff)
        tocs = self.kb.get_tocs_for_categories(course["mounted_category_ids"])
        toc_context = json.dumps(tocs, ensure_ascii=False)[:5000] if tocs else ""
        course_json = course_dir / "course.json"

        md = f"""# Organon 终端 CLI 任务：生成课程大纲

- 课程 ID：`{course["id"]}`
- 课程名称：《{course["title"]}》
- 课程难度：`{diff}`（{diff_desc}）
- 课程简介：{course.get("brief") or "无"}
- 详细规划指令：{instruction or "请合理拆解 5~8 个循序渐进的硬核章节"}
- 目标写入文件：`{course_json}`

## 已挂载知识库目录参考
{toc_context[:5000] if toc_context else "（未挂载外部资料）"}

## 执行要求
1. 读取现有的 `{course_json}`，保留 `id`、`slug`、`title`、`brief`、
   `mounted_category_ids`、`tags`、`difficulty`、`settings`、`created_at` 等已有字段。
2. 更新 `overview_md`（课程总体概览 Markdown）与 `chapters` 数组
   （每章含 `id`、`course_id`、`chapter_number`、`title`、
   `summary_md`（120-220字详尽章节概述）、`status: "planned"`、`updated_at`）。
3. 写回 `{course_json}` 后，Organon 后台监听器将自动同步至 SQLite 并热刷新主界面。
"""
        if opts.get("existing_content") == "preserve":
            md = md.split("## 执行要求")[0] + (
                "## 执行要求\n只更新课程 JSON 的 overview_md。严格保留原有 chapters "
                "及全部其他字段，不要写入或删除任何其他文件。"
            )
        return md, f"已派发《{course['title']}》大纲规划任务至右侧终端"

    async def _build_chapter_task(
        self,
        course: dict[str, Any],
        course_dir: Path,
        chapter_id: str,
        settings: AppSettings,
        opts: dict[str, Any],
    ) -> tuple[str, str]:
        detail = self.chapter_service.get_chapter_detail(chapter_id)
        if detail is None:
            raise ValueError("Chapter not found")
        ch_dir = self.course_fs.chapter_dir(course["slug"], detail["chapter_number"], chapter_id)
        ch_dir.mkdir(parents=True, exist_ok=True)
        ch_json = ch_dir / "chapter.json"
        html_dir = ch_dir / "html"
        instruction = str(opts.get("instruction", "")).strip()
        rag = await self._gather_rag(
            course, f"{detail['title']} {detail['summary_md']}", settings, top_k=8
        )

        course_diff = course.get("difficulty", "intermediate")
        ch_num = int(detail["chapter_number"])
        from organon.services.chapter_service import (
            INTERACTIVE_THEME_CONTRACT,
            normalize_allowed_block_types,
        )

        raw_allowed = opts.get("allowed_block_types")
        allowed_types = normalize_allowed_block_types(
            raw_allowed if isinstance(raw_allowed, list) else None
        )
        type_rules: list[str] = []
        if "markdown" in allowed_types:
            type_rules.append(
                "   - `markdown`：按课程学科自适应编写精讲正文——理工/量化课含严谨推导"
                "（行内 `$...$`，独立 `$$...$$`）与非退化实例；人文/社科/文学/历史/语言课"
                "重文本细读、原著案例对照、理论脉络与反例质询，严禁硬造数值公式或矩阵；"
            )
        if "code" in allowed_types:
            type_rules.append(
                "   - `code`：纯代码实现或验证块（不要在 `content` 里包 Markdown 围栏；"
                "仅适用于编程/算法/计算类内容，非编程人文课严禁硬凑无意义脚本）；"
            )
        if "interactive" in allowed_types:
            type_rules.append(
                "   - `interactive`（每章至多 1 个）：纯自包含 HTML5 文档"
                "（`<!doctype html>` 到 `</html>`，零外部 CDN，禁止夹杂 Markdown 说明），"
                "交互形态贴合学科（理工可用参数/几何实验，人文可用叙事弧线/脉络对比/概念图谱），"
                "必须严格遵守下方 Organon 主题变量规范（使用 `--org-surface`、`--org-fg`、"
                "`--org-accent`、`--org-palette-1..4`、`--org-font-reading` 等变量，"
                "禁止硬编码杂色），并同步写入\n"
                f"     `{html_dir}/ch{ch_num:02d}_<block_id>.html`。\n"
                f"{INTERACTIVE_THEME_CONTRACT}"
            )
        allowed_summary = "、".join(f"`{t}`" for t in allowed_types)
        rules_text = "\n".join(type_rules)
        md = f"""# Organon 终端 CLI 任务：生成完整章节（分块 + 交互 + 推荐习题配置）

- 课程：《{course["title"]}》（ID: `{course["id"]}`，难度：`{course_diff}`）
- 章节：第 {ch_num} 章《{detail["title"]}》（ID: `{chapter_id}`）
- 章节概述：{detail["summary_md"]}
- 本章允许的内容块类型（严格遵守，严禁生成未勾选类型）：{allowed_summary}
- 额外要求：{instruction or "无"}
- 目标章节文件：`{ch_json}`
- 交互 HTML 目录（严格隔离在本章目录下）：`{html_dir}`

## 参考知识库片段
{rag[:4500]}

## 严格编写与格式隔离要求
1. 规划 4~6 个有序同质化内容块（`blocks`），每个块的 `block_type` 只能从 {allowed_summary} 中选择：
{rules_text}
2. 每个块必须包含完整字段：
   - `id`（12位十六进制）、`chapter_id`: `"{chapter_id}"`、`ord`（0,1,2...）、
     `block_type`（`markdown|code|interactive`）、
     `short_title`（6-16字精简中文目录名，严禁用文件名）、`summary`（1-2句简介）、
     `content`、`meta`（含 `title`、`short_title`、`summary`，
     代码块含 `language`，交互块含 `html_filename`）。
3. 同步填写 `quiz_preset`（严禁填题目方向）：
   - `difficulty`（`easy|medium|hard|expert`）、`count`（默认 `10`）、
     `question_types`（从 `choice|calculation|short_answer|essay|interactive` /
     `code|proof|feynman|synthesis` 中选 2~4 项）、`rationale`。
4. 将完整 JSON 写入 `{ch_json}`（`status` 设为 `"ready"`），
   写盘后 Organon 会自动同步数据库并热刷新页面。
"""
        return md, f"已派发第 {detail['chapter_number']} 章《{detail['title']}》生成任务至右侧终端"

    async def _build_block_regen_task(
        self,
        course: dict[str, Any],
        course_dir: Path,
        chapter_id: str,
        block_id: str,
        settings: AppSettings,
        opts: dict[str, Any],
    ) -> tuple[str, str]:
        detail = self.chapter_service.get_chapter_detail(chapter_id)
        if detail is None:
            raise ValueError("Chapter not found")
        target_blk = next((b for b in detail["blocks"] if b["id"] == block_id), None)
        if target_blk is None:
            raise ValueError("Block not found")
        ch_dir = self.course_fs.chapter_dir(course["slug"], detail["chapter_number"], chapter_id)
        ch_json = ch_dir / "chapter.json"
        target_type = str(opts.get("block_type") or target_blk["block_type"])
        instruction = str(opts.get("instruction", "")).strip()

        from organon.services.chapter_service import INTERACTIVE_THEME_CONTRACT

        html_target = ch_dir / "html" / f"ch{detail['chapter_number']:02d}_{block_id}.html"
        theme_hint = f"\n{INTERACTIVE_THEME_CONTRACT}\n" if target_type == "interactive" else ""
        md = f"""# Organon 终端 CLI 任务：局部重写单个内容块

- 章节：第 {detail["chapter_number"]} 章《{detail["title"]}》
- 目标章节文件：`{ch_json}`
- 目标块 ID：`{block_id}`（原标题：{target_blk["short_title"]}）
- 目标块类型：`{target_type}`（`markdown | code | interactive`）
- 用户重写指令：{instruction or "提升清晰度、学科严谨性与典型案例质量"}

## 执行要求
1. 读取 `{ch_json}`，结合前序块上下文，仅重写 `id == "{block_id}"` 的内容块。
2. 严格遵守类型格式隔离：若为 `interactive`，输出纯 HTML5 文档并同步写入
   `{html_target}`，保持中文 `short_title` 与 `summary`。{theme_hint}
3. 写回 `{ch_json}`，Organon 将自动热刷新该章节视图。
"""
        return md, f"已派发单块重写任务（{target_blk['short_title']}）至右侧终端"

    async def _build_block_insert_task(
        self,
        course: dict[str, Any],
        course_dir: Path,
        chapter_id: str,
        settings: AppSettings,
        opts: dict[str, Any],
    ) -> tuple[str, str]:
        detail = self.chapter_service.get_chapter_detail(chapter_id)
        if detail is None:
            raise ValueError("Chapter not found")
        ch_dir = self.course_fs.chapter_dir(course["slug"], detail["chapter_number"], chapter_id)
        ch_json = ch_dir / "chapter.json"
        after_ord = int(opts.get("after_ord", -1))
        insert_pos = max(0, min(after_ord + 1, len(detail["blocks"])))
        btype = str(opts.get("block_type", "markdown"))
        short_title = str(opts.get("short_title", "")).strip()
        prompt = str(opts.get("prompt", "")).strip()
        new_id = uuid.uuid4().hex[:12]

        from organon.services.chapter_service import INTERACTIVE_THEME_CONTRACT

        html_target = ch_dir / "html" / f"ch{detail['chapter_number']:02d}_{new_id}.html"
        theme_hint = f"\n{INTERACTIVE_THEME_CONTRACT}\n" if btype == "interactive" else ""
        md = f"""# Organon 终端 CLI 任务：在章节中插入新内容块

- 章节：第 {detail["chapter_number"]} 章《{detail["title"]}》
- 目标章节文件：`{ch_json}`
- 插入位置：`blocks` 数组索引 `{insert_pos}`（插入后重新顺排所有块的 `ord = 0..N-1`）
- 新块 ID：`{new_id}`
- 新块类型：`{btype}`
- 期望标题：{short_title or "请拟定 6-16 字精简中文标题"}
- 期望生成内容：{prompt or "补充衔接本节的精讲或示例"}

## 执行要求
1. 读取 `{ch_json}`，确保新块与前后块记号连贯。
2. 严格按 `{btype}` 格式编写内容（`interactive` 则同时将纯 HTML5 写入
   `{html_target}`）。{theme_hint}
3. 将新块插入索引 `{insert_pos}` 并更新 `ord`，写回 `{ch_json}`，Organon 将自动热刷新。
"""
        return md, f"已派发插入新块任务（第 {insert_pos + 1} 位 · {btype}）至右侧终端"

    async def _build_questions_task(
        self,
        course: dict[str, Any],
        course_dir: Path,
        chapter_id: str,
        settings: AppSettings,
        opts: dict[str, Any],
    ) -> tuple[str, str]:
        detail = self.chapter_service.get_chapter_detail(chapter_id)
        if detail is None:
            raise ValueError("Chapter not found")
        if not detail.get("blocks"):
            raise ValueError("必须先生成本章文档才能生成练习题")

        direction = str(opts.get("direction", "")).strip()
        tier = str(opts.get("difficulty", "medium")).strip().lower()
        count = max(1, min(int(opts.get("count", 10)), 30))
        qtypes = opts.get("question_types") or ["choice", "calculation", "short_answer"]
        diff_plan = compute_difficulty_plan(tier, count)
        type_plan = compute_type_plan(qtypes, count)

        self.question_service.compact_chapter_rounds(chapter_id)
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(round_number), 0) AS max_r "
                "FROM question_units WHERE chapter_id = ?",
                (chapter_id,),
            ).fetchone()
            next_round = int(row["max_r"]) + 1 if row else 1

        slots = [
            {
                "index": i + 1,
                "id": uuid.uuid4().hex[:12],
                "difficulty": diff_plan[i],
                "question_type": type_plan[i],
                "type_desc": QUESTION_TYPE_LABELS.get(type_plan[i], type_plan[i]),
            }
            for i in range(count)
        ]
        rag = await self._gather_rag(
            course, f"{detail['title']} {detail['summary_md']} {direction}", settings, top_k=8
        )
        ch_json = self.course_fs.chapter_dir(
            course["slug"], detail["chapter_number"], chapter_id
        ) / "chapter.json"
        q_root = self.question_service.questions_dir

        md = f"""# Organon 终端 CLI 任务：命制并审校章节练习题（第 {next_round} 轮）

- 课程：《{course["title"]}》（ID: `{course["id"]}`）
- 章节：第 {detail["chapter_number"]} 章《{detail["title"]}》（ID: `{chapter_id}`）
- 章节文档位置：`{ch_json}`（可先阅读全章内容以确保覆盖全部重点）
- 题目输出根目录：`{q_root}`
- 本轮轮次：`round_number = {next_round}`
- 每道题必须写入相同的 `extra_meta.round_id` 值 `{uuid.uuid4().hex}`，导入时按此标识动态排轮。
- 用户出题方向：{direction or "全面覆盖本章核心内容"}
- 难度档位：`{tier}`，共 `{count}` 题

## 严格槽位清单（每题独立建目录 `{q_root}/q_<id>/question.json`）
```json
{json.dumps(slots, ensure_ascii=False, indent=2)}
```

## 教材 RAG 参考
{rag[:4000]}

## 命制与审校硬要求
仅在逐题完成核验且结果通过时，才将对应题目的 review.verified 设为 true 并记录实际核验结果。
1. **学科自适应核验**：
   - 若为理工/数学/CS/量化类题目，务必校验所有数值、公式推导与边界条件确保精确自洽
     （必要时用代码验算，矩阵/数值题优先采用非退化实例）；
   - 若为人文/文学/历史/哲学/社科/语言类题目，聚焦文本细读、原著案例对照、理论脉络与
     反例质询，严禁强行编造数值模拟、量化打分公式、矩阵或无意义的脚本。
2. 每道题尽量设计 2~4 个递进小问（梯度曲线）；可来自教材 RAG、原创或混合
   （`extra_meta.source_mode` 标注 `rag|llm|hybrid`）。
3. 若 `question_type == "interactive"`，题目必须依赖贴合学科的交互 HTML
   （如参数实验、叙事弧线、脉络对比或概念图谱），将纯净 HTML5 写入 `blocks` 的
   `{{"type": "interactive", "content": "..."}}` 及 `{q_root}/q_<id>/interactive.html`。
4. 每道题的 `question.json` 必须包含：`id`, `course_id`, `chapter_id`,
   `chapter_number`, `round_number`, `question_type`, `title`, `difficulty`,
   `status: "todo"`, `flagged: false`, `answer_revealed: false`,
   `knowledge_points`, `extra_meta`（须包含 `round_id`、`source_mode`、以及
   `hint_md`——2~3 条循序渐进的思考提示 Markdown 列表，只点拨思路与易错点，
   严禁剧透最终答案或正确选项字母）, `blocks`（含 `stem`、[可选 `interactive`]、
   `answer`、`idea`——注意 `idea` 块是用户的空白笔记区，`content` 必须留空 `""`，
   严禁写入任何文字）,
   `review: {{"verified": false, "notes": "待核验"}}`,
   `updated_at`。
5. 写入完成后，Organon 后台监听器会自动导入题库并热刷新前端。
"""
        summary = (
            f"已派发第 {detail['chapter_number']} 章第 {next_round} 轮"
            f"（{count} 题）出题任务至右侧终端"
        )
        return md, summary
