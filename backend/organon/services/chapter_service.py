"""On-demand block-by-block chapter streaming, strict format sanitization, audit & block CRUD."""

from __future__ import annotations

import asyncio
import json
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import aclosing
from datetime import UTC, datetime
from typing import Any

from organon.db.connection import Database
from organon.kb.retriever import KBService
from organon.models.settings import AppSettings
from organon.providers.llm import (
    BaseLLMProvider,
    LLMMessage,
    extract_json_payload,
    resolve_llm_provider,
)
from organon.services.course_service import CourseService
from organon.storage.course_fs import CourseFS, atomic_write_json, read_json


def sanitize_code_content(raw: str) -> str:
    """Extract pure source code, stripping outer markdown fences and trailing prose."""
    text = raw.strip()
    fence = re.search(r"```[a-zA-Z0-9_+-]*\s*\n([\s\S]*?)```", text)
    if fence:
        return fence.group(1).strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].strip().startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        return "\n".join(lines).strip()
    return text


def sanitize_html_content(raw: str, title: str = "Interactive Demo") -> str:
    """Strictly extract pure HTML5 document; strip any markdown fences or trailing prose."""
    text = raw.strip()

    # 1. If there is a fenced html block, extract it first
    html_fence = re.search(r"```(?:html|htm)?\s*\n([\s\S]*?)```", text, flags=re.IGNORECASE)
    if html_fence and ("<" in html_fence.group(1)):
        text = html_fence.group(1).strip()

    # 2. Slice strictly from <!doctype html or <html to the LAST </html>
    start_match = re.search(r"<!doctype\s+html|<html[\s>]", text, flags=re.IGNORECASE)
    end_matches = list(re.finditer(r"</html>", text, flags=re.IGNORECASE))
    if start_match and end_matches:
        return text[start_match.start() : end_matches[-1].end()].strip()

    if start_match:
        sliced = text[start_match.start() :].strip()
        # Drop any trailing markdown fence + explanation after body/script if model forgot </html>
        fence_cut = re.search(r"\n```[\s\S]*$", sliced)
        if fence_cut:
            sliced = sliced[: fence_cut.start()].strip()
        if not sliced.lower().endswith("</html>"):
            if "</body>" not in sliced.lower():
                sliced += "\n</body>"
            sliced += "\n</html>"
        return sliced

    # 3. Fallback: strip trailing markdown sections & wrap fragment into clean HTML5 shell
    cleaned = re.sub(r"```[a-zA-Z0-9_+-]*", "", text).strip()
    cleaned = re.sub(r"\n---\s*\n[\s\S]*$", "", cleaned).strip()
    cleaned = re.sub(r"\n#{1,4}\s+[\s\S]*$", "", cleaned).strip()
    return (
        "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n"
        "<meta charset=\"UTF-8\" />\n"
        f"<title>{title}</title>\n"
        "<style>body{margin:0;padding:16px;font-family:var(--org-font-reading,-apple-system,sans-serif);"
        "background:var(--org-surface,#ffffff);color:var(--org-fg,#1f2328);"
        "line-height:var(--org-line-height,1.75);}</style>\n"
        "</head>\n<body>\n"
        f"{cleaned}\n"
        "</body>\n</html>"
    )


INTERACTIVE_THEME_CONTRACT = (
    "【Organon 统一主题与配色约束（强制遵守）】\n"
    "宿主会在渲染时自动向 `:root` 注入以下 CSS 变量，并在用户切换主题时实时更新；"
    "你必须直接使用这些变量，严禁硬编码刺眼的冷蓝/彩虹色（如 `#2563eb`/`#3b82f6`/`#f8fafc`）、"
    "严禁覆盖页面大背景/全局字体/行距：\n"
    "- 页面与层级背景：`var(--org-surface)`（主画布/卡片）、`var(--org-bg)`（外层浅底）、"
    "`var(--org-surface-subtle)`（次级面板/控制栏）\n"
    "- 文字与边框：`var(--org-fg)`（主文字）、`var(--org-muted)`（次级说明/坐标轴）、"
    "`var(--org-border)`（常规边框）、`var(--org-border-strong)`（强调边框）\n"
    "- 主题主色（按钮/选中态/核心高亮）：`var(--org-accent)`、`var(--org-accent-fg)`"
    "（主色上的反白字）、`var(--org-accent-soft)`（主色极浅底）、"
    "`var(--org-accent-ring)`（主色浅边框）\n"
    "- 受控四色数据色板（用于多曲线/多向量/多节点对比，禁止引入色板以外的杂色）：\n"
    "  `var(--org-palette-1)`（主色）、`var(--org-palette-2)`（青灰）、"
    "`var(--org-palette-3)`（暖赭）、`var(--org-palette-4)`（灰紫），"
    "对应浅底 `var(--org-palette-1-soft)` ~ `var(--org-palette-4-soft)`\n"
    "- 字体与排版：`var(--org-font-reading)`（正文）、`var(--org-font-ui)`（控件）、"
    "`var(--org-font-mono)`（数值/代码）、`var(--org-size-reading)`、"
    "`var(--org-line-height)`、`var(--org-radius)`\n"
    "- 若使用 `<canvas>` 绘图，请通过 "
    "`getComputedStyle(document.documentElement).getPropertyValue('--org-accent')` "
    "动态读取上述变量，并监听 `window.addEventListener('organon-theme-change', redraw)` "
    "在切换主题时自动重绘。"
)


def sanitize_markdown_content(raw: str) -> str:
    """Strip accidental outer ```markdown wrapper and repair unmatched display $$ fences."""
    text = raw.strip()
    if re.match(r"^```(?:markdown|md)\s*\n", text, flags=re.IGNORECASE):
        lines = text.splitlines()
        if lines and lines[-1].strip() == "```":
            text = "\n".join(lines[1:-1]).strip()
        else:
            # Strip opening ```markdown fence if model forgot to close it
            text = "\n".join(lines[1:]).strip()
    # Check balanced standalone $$ blocks (ignore inline inside code fences)
    outside_code = re.sub(r"```[\s\S]*?```", "", text)
    if outside_code.count("$$") % 2 == 1:
        text = f"{text}\n$$"
    return text


def sanitize_block_content(block_type: str, raw: str, title: str = "") -> str:
    if block_type == "interactive":
        return sanitize_html_content(raw, title=title or "Interactive Demo")
    if block_type == "code":
        return sanitize_code_content(raw)
    return sanitize_markdown_content(raw)


def _derive_summary(block_type: str, content: str, fallback: str = "") -> str:
    if fallback.strip():
        return fallback.strip()
    if block_type == "interactive":
        return "交互式可视化演示块，可通过拖动或调节参数直观观察概念变化。"
    if block_type == "code":
        first_comment = next(
            (
                ln.lstrip("#/ ").strip()
                for ln in content.splitlines()[:5]
                if ln.strip().startswith(("#", "//"))
            ),
            "",
        )
        return first_comment or "可运行代码示例块，可一键复制或发送至右侧终端。"
    plain = re.sub(r"[#*`>$_\\]+", " ", content)
    plain = re.sub(r"\s+", " ", plain).strip()
    return plain[:110] + ("…" if len(plain) > 110 else "")


def _format_block_row(
    row: Any,
    chapter_title: str = "",
    course_id: str = "",
) -> dict[str, Any]:
    meta = json.loads(row["meta_json"]) if row["meta_json"] else {}
    btype = str(row["block_type"])
    content = str(row["content"])
    title = str(meta.get("title") or meta.get("short_title") or f"Block {int(row['ord']) + 1}")
    short_title = str(meta.get("short_title") or title).strip()
    summary = _derive_summary(btype, content, str(meta.get("summary") or ""))
    meta["title"] = title
    meta["short_title"] = short_title
    meta["summary"] = summary
    return {
        "id": row["id"],
        "chapter_id": row["chapter_id"],
        "course_id": course_id,
        "chapter_title": chapter_title,
        "ord": int(row["ord"]),
        "block_type": btype,
        "short_title": short_title,
        "summary": summary,
        "content": content,
        "meta": meta,
        "updated_at": row["updated_at"],
    }


def _build_prior_context_entry(
    ord_idx: int,
    block_type: str,
    short_title: str,
    summary: str,
    content: str,
) -> str:
    """High-density context digest so subsequent blocks see prior definitions and notation."""
    if block_type == "interactive":
        snippet = f"(已生成交互 HTML 演示：{short_title}；摘要：{summary})"
    elif block_type == "code":
        snippet = content[:900]
    else:
        snippet = content[:1400]
    return (
        f"--- 前序块 #{ord_idx + 1} [{block_type}] {short_title} ---\n"
        f"简介：{summary}\n"
        f"内容摘录：\n{snippet}"
    )


SUPPORTED_BLOCK_TYPES: tuple[str, ...] = ("markdown", "code", "interactive")

BLOCK_TYPE_PLAN_GUIDES: dict[str, str] = {
    "markdown": (
        '- "markdown"：核心概念精讲、机制/脉络剖析与案例对照'
        "（理工/量化课含严谨推导与非退化实例；人文/社科/语言课重文本细读与理论辨析）"
    ),
    "code": (
        '- "code"：独立可运行代码实现或算法验证块（纯代码，不混写大段散文；'
        "仅在适合编程/算法/计算类内容时规划，人文/文学/历史等非编程课严禁硬凑无意义脚本）"
    ),
    "interactive": (
        '- "interactive"：轻量自包含 HTML5 交互可视化块（每章至多 1 个，贴合学科形态，'
        "如理工的几何/参数实验或人文的叙事弧线/脉络对比/概念图谱，不适合可省略）"
    ),
}


def normalize_allowed_block_types(raw: list[str] | None) -> list[str]:
    if not raw:
        return list(SUPPORTED_BLOCK_TYPES)
    seen: list[str] = []
    for item in raw:
        key = str(item).strip().lower()
        if key in SUPPORTED_BLOCK_TYPES and key not in seen:
            seen.append(key)
    return seen or list(SUPPORTED_BLOCK_TYPES)


_STEM_CODE_HINTS = (
    "算法", "编程", "代码", "程序", "数据结构", "计算机", "深度学习", "机器学习", "神经网络",
    "量化", "金融工程", "数值", "矩阵", "线性代数", "微积分", "概率", "统计", "优化", "物理",
    "python", "c++", "rust", "java", "javascript", "sql", "ml", "ai", "llm", "rl",
)
_HUMANITIES_HINTS = (
    "文学", "评论", "叙事", "小说", "诗歌", "戏剧", "历史", "哲学", "美学", "伦理", "社会学",
    "政治", "法学", "心理", "宗教", "神话", "语言", "古汉语", "写作", "传播", "艺术", "电影",
)


def infer_recommended_block_types(
    course_title: str = "",
    course_brief: str = "",
    chapter_title: str = "",
    chapter_summary: str = "",
) -> list[str]:
    """Heuristic fallback for legacy chapters created before outline block pre-selection."""
    hay = f"{course_title} {course_brief} {chapter_title} {chapter_summary}".lower()
    has_stem = any(k in hay for k in _STEM_CODE_HINTS)
    has_hum = any(k in hay for k in _HUMANITIES_HINTS)
    if has_hum and not has_stem:
        return ["markdown", "interactive"]
    if has_stem:
        return ["markdown", "code", "interactive"]
    return ["markdown"]


class ChapterBusyError(RuntimeError):
    """A generation already owns this chapter."""


class ChapterService:
    def __init__(
        self,
        db: Database,
        course_fs: CourseFS,
        kb: KBService,
        course_service: CourseService,
    ) -> None:
        self.db = db
        self.course_fs = course_fs
        self.kb = kb
        self.course_service = course_service

    def recover_interrupted_generations(self) -> None:
        # A replacement never changed the previous ready snapshot. A first run may
        # have left a partial snapshot marked generating, which must remain a draft.
        with self.db.session() as conn:
            rows = conn.execute(
                "SELECT ch.id, c.slug FROM chapters ch JOIN courses c ON c.id=ch.course_id "
                "WHERE ch.status='generating'"
            ).fetchall()
            for row in rows:
                status = "planned"
                try:
                    path = self.course_fs.find_chapter_file(row["slug"], row["id"])
                    snapshot = read_json(path) if path else None
                    if path and isinstance(snapshot, dict) and snapshot.get("id") == row["id"]:
                        if snapshot.get("status") == "ready" and snapshot.get("blocks"):
                            status = "ready"
                        elif snapshot.get("status") == "generating":
                            atomic_write_json(path, {**snapshot, "status": "planned"})
                except (OSError, ValueError):
                    pass
                conn.execute("UPDATE chapters SET status=? WHERE id=?", (status, row["id"]))

    def _check_block_edit(self, chapter_id: str) -> None:
        with self.db.session() as conn:
            row = conn.execute("SELECT status FROM chapters WHERE id=?", (chapter_id,)).fetchone()
        if not row or row["status"] == "generating":
            raise ChapterBusyError("章节已移除或正在生成，无法写入内容块")

    def get_chapter_detail(self, chapter_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            ch = conn.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
            if ch is None:
                return None
            course_row = conn.execute(
                "SELECT title, brief, difficulty FROM courses WHERE id = ?", (ch["course_id"],)
            ).fetchone()
            blocks = conn.execute(
                "SELECT * FROM chapter_blocks WHERE chapter_id = ? ORDER BY ord ASC",
                (chapter_id,),
            ).fetchall()

        formatted_blocks = [
            _format_block_row(b, chapter_title=ch["title"], course_id=ch["course_id"])
            for b in blocks
        ]
        raw_preset = (
            json.loads(ch["quiz_preset_json"])
            if "quiz_preset_json" in ch.keys() and ch["quiz_preset_json"]
            else {}
        )
        course_diff = (
            str(course_row["difficulty"])
            if course_row is not None and "difficulty" in course_row.keys()
            else "intermediate"
        )
        from organon.services.question_service import normalize_quiz_preset

        quiz_preset = normalize_quiz_preset(
            raw_preset, course_difficulty=course_diff, blocks=formatted_blocks
        )

        raw_rec = (
            raw_preset.get("recommended_block_types") if isinstance(raw_preset, dict) else None
        )
        if isinstance(raw_rec, list) and raw_rec:
            recommended_block_types = normalize_allowed_block_types(raw_rec)
        else:
            recommended_block_types = infer_recommended_block_types(
                course_title=str(course_row["title"]) if course_row is not None else "",
                course_brief=str(course_row["brief"]) if course_row is not None else "",
                chapter_title=str(ch["title"] or ""),
                chapter_summary=str(ch["summary_md"] or ""),
            )

        return {
            "id": ch["id"],
            "course_id": ch["course_id"],
            "chapter_number": ch["chapter_number"],
            "title": ch["title"],
            "summary_md": ch["summary_md"],
            "status": ch["status"],
            "quiz_preset": quiz_preset,
            "recommended_block_types": recommended_block_types,
            "updated_at": ch["updated_at"],
            "blocks": formatted_blocks,
        }

    def sync_chapter_disk(self, chapter_id: str) -> None:
        detail = self.get_chapter_detail(chapter_id)
        if detail is None:
            return
        course = self.course_service.get_course(detail["course_id"])
        if course is None:
            return
        self.course_fs.write_chapter(course["slug"], detail)

    def audit_chapter_blocks(self, chapter_id: str) -> dict[str, Any]:
        """Post-generation deterministic audit & auto-repair of all blocks in a chapter."""
        detail = self.get_chapter_detail(chapter_id)
        if detail is None:
            return {"fixed": 0, "issues": []}
        course = self.course_service.get_course(detail["course_id"])
        if course is None:
            return {"fixed": 0, "issues": []}

        fixed = 0
        issues: list[str] = []
        now = datetime.now(UTC).isoformat()

        for blk in detail["blocks"]:
            btype = blk["block_type"]
            orig = blk["content"]
            cleaned = sanitize_block_content(btype, orig, title=blk["short_title"])
            if cleaned != orig:
                fixed += 1
                issues.append(f"已自动净化块「{blk['short_title']}」({btype}) 的格式残留")
                with self.db.session() as conn:
                    conn.execute(
                        "UPDATE chapter_blocks SET content = ?, updated_at = ? WHERE id = ?",
                        (cleaned, now, blk["id"]),
                    )
                if btype == "interactive" and blk["meta"].get("html_filename"):
                    self.course_fs.write_chapter_html(
                        course["slug"],
                        detail["chapter_number"],
                        detail["id"],
                        str(blk["meta"]["html_filename"]),
                        cleaned,
                    )
            elif btype == "interactive" and blk["meta"].get("html_filename"):
                # Ensure html file exists inside this chapter's own html/ directory
                fname = str(blk["meta"]["html_filename"])
                ch_path = self.course_fs.resolve_html_path(
                    course["slug"],
                    fname,
                    chapter_number=detail["chapter_number"],
                    chapter_id=detail["id"],
                    migrate_if_legacy=True,
                )
                if ch_path is None:
                    self.course_fs.write_chapter_html(
                        course["slug"],
                        detail["chapter_number"],
                        detail["id"],
                        fname,
                        cleaned,
                    )

        if fixed > 0:
            self.sync_chapter_disk(chapter_id)
        return {"fixed": fixed, "issues": issues}

    # ---------- Block CRUD (Edit Mode: Update, Delete, Insert) ----------

    def update_block(
        self,
        block_id: str,
        short_title: str | None = None,
        summary: str | None = None,
        block_type: str | None = None,
        content: str | None = None,
        language: str | None = None,
    ) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT * FROM chapter_blocks WHERE id = ?", (block_id,)
            ).fetchone()
        if row is None:
            return None

        detail = self.get_chapter_detail(row["chapter_id"])
        if detail is None:
            return None
        self._check_block_edit(detail["id"])
        course = self.course_service.require_course_folder(detail["course_id"])

        meta = json.loads(row["meta_json"]) if row["meta_json"] else {}
        next_type = (
            block_type
            if block_type in {"markdown", "code", "interactive"}
            else str(row["block_type"])
        )
        next_short = (
            short_title.strip()
            if short_title is not None and short_title.strip()
            else str(meta.get("short_title") or meta.get("title") or "内容块")
        )
        next_summary = (
            summary.strip()
            if summary is not None
            else str(meta.get("summary") or "")
        )
        next_content = (
            sanitize_block_content(next_type, content, title=next_short)
            if content is not None
            else str(row["content"])
        )

        meta["title"] = next_short
        meta["short_title"] = next_short
        meta["summary"] = next_summary
        if next_type == "code":
            meta["language"] = (language or str(meta.get("language") or "python")).strip()
        elif next_type == "interactive":
            fname = str(
                meta.get("html_filename") or f"ch{detail['chapter_number']:02d}_{block_id}.html"
            )
            meta["html_filename"] = fname
            self.course_fs.write_chapter_html(
                course["slug"],
                detail["chapter_number"],
                detail["id"],
                fname,
                next_content,
            )

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE chapter_blocks
                SET block_type = ?, content = ?, meta_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (next_type, next_content, json.dumps(meta, ensure_ascii=False), now, block_id),
            )
            conn.execute(
                "UPDATE chapters SET updated_at = ? WHERE id = ?", (now, detail["id"])
            )
            updated_row = conn.execute(
                "SELECT * FROM chapter_blocks WHERE id = ?", (block_id,)
            ).fetchone()

        self.sync_chapter_disk(detail["id"])
        self.course_service.sync_course_disk(course["id"])
        return _format_block_row(updated_row, detail["title"], course["id"])

    def clear_chapter_content(self, chapter_id: str) -> dict[str, Any] | None:
        """Delete generated blocks and HTMLs, and reset chapter to planned."""
        detail = self.get_chapter_detail(chapter_id)
        if detail is None:
            return None
        course = self.course_service.require_course_folder(detail["course_id"])

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._check_block_edit(chapter_id)
            conn.execute("DELETE FROM chapter_blocks WHERE chapter_id = ?", (chapter_id,))
            conn.execute(
                "UPDATE chapters SET status = 'planned', updated_at = ? WHERE id = ?",
                (now, chapter_id),
            )
            conn.execute(
                "UPDATE courses SET updated_at = ? WHERE id = ?",
                (now, course["id"]),
            )

        for blk in detail["blocks"]:
            if blk["block_type"] == "interactive" and blk["meta"].get("html_filename"):
                self.course_fs.delete_html(
                    course["slug"],
                    str(blk["meta"]["html_filename"]),
                    chapter_id=chapter_id,
                    chapter_number=detail["chapter_number"],
                )

        self.sync_chapter_disk(chapter_id)
        self.course_service.sync_course_disk(course["id"])
        return self.get_chapter_detail(chapter_id)

    def delete_block(self, block_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT * FROM chapter_blocks WHERE id = ?", (block_id,)
            ).fetchone()
        if row is None:
            return None

        detail = self.get_chapter_detail(row["chapter_id"])
        if detail is None:
            return None
        self._check_block_edit(detail["id"])
        course = self.course_service.require_course_folder(detail["course_id"])

        meta = json.loads(row["meta_json"]) if row["meta_json"] else {}

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute("DELETE FROM chapter_blocks WHERE id = ?", (block_id,))
            remaining = conn.execute(
                "SELECT id FROM chapter_blocks WHERE chapter_id = ? ORDER BY ord ASC",
                (detail["id"],),
            ).fetchall()
            for new_ord, r in enumerate(remaining):
                conn.execute(
                    "UPDATE chapter_blocks SET ord = ? WHERE id = ?", (new_ord, r["id"])
                )
            conn.execute(
                "UPDATE chapters SET updated_at = ? WHERE id = ?", (now, detail["id"])
            )

        if row["block_type"] == "interactive" and meta.get("html_filename"):
            self.course_fs.delete_html(
                course["slug"], str(meta["html_filename"]), chapter_id=detail["id"],
                chapter_number=detail["chapter_number"],
            )
        self.sync_chapter_disk(detail["id"])
        self.course_service.sync_course_disk(course["id"])
        return self.get_chapter_detail(detail["id"])

    async def insert_block_stream(
        self,
        chapter_id: str,
        settings: AppSettings,
        after_ord: int,
        block_type: str,
        prompt_text: str,
        short_title: str = "",
        mode: str = "ai",
        language: str = "python",
        llm_override: BaseLLMProvider | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        """Insert a new block at `after_ord + 1` (either AI-generated or blank manual)."""
        detail = self.get_chapter_detail(chapter_id)
        if detail is None:
            yield ("error", {"message": "Chapter not found"})
            return
        self._check_block_edit(detail["id"])
        course = self.course_service.require_course_folder(detail["course_id"])

        btype = block_type if block_type in {"markdown", "code", "interactive"} else "markdown"
        insert_ord = max(0, min(after_ord + 1, len(detail["blocks"])))
        block_id = uuid.uuid4().hex[:12]

        clean_title = short_title.strip() or (
            prompt_text.strip()[:18] if prompt_text.strip() else f"新增{btype}块"
        )
        summary = prompt_text.strip()[:120] or f"插入于第 {insert_ord + 1} 位的 {btype} 内容块"

        block_meta: dict[str, Any] = {
            "title": clean_title,
            "short_title": clean_title,
            "summary": summary,
        }
        if btype == "code":
            block_meta["language"] = language or "python"
        elif btype == "interactive":
            block_meta["html_filename"] = f"ch{detail['chapter_number']:02d}_{block_id}.html"

        yield (
            "block_start",
            {
                "id": block_id,
                "ord": insert_ord,
                "block_type": btype,
                "short_title": clean_title,
                "summary": summary,
                "meta": block_meta,
            },
        )

        if mode == "manual":
            full_content = prompt_text if prompt_text.strip() else (
                "## 新内容块\n\n在此编写内容..."
                if btype == "markdown"
                else "# 在此编写示例代码\n"
                if btype == "code"
                else sanitize_html_content("<div>交互演示区</div>", title=clean_title)
            )
        else:
            prior_entries = [
                _build_prior_context_entry(
                    b["ord"], b["block_type"], b["short_title"], b["summary"], b["content"]
                )
                for b in detail["blocks"][:insert_ord]
            ]
            next_titles = [
                f"#{b['ord'] + 1} [{b['block_type']}] {b['short_title']}"
                for b in detail["blocks"][insert_ord : insert_ord + 2]
            ]
            cat_ids = course["mounted_category_ids"]
            hits = (
                await self.kb.search(
                    query=f"{detail['title']} {prompt_text}".strip(),
                    embedding_cfg=settings.models.embedding,
                    category_ids=cat_ids,
                    top_k=4,
                )
                if cat_ids
                else []
            )
            rag_context = "\n\n".join(
                f"[{h['doc_title']} p.{h['page_start']}] {h['content'][:400]}" for h in hits
            )
            msgs = self._build_block_prompt(
                course_title=course["title"],
                chapter_number=detail["chapter_number"],
                chapter_title=detail["title"],
                chapter_summary=detail["summary_md"],
                block_spec={
                    "block_type": btype,
                    "title": clean_title,
                    "short_title": clean_title,
                    "summary": summary,
                    "goal": prompt_text or clean_title,
                    "language": language or "python",
                },
                prior_entries=prior_entries,
                rag_context=rag_context,
                extra_instruction=(
                    f"这是插入在中间的新块，后续块为：{'、'.join(next_titles) or '无'}。"
                    "请与前文记号保持一致，衔接自然。"
                ),
            )
            llm = llm_override or resolve_llm_provider(settings, role="chapter")
            buf: list[str] = []
            async with aclosing(llm.stream(msgs, temperature=0.35)) as tokens:
                async for delta in tokens:
                    buf.append(delta)
                    yield ("block_delta", {"id": block_id, "delta": delta})
            full_content = sanitize_block_content(btype, "".join(buf), title=clean_title)
            self._check_block_edit(chapter_id)

        if btype == "interactive":
            self.course_fs.write_chapter_html(
                course["slug"],
                detail["chapter_number"],
                detail["id"],
                str(block_meta["html_filename"]),
                full_content,
            )

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            # Shift ord of blocks at >= insert_ord
            conn.execute(
                """
                UPDATE chapter_blocks
                SET ord = ord + 1
                WHERE chapter_id = ? AND ord >= ?
                """,
                (chapter_id, insert_ord),
            )
            conn.execute(
                """
                INSERT INTO chapter_blocks(
                    id, chapter_id, ord, block_type, content, meta_json, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    block_id,
                    chapter_id,
                    insert_ord,
                    btype,
                    full_content,
                    json.dumps(block_meta, ensure_ascii=False),
                    now,
                ),
            )
            conn.execute(
                "UPDATE chapters SET status = 'ready', updated_at = ? WHERE id = ?",
                (now, chapter_id),
            )
            conn.execute(
                "UPDATE courses SET updated_at = ? WHERE id = ?", (now, course["id"])
            )

        self.sync_chapter_disk(chapter_id)
        self.course_service.sync_course_disk(course["id"])

        updated_detail = self.get_chapter_detail(chapter_id)
        saved_block = next(
            (b for b in (updated_detail or {}).get("blocks", []) if b["id"] == block_id),
            None,
        )
        yield ("block_saved", saved_block or {"id": block_id})
        yield ("done", {"chapter": updated_detail})

    # ---------- Full Chapter Serial Block Generation + Audit ----------

    async def generate_chapter_stream(
        self,
        chapter_id: str,
        settings: AppSettings,
        instruction: str = "",
        llm_override: BaseLLMProvider | None = None,
        allowed_block_types: list[str] | None = None,
        resume: bool = False,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        detail = self.get_chapter_detail(chapter_id)
        if detail is None:
            yield ("error", {"message": "Chapter not found"})
            return
        course = self.course_service.get_course(detail["course_id"])
        if course is None:
            yield ("error", {"message": "Course not found"})
            return
        self.course_fs.require_course_dir(course["slug"], course["title"])

        if resume and not any(not blk["content"].strip() for blk in detail["blocks"]):
            raise ChapterBusyError("没有待续写的内容块，请刷新章节")
        committed = False
        # Claim before the first SSE event. Never hold a SQLite transaction over an await.
        with self.db.session() as conn:
            claimed = conn.execute(
                "UPDATE chapters SET status = 'generating' WHERE id = ? AND status != 'generating'",
                (chapter_id,),
            )
            if not claimed.rowcount:
                raise ChapterBusyError("本章正在生成，请勿重复提交")
        try:
            async with aclosing(self._generate_blocks(
                detail,
                course,
                settings,
                instruction,
                llm_override,
                allowed_block_types=allowed_block_types,
                resume=resume,
            )) as events:
                async for event in events:
                    # A new request may claim this chapter after the commit, before
                    # the client consumes the final SSE events.
                    if event[0] == "audit":
                        committed = True
                    yield event
        finally:
            if not committed:
                self._restore_chapter(detail)

    def _restore_chapter(self, detail: dict[str, Any]) -> None:
        chapter_id = detail["id"]
        with self.db.session() as conn:
            restored = conn.execute(
                "UPDATE chapters SET status = ? WHERE id = ? AND status = 'generating'",
                (detail["status"], chapter_id),
            ).rowcount
        if restored:
            # Keep any planned placeholders & completed blocks synced to disk for resume.
            self.sync_chapter_disk(chapter_id)

    async def _generate_blocks(
        self,
        detail: dict[str, Any],
        course: dict[str, Any],
        settings: AppSettings,
        instruction: str,
        llm_override: BaseLLMProvider | None,
        allowed_block_types: list[str] | None = None,
        resume: bool = False,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        allowed_types = normalize_allowed_block_types(allowed_block_types)
        allowed_set = set(allowed_types)
        fallback_btype = "markdown" if "markdown" in allowed_set else allowed_types[0]
        chapter_id = detail["id"]
        existing_blocks = list(detail.get("blocks") or [])
        has_existing_content = any(str(b.get("content") or "").strip() for b in existing_blocks)
        pending_existing = [b for b in existing_blocks if not str(b.get("content") or "").strip()]
        resuming = bool(resume and existing_blocks and pending_existing)
        replacing = bool(has_existing_content and not resuming)
        staged: list[tuple[Any, ...]] = []
        yield ("status", {"stage": "retrieving", "message": "正在检索本章相关知识库片段..."})

        cat_ids = course["mounted_category_ids"]
        if cat_ids and settings.rag.auto_refresh_before_generation:
            await asyncio.to_thread(self.kb.sync_for_generation)
        query = f"{detail['title']} {detail['summary_md']}".strip()
        hits = (
            await self.kb.search(
                query=query,
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=settings.rag.chapter_top_k,
                enable_doc_diversity=settings.rag.enable_doc_diversity,
            )
            if cat_ids
            else []
        )
        rag_context = "\n\n".join(
            f"[出处: {h['doc_title']} p.{h['page_start']} · {h['heading_path']}]\n{h['content']}"
            for h in hits
        ) or "（本章未挂载外部资料，请基于严谨的学科标准教材知识编写）"

        llm = llm_override or resolve_llm_provider(settings, role="chapter")

        insert_sql = """
            INSERT INTO chapter_blocks(
                id, chapter_id, ord, block_type, content, meta_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """
        chapter_quiz_preset: dict[str, Any] | None = detail.get("quiz_preset")
        prior_entries: list[str] = []
        normalized_plan: list[dict[str, Any]] = []

        if resuming:
            # Reuse already-completed blocks as context and only generate remaining empty slots
            for b in existing_blocks:
                content_str = str(b.get("content") or "")
                meta = b.get("meta") or {}
                short_t = str(
                    b.get("short_title") or meta.get("short_title") or f"内容块 {b['ord'] + 1}"
                )
                summ = str(b.get("summary") or meta.get("summary") or "")
                if content_str.strip():
                    prior_entries.append(
                        _build_prior_context_entry(
                            int(b["ord"]), str(b["block_type"]), short_t, summ, content_str
                        )
                    )
                else:
                    normalized_plan.append(
                        {
                            "id": str(b["id"]),
                            "ord": int(b["ord"]),
                            "block_type": str(b["block_type"]),
                            "title": short_t,
                            "short_title": short_t,
                            "summary": summ,
                            "goal": str(meta.get("goal") or summ or short_t).strip(),
                            "language": str(meta.get("language") or "python").strip() or "python",
                        }
                    )
            yield (
                "plan",
                {
                    "blocks": [
                        {
                            "id": b["id"],
                            "ord": b["ord"],
                            "block_type": b["block_type"],
                            "short_title": b["short_title"],
                            "summary": b["summary"],
                            "content": b["content"],
                            "meta": b.get("meta") or {},
                        }
                        for b in existing_blocks
                    ],
                    "quiz_preset": chapter_quiz_preset,
                    "resumed": True,
                },
            )
        else:
            # Phase 1: Plan structured block catalog (DeepTutor-style blueprint first)
            yield (
                "status",
                {
                    "stage": "blueprinting",
                    "message": "正在规划本章块级目录（数量、类型与每块简介）...",
                },
            )
            allowed_guides = "\n".join(BLOCK_TYPE_PLAN_GUIDES[t] for t in allowed_types)
            allowed_list_str = "、".join(f'"{t}"' for t in allowed_types)
            plan_system = (
                "你是 Organon 全学科教材结构编排器。请先为本章规划 4 到 6 个有序内容块，"
                "形成清晰的章内目录，并同时为本章的「生成练习题」弹窗预填推荐配置。\n"
                "学科自适应原则：理工/数学/CS/量化类课程侧重严谨推导（LaTeX）、非退化数值/矩阵实例与代码；"
                "人文/文学/历史/哲学/社科/语言类课程侧重文本细读、原著案例对照、理论脉络与反例质询，"
                "严禁强行编造数值模拟、量化打分公式、矩阵或无意义的 Python 脚本。\n"
                f"严格遵守「同块同类型」隔离原则，本章用户仅启用了以下块类型（{allowed_list_str}），"
                "每个块的 block_type 严禁超出此范围：\n"
                f"{allowed_guides}\n"
                "练习题推荐配置 quiz_preset 规范（严禁填写题目方向，方向留给用户）：\n"
                '- difficulty：从 "easy"|"medium"|"hard"|"expert" 中选最贴合本章深度的 1 档\n'
                "- count：默认 10（整数 6~15）\n"
                '- question_types：从 ["choice","calculation","short_answer","essay",'
                '"interactive","code","proof","feynman","synthesis"] '
                "中选出 2~4 个最契合本章内容与表达形式的题型\n"
                "- rationale：一句简短中文推荐理由\n"
                "严格只返回 JSON 对象：\n"
                f'{{"blocks": [{{"block_type": "{fallback_btype}", '
                '"short_title": "6-16字精简中文目录名", '
                '"summary": "简要介绍本块核心内容与目标（40-80字）", "goal": "详细编写要点", '
                '"language": "python"}], '
                '"quiz_preset": {"difficulty": "medium", "count": 10, '
                '"question_types": ["choice", "calculation", "short_answer"], "rationale": "..."}}'
            )
            plan_user = (
                f"课程：《{course['title']}》（难度：{course.get('difficulty', 'intermediate')}）\n"
                f"本章：第 {detail['chapter_number']} 章《{detail['title']}》\n"
                f"本章概述：{detail['summary_md']}\n"
                f"额外要求：{instruction or '无'}\n\n"
                f"参考资料片段：\n{rag_context[:4500]}"
            )
            raw_quiz_preset: dict[str, Any] | None = None
            plan_raw = await llm.complete(
                [LLMMessage("system", plan_system), LLMMessage("user", plan_user)],
                temperature=0.3,
            )
            parsed_plan = extract_json_payload(plan_raw)
            if isinstance(parsed_plan, dict) and isinstance(parsed_plan.get("blocks"), list):
                blueprint = parsed_plan["blocks"]
                if isinstance(parsed_plan.get("quiz_preset"), dict):
                    raw_quiz_preset = parsed_plan["quiz_preset"]
            elif isinstance(parsed_plan, list) and parsed_plan:
                blueprint = parsed_plan
            else:
                raise ValueError("empty blueprint")
            if not blueprint:
                raise ValueError("empty blueprint")

            interactive_used = False
            for idx, item in enumerate(blueprint[:6]):
                btype = str(item.get("block_type", fallback_btype)).lower()
                if btype not in allowed_set:
                    btype = fallback_btype
                if btype == "interactive":
                    if interactive_used and fallback_btype != "interactive":
                        btype = fallback_btype
                    else:
                        interactive_used = True
                raw_title = str(
                    item.get("short_title") or item.get("title") or f"内容块 {idx + 1}"
                ).strip()
                raw_summary = str(item.get("summary") or item.get("goal") or "").strip()
                normalized_plan.append(
                    {
                        "id": uuid.uuid4().hex[:12],
                        "ord": idx,
                        "block_type": btype,
                        "title": raw_title,
                        "short_title": raw_title,
                        "summary": raw_summary,
                        "goal": str(item.get("goal") or raw_summary).strip(),
                        "language": str(item.get("language", "python")).strip() or "python",
                    }
                )

            from organon.services.question_service import normalize_quiz_preset

            chapter_quiz_preset = normalize_quiz_preset(
                raw_quiz_preset,
                course_difficulty=str(course.get("difficulty", "intermediate")),
                blocks=normalized_plan,
            )

            # Persist all planned placeholder slots immediately so refreshing/cancelling
            # never loses the remaining planned slots and allows seamless resumption.
            if not replacing:
                planned_at = datetime.now(UTC).isoformat()
                placeholder_records: list[tuple[Any, ...]] = []
                for item in normalized_plan:
                    p_meta: dict[str, Any] = {
                        "title": item["short_title"],
                        "short_title": item["short_title"],
                        "summary": item["summary"],
                        "goal": item["goal"],
                        "pending": True,
                    }
                    if item["block_type"] == "code":
                        p_meta["language"] = item["language"]
                    elif item["block_type"] == "interactive":
                        p_meta["html_filename"] = (
                            f"ch{detail['chapter_number']:02d}_{item['id']}.html"
                        )
                    placeholder_records.append(
                        (
                            item["id"],
                            chapter_id,
                            item["ord"],
                            item["block_type"],
                            "",
                            json.dumps(p_meta, ensure_ascii=False),
                            planned_at,
                        )
                    )
                with self.db.session() as conn:
                    conn.execute(
                        "DELETE FROM chapter_blocks WHERE chapter_id = ?", (chapter_id,)
                    )
                    conn.executemany(insert_sql, placeholder_records)
                    conn.execute(
                        "UPDATE chapters SET quiz_preset_json = ?, updated_at = ? WHERE id = ?",
                        (
                            json.dumps(chapter_quiz_preset, ensure_ascii=False),
                            planned_at,
                            chapter_id,
                        ),
                    )
                self.sync_chapter_disk(chapter_id)

            yield ("plan", {"blocks": normalized_plan, "quiz_preset": chapter_quiz_preset})

        # Phase 2: Strictly serial generation — each block sees full prior blocks' context
        for item in normalized_plan:
            block_id = item["id"]
            btype = item["block_type"]
            short_title = item["short_title"]
            summary = item["summary"]
            block_meta: dict[str, Any] = {
                "title": short_title,
                "short_title": short_title,
                "summary": summary,
            }
            if btype == "code":
                block_meta["language"] = item["language"]
            elif btype == "interactive":
                block_meta["html_filename"] = f"ch{detail['chapter_number']:02d}_{block_id}.html"

            yield (
                "block_start",
                {
                    "id": block_id,
                    "ord": item["ord"],
                    "block_type": btype,
                    "short_title": short_title,
                    "summary": summary,
                    "meta": block_meta,
                },
            )

            msgs = self._build_block_prompt(
                course_title=course["title"],
                chapter_number=detail["chapter_number"],
                chapter_title=detail["title"],
                chapter_summary=detail["summary_md"],
                block_spec=item,
                prior_entries=prior_entries,
                rag_context=rag_context[:5000],
                extra_instruction=instruction,
            )

            chunks_buf: list[str] = []
            raw_content = ""
            full_content = ""
            for attempt in range(2):
                chunks_buf.clear()
                async with aclosing(llm.stream(msgs, temperature=0.35)) as tokens:
                    async for delta in tokens:
                        chunks_buf.append(delta)
                        yield ("block_delta", {"id": block_id, "delta": delta})
                raw_content = "".join(chunks_buf)
                full_content = sanitize_block_content(btype, raw_content, title=short_title)
                if raw_content.strip() and full_content.strip():
                    break
                if attempt == 0:
                    yield (
                        "status",
                        {
                            "stage": "retrying",
                            "message": f"内容块「{short_title}」返回为空，正在自动重试...",
                        },
                    )
            if not raw_content.strip() or not full_content.strip():
                raise ValueError(f"内容块「{short_title}」为空，生成已停止")
            saved_at = datetime.now(UTC).isoformat()
            record = (
                block_id, chapter_id, item["ord"], btype, full_content,
                json.dumps(block_meta, ensure_ascii=False), saved_at,
            )
            if replacing:
                staged.append(record)
            else:
                with self.db.session() as conn:
                    updated_rows = conn.execute(
                        """
                        UPDATE chapter_blocks
                        SET block_type = ?, content = ?, meta_json = ?, updated_at = ?
                        WHERE id = ? AND chapter_id = ? AND trim(content) = ''
                        """,
                        (
                            btype,
                            full_content,
                            json.dumps(block_meta, ensure_ascii=False),
                            saved_at,
                            block_id,
                            chapter_id,
                        ),
                    ).rowcount
                    if not updated_rows:
                        raise ChapterBusyError("内容块已修改或删除，已停止生成")
                    conn.execute(
                        "UPDATE chapters SET updated_at = ? WHERE id = ?", (saved_at, chapter_id)
                    )
                if btype == "interactive":
                    self.course_fs.write_chapter_html(
                        course["slug"], detail["chapter_number"], chapter_id,
                        str(block_meta["html_filename"]), full_content,
                    )
                self.sync_chapter_disk(chapter_id)
            prior_entries.append(
                _build_prior_context_entry(
                    item["ord"], btype, short_title, summary, full_content
                )
            )

            yield (
                "block_staged" if replacing else "block_saved",
                {
                    "id": block_id,
                    "chapter_id": chapter_id,
                    "course_id": course["id"],
                    "chapter_title": detail["title"],
                    "ord": item["ord"],
                    "block_type": btype,
                    "short_title": short_title,
                    "summary": summary,
                    "content": full_content,
                    "meta": block_meta,
                    "updated_at": saved_at,
                },
            )

        # Phase 3: Full-chapter format & rendering audit
        yield ("status", {"stage": "auditing", "message": "正在检查全章块格式与渲染完整性..."})
        self.course_fs.require_course_dir(course["slug"], course["title"])
        done_at = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            if replacing:
                current = self.get_chapter_detail(chapter_id)
                if not current or current["blocks"] != detail["blocks"]:
                    raise ChapterBusyError("生成期间正文已修改，已保留最新编辑")
                conn.execute("DELETE FROM chapter_blocks WHERE chapter_id = ?", (chapter_id,))
                conn.executemany(insert_sql, staged)
            conn.execute(
                "UPDATE chapters SET status = 'ready', quiz_preset_json = ?, updated_at = ? "
                "WHERE id = ?",
                (json.dumps(chapter_quiz_preset, ensure_ascii=False), done_at, chapter_id),
            )
            conn.execute(
                "UPDATE courses SET updated_at = ? WHERE id = ?", (done_at, course["id"])
            )
        audit_report = self.audit_chapter_blocks(chapter_id)
        self.sync_chapter_disk(chapter_id)
        if replacing:
            # Only unlink superseded chapter-owned files after the new snapshot is durable.
            current = self.get_chapter_detail(chapter_id)
            keep = {b["meta"].get("html_filename") for b in current["blocks"]}
            for block in detail["blocks"]:
                old_name = block["meta"].get("html_filename")
                if block["block_type"] == "interactive" and old_name and old_name not in keep:
                    self.course_fs.delete_html(
                        course["slug"], old_name, chapter_id=chapter_id,
                        chapter_number=detail["chapter_number"],
                    )
        self.course_service.sync_course_disk(course["id"])

        yield ("audit", audit_report)
        yield ("done", {"chapter": self.get_chapter_detail(chapter_id), "audit": audit_report})

    async def regenerate_block_stream(
        self,
        block_id: str,
        settings: AppSettings,
        instruction: str = "",
        target_block_type: str | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT * FROM chapter_blocks WHERE id = ?", (block_id,)
            ).fetchone()
        if row is None:
            yield ("error", {"message": "Block not found"})
            return

        chapter = self.get_chapter_detail(row["chapter_id"])
        if chapter is None:
            yield ("error", {"message": "Chapter not found"})
            return
        self._check_block_edit(chapter["id"])
        course = self.course_service.get_course(chapter["course_id"])
        if course is None:
            yield ("error", {"message": "Course not found"})
            return
        self.course_fs.require_course_dir(course["slug"], course["title"])

        meta = json.loads(row["meta_json"]) if row["meta_json"] else {}
        btype = (
            target_block_type
            if target_block_type in {"markdown", "code", "interactive"}
            else str(row["block_type"])
        )
        short_title = str(meta.get("short_title") or meta.get("title") or "内容块")
        summary = str(meta.get("summary") or "")

        if btype == "interactive" and not meta.get("html_filename"):
            meta["html_filename"] = f"ch{chapter['chapter_number']:02d}_{block_id}.html"
        elif btype == "code" and not meta.get("language"):
            meta["language"] = "python"

        prior_entries = [
            _build_prior_context_entry(
                b["ord"], b["block_type"], b["short_title"], b["summary"], b["content"]
            )
            for b in chapter["blocks"]
            if b["ord"] < int(row["ord"])
        ]
        cat_ids = course["mounted_category_ids"]
        query = f"{chapter['title']} {short_title} {instruction}".strip()
        hits = (
            await self.kb.search(
                query=query,
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=4,
            )
            if cat_ids
            else []
        )
        rag_context = "\n\n".join(
            f"[{h['doc_title']} p.{h['page_start']}] {h['content'][:400]}" for h in hits
        )

        yield (
            "block_start",
            {
                "id": block_id,
                "ord": row["ord"],
                "block_type": btype,
                "short_title": short_title,
                "summary": summary,
                "meta": meta,
            },
        )

        llm = llm_override or resolve_llm_provider(settings, role="chapter")
        msgs = self._build_block_prompt(
            course_title=course["title"],
            chapter_number=chapter["chapter_number"],
            chapter_title=chapter["title"],
            chapter_summary=chapter["summary_md"],
            block_spec={
                "block_type": btype,
                "title": short_title,
                "short_title": short_title,
                "summary": summary,
                "goal": (
                    f"重写并改进原内容。原内容摘要：{row['content'][:500]}"
                    if str(row["content"] or "").strip()
                    else str(meta.get("goal") or summary or short_title)
                ),
                "language": meta.get("language", "python"),
            },
            prior_entries=prior_entries,
            rag_context=rag_context,
            extra_instruction=instruction or "严格遵守当前块类型格式，提升清晰度与深度",
        )

        buf: list[str] = []
        async with aclosing(llm.stream(msgs, temperature=0.4)) as tokens:
            async for delta in tokens:
                buf.append(delta)
                yield ("block_delta", {"id": block_id, "delta": delta})

        self._check_block_edit(chapter["id"])
        new_content = sanitize_block_content(btype, "".join(buf), title=short_title)
        if btype == "interactive" and meta.get("html_filename"):
            self.course_fs.write_chapter_html(
                course["slug"],
                chapter["chapter_number"],
                chapter["id"],
                str(meta["html_filename"]),
                new_content,
            )

        saved_at = datetime.now(UTC).isoformat()
        meta.pop("pending", None)
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE chapter_blocks
                SET block_type = ?, content = ?, meta_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (btype, new_content, json.dumps(meta, ensure_ascii=False), saved_at, block_id),
            )
            empty_cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM chapter_blocks "
                "WHERE chapter_id = ? AND TRIM(content) = ''",
                (chapter["id"],),
            ).fetchone()["c"]
            if empty_cnt == 0:
                conn.execute(
                    "UPDATE chapters SET status = 'ready', updated_at = ? WHERE id = ?",
                    (saved_at, chapter["id"]),
                )
            else:
                conn.execute(
                    "UPDATE chapters SET updated_at = ? WHERE id = ?",
                    (saved_at, chapter["id"]),
                )
        self.sync_chapter_disk(chapter["id"])
        self.course_service.sync_course_disk(course["id"])

        yield (
            "block_saved",
            {
                "id": block_id,
                "chapter_id": chapter["id"],
                "course_id": course["id"],
                "chapter_title": chapter["title"],
                "ord": int(row["ord"]),
                "block_type": btype,
                "short_title": short_title,
                "summary": summary,
                "content": new_content,
                "meta": meta,
                "updated_at": saved_at,
            },
        )
        yield ("done", {"block_id": block_id})

    @staticmethod
    def _build_block_prompt(
        course_title: str,
        chapter_number: int,
        chapter_title: str,
        chapter_summary: str,
        block_spec: dict[str, Any],
        prior_entries: list[str],
        rag_context: str,
        extra_instruction: str,
    ) -> list[LLMMessage]:
        btype = block_spec["block_type"]
        if btype == "code":
            sys_prompt = (
                f"请严格只输出纯 {block_spec.get('language', 'python')} 源代码（含简洁注释）。\n"
                "硬性格式约束：\n"
                "- 禁止包裹 ``` 代码围栏；\n"
                "- 禁止在代码前后输出任何 Markdown 标题、解释段落或优化建议；\n"
                "- 紧密承接前序块的核心概念与实例（如理工/量化课复用具体数值或算法案例，"
                "数据/文本分析课围绕实际数据结构编写，禁止编造无意义的硬凑打分脚本）。"
            )
        elif btype == "interactive":
            sys_prompt = (
                "请严格只输出一个完全自包含、离线可运行的单文件 HTML5 交互可视化文档。\n"
                "硬性格式约束（违背会导致渲染崩溃）：\n"
                "- 必须以 `<!doctype html>` 开头，以 `</html>` 结尾；\n"
                "- 禁止包裹 ```html 围栏；\n"
                "- 严禁在 `</html>` 之外输出任何 Markdown、使用说明、标题、分隔线或优化建议；\n"
                "- 仅使用原生 Canvas/SVG/CSS/Vanilla JS，禁止依赖任何外部 CDN；\n"
                "- 交互形态必须贴合课程学科（理工课可用几何/函数/参数实验，人文/社科/文学课可用"
                "叙事弧线、脉络时间轴、概念图谱或文本结构对比，严禁给人文课硬造数学仪表盘）；\n"
                "- 界面克制优雅、响应式自适应宽度、控制面板紧凑清晰。\n"
                f"{INTERACTIVE_THEME_CONTRACT}"
            )
        else:
            sys_prompt = (
                "你是高水准全学科教材作者。请严格按清晰 Markdown 排版编写本块正文：\n"
                "- 学科自适应：理工/数学/CS/量化课保留严谨推导（行内 `$...$`、独立 `$$...$$`）"
                "与非退化数值实例；人文/文学/历史/哲学/社科/语言课重文本细读、原著案例对照、"
                "理论脉络辨析与反例质询，严禁强行编造数值模拟、量化打分公式或矩阵；\n"
                "- 非公式场景下的金额符号请用「美元/元」或转义 `\\$`；\n"
                "- 强调「直觉/典型案例 → 核心机制与脉络 → 严密论证或深度文本分析」；\n"
                "- 严格承接前序块的记号、术语与结论，避免重复前序块已讲过的基础定义；\n"
                "- 禁止用 ```markdown 包裹整个输出，也不要在本块输出大段脚本或 HTML 交互代码。"
            )

        prior_block_text = (
            "\n\n".join(prior_entries[-3:]) if prior_entries else "（这是本章第 1 块）"
        )
        user_prompt = (
            f"课程：《{course_title}》\n"
            f"章节：第 {chapter_number} 章《{chapter_title}》\n"
            f"章节概述：{chapter_summary}\n"
            f"当前块标题：{block_spec.get('short_title') or block_spec['title']}\n"
            f"当前块简介：{block_spec.get('summary') or block_spec['goal']}\n"
            f"当前块目标：{block_spec['goal']}\n"
            f"额外指令：{extra_instruction or '无'}\n\n"
            f"=== 前序已生成块（请严格承接记号与内容） ===\n{prior_block_text}\n\n"
            f"=== 参考资料 ===\n{rag_context}"
        )
        return [LLMMessage("system", sys_prompt), LLMMessage("user", user_prompt)]
