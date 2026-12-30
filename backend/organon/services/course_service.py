"""Course workspace CRUD and Human-in-the-Loop outline planning service."""

from __future__ import annotations

import json
import shutil
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from organon.db.connection import Database
from organon.kb.retriever import KBService
from organon.models.settings import AppSettings
from organon.providers.llm import (
    BaseLLMProvider,
    LLMMessage,
    extract_json_payload,
    lightweight_web_search,
    resolve_llm_provider,
)
from organon.storage.course_fs import (
    CourseFS,
    ResourceDirectoryMissingError,
    ascii_course_folder,
)

DIFFICULTY_LABELS: dict[str, str] = {
    "beginner": "入门（概念直觉、前置过渡与基础示例）",
    "intermediate": "进阶（系统原理、核心推导与工程实践）",
    "research": "研究（严格证明、边界反例与前沿论文深度）",
}


class CourseService:
    def __init__(self, db: Database, course_fs: CourseFS, kb: KBService) -> None:
        self.db = db
        self.course_fs = course_fs
        self.kb = kb

    @staticmethod
    def _normalize_difficulty(difficulty: str | None) -> str:
        val = (difficulty or "").strip().lower()
        if val in DIFFICULTY_LABELS:
            return val
        return "intermediate"

    def _unique_slug(self, course_id: str) -> str:
        return ascii_course_folder(course_id)

    @staticmethod
    def _normalize_tags(tags: list[str] | None) -> list[str]:
        if not tags:
            return []
        out: list[str] = []
        seen: set[str] = set()
        for raw in tags:
            cleaned = str(raw).strip().lstrip("#").strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                out.append(cleaned)
        return out

    def create_course(
        self,
        title: str,
        brief: str = "",
        mounted_category_ids: list[str] | None = None,
        tags: list[str] | None = None,
        difficulty: str = "intermediate",
        settings: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        course_id = uuid.uuid4().hex[:12]
        slug = self._unique_slug(course_id)
        now = datetime.now(UTC).isoformat()
        cat_ids = mounted_category_ids or []
        norm_tags = self._normalize_tags(tags)
        norm_difficulty = self._normalize_difficulty(difficulty)
        course_settings = settings or {}

        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO courses(
                    id, slug, title, brief, overview_md, mounted_doc_ids_json,
                    mounted_category_ids_json, tags_json, difficulty, settings_json,
                    outline_status, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, '', '[]', ?, ?, ?, ?, 'draft', ?, ?)
                """,
                (
                    course_id,
                    slug,
                    title.strip(),
                    brief.strip(),
                    json.dumps(cat_ids, ensure_ascii=False),
                    json.dumps(norm_tags, ensure_ascii=False),
                    norm_difficulty,
                    json.dumps(course_settings, ensure_ascii=False),
                    now,
                    now,
                ),
            )

        self.course_fs.ensure_course_layout(slug, course_id, title.strip())
        course = self.get_course(course_id)
        assert course is not None
        self.sync_course_disk(course_id)
        return course

    def list_courses(self) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT id FROM courses ORDER BY updated_at DESC").fetchall()
        out = []
        for r in rows:
            c = self.get_course(r["id"])
            if c is not None:
                out.append(c)
        return out

    def get_course(self, course_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute("SELECT * FROM courses WHERE id = ?", (course_id,)).fetchone()
            if row is None:
                return None
            ch_rows = conn.execute(
                "SELECT * FROM chapters WHERE course_id = ? ORDER BY chapter_number ASC",
                (course_id,),
            ).fetchall()
            inter_rows = conn.execute(
                """
                SELECT b.id, b.chapter_id, b.ord, b.meta_json
                FROM chapter_blocks b
                JOIN chapters ch ON ch.id = b.chapter_id
                WHERE ch.course_id = ? AND b.block_type = 'interactive'
                ORDER BY ch.chapter_number ASC, b.ord ASC
                """,
                (course_id,),
            ).fetchall()

        inter_by_chapter: dict[str, list[dict[str, Any]]] = {}
        for ir in inter_rows:
            meta = json.loads(ir["meta_json"]) if ir["meta_json"] else {}
            fname = str(meta.get("html_filename") or "").strip()
            if not fname:
                continue
            short_title = str(
                meta.get("short_title") or meta.get("title") or "交互可视化"
            ).strip()
            summary = str(meta.get("summary") or "").strip()
            inter_by_chapter.setdefault(str(ir["chapter_id"]), []).append(
                {
                    "block_id": ir["id"],
                    "chapter_id": ir["chapter_id"],
                    "short_title": short_title,
                    "title": str(meta.get("title") or short_title).strip(),
                    "summary": summary,
                    "html_filename": fname,
                }
            )

        chapters = [
            {
                "id": ch["id"],
                "course_id": ch["course_id"],
                "chapter_number": ch["chapter_number"],
                "title": ch["title"],
                "summary_md": ch["summary_md"],
                "status": ch["status"],
                "interactive_items": inter_by_chapter.get(str(ch["id"]), []),
                "updated_at": ch["updated_at"],
            }
            for ch in ch_rows
        ]
        course_dir = self.course_fs.course_dir(row["slug"])
        return {
            "id": row["id"],
            "slug": row["slug"],
            "local_path": str(course_dir),
            "folder_exists": course_dir.is_dir(),
            "title": row["title"],
            "brief": row["brief"],
            "overview_md": row["overview_md"],
            "mounted_category_ids": json.loads(row["mounted_category_ids_json"]),
            "tags": json.loads(row["tags_json"]) if "tags_json" in row.keys() else [],
            "difficulty": (
                self._normalize_difficulty(row["difficulty"])
                if "difficulty" in row.keys()
                else "intermediate"
            ),
            "settings": json.loads(row["settings_json"]),
            "outline_status": row["outline_status"],
            "chapters": chapters,
            "html_files": self.course_fs.list_html_files(row["slug"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def require_course_folder(self, course_id: str) -> dict[str, Any]:
        course = self.get_course(course_id)
        if course is None:
            raise ResourceDirectoryMissingError(f"课程 {course_id} 不存在")
        self.course_fs.require_course_dir(course["slug"], course["title"])
        return course

    def update_course(self, course_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        course = self.get_course(course_id)
        if course is None:
            return None
        self.course_fs.require_course_dir(course["slug"], course["title"])
        now = datetime.now(UTC).isoformat()
        title = (
            str(patch["title"]).strip()
            if "title" in patch and patch["title"]
            else course["title"]
        )
        brief = (
            str(patch["brief"])
            if "brief" in patch and patch["brief"] is not None
            else course["brief"]
        )
        overview_md = (
            str(patch["overview_md"])
            if "overview_md" in patch and patch["overview_md"] is not None
            else course["overview_md"]
        )
        mounted_category_ids = (
            list(patch["mounted_category_ids"])
            if "mounted_category_ids" in patch and patch["mounted_category_ids"] is not None
            else course["mounted_category_ids"]
        )
        tags = (
            self._normalize_tags(list(patch["tags"]))
            if "tags" in patch and patch["tags"] is not None
            else course["tags"]
        )
        difficulty = (
            self._normalize_difficulty(str(patch["difficulty"]))
            if "difficulty" in patch and patch["difficulty"] is not None
            else course["difficulty"]
        )
        course_settings = (
            dict(patch["settings"])
            if "settings" in patch and patch["settings"] is not None
            else course["settings"]
        )

        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE courses
                SET title = ?, brief = ?, overview_md = ?,
                    mounted_category_ids_json = ?, tags_json = ?, difficulty = ?,
                    settings_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    title,
                    brief,
                    overview_md,
                    json.dumps(mounted_category_ids, ensure_ascii=False),
                    json.dumps(tags, ensure_ascii=False),
                    difficulty,
                    json.dumps(course_settings, ensure_ascii=False),
                    now,
                    course_id,
                ),
            )
        self.sync_course_disk(course_id)
        return self.get_course(course_id)

    def delete_course(self, course_id: str) -> bool:
        course = self.get_course(course_id)
        if course is None:
            return False
        with self.db.session() as conn:
            conn.execute("DELETE FROM courses WHERE id = ?", (course_id,))
        cdir = self.course_fs.course_dir(course["slug"])
        if cdir.exists():
            shutil.rmtree(cdir, ignore_errors=True)
        return True

    def sync_course_disk(self, course_id: str) -> None:
        course = self.get_course(course_id)
        if course is None:
            return
        self.course_fs.ensure_course_layout(course["slug"], course["id"], course["title"])
        self.course_fs.write_course_meta(course["slug"], course)

    def update_chapter(
        self, chapter_id: str, title: str | None = None, summary_md: str | None = None
    ) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
            if row is None:
                return None
        self.require_course_folder(row["course_id"])
        with self.db.session() as conn:
            new_title = title.strip() if title is not None and title.strip() else row["title"]
            new_summary = summary_md if summary_md is not None else row["summary_md"]
            now = datetime.now(UTC).isoformat()
            conn.execute(
                "UPDATE chapters SET title = ?, summary_md = ?, updated_at = ? WHERE id = ?",
                (new_title, new_summary, now, chapter_id),
            )
            conn.execute("UPDATE courses SET updated_at = ? WHERE id = ?", (now, row["course_id"]))
            updated = conn.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()

        self.sync_course_disk(row["course_id"])
        return dict(updated) if updated else None

    def confirm_outline(self, course_id: str) -> dict[str, Any] | None:
        course = self.get_course(course_id)
        if course is None:
            return None
        self.course_fs.require_course_dir(course["slug"], course["title"])
        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                "UPDATE courses SET outline_status = 'confirmed', updated_at = ? WHERE id = ?",
                (now, course_id),
            )
        self.sync_course_disk(course_id)
        return self.get_course(course_id)

    async def generate_outline_stream(
        self,
        course_id: str,
        settings: AppSettings,
        instruction: str = "",
        enable_web_search: bool = False,
        llm_override: BaseLLMProvider | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        course = self.get_course(course_id)
        if course is None:
            yield ("error", {"message": "Course not found"})
            return
        self.course_fs.require_course_dir(course["slug"], course["title"])

        yield (
            "status",
            {"stage": "collecting_context", "message": "正在汇总知识库目录与关键片段..."},
        )

        cat_ids = course["mounted_category_ids"]
        tocs = self.kb.get_tocs_for_categories(cat_ids)
        search_query = f"{course['title']} {course['brief']} {instruction}".strip()
        hits = (
            await self.kb.search(
                query=search_query,
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=6,
            )
            if cat_ids
            else []
        )

        web_refs: list[dict[str, str]] = []
        if enable_web_search or settings.models.web_search.enabled:
            yield ("status", {"stage": "web_search", "message": "正在补充联网检索参考..."})
            web_refs = await lightweight_web_search(search_query, max_results=3)

        toc_text = (
            json.dumps(tocs, ensure_ascii=False)[:6000]
            if tocs
            else "（未挂载 PDF，请按学科体系自主规划）"
        )
        rag_text = "\n\n".join(
            f"[{h['doc_title']} p.{h['page_start']}] {h['content'][:450]}" for h in hits
        ) or "（无召回片段）"
        web_text = "\n".join(
            f"- {w['title']}: {w['snippet']}" for w in web_refs
        ) or "（未启用联网）"

        system_prompt = (
            "你是 Organon 的硬核课程架构师。请根据用户的学习目标、挂载资料目录（TOC）与参考片段，"
            "设计一份结构严密、循序渐进的学习大纲（不强行照搬某本书原顺序，允许跨书重组专题）。\n"
            "严格只返回合法 JSON，不要输出多余寒暄，格式如下：\n"
            "{\n"
            '  "overview_md": "课程总体概览与学习路径说明（Markdown，含先修与目标）",\n'
            '  "chapters": [\n'
            "    {\n"
            '      "chapter_number": 1,\n'
            '      "title": "章节标题",\n'
            '      "summary_md": "本章讲什么、核心定理/推导主线与学完能掌握什么（100-220字）"\n'
            "    }\n"
            "  ]\n"
            "}"
        )
        tags_text = "、".join(course["tags"]) if course["tags"] else "无"
        difficulty_text = DIFFICULTY_LABELS.get(
            course["difficulty"], DIFFICULTY_LABELS["intermediate"]
        )
        user_prompt = (
            f"课程名称：{course['title']}\n"
            f"课程难度：{difficulty_text}\n"
            f"课程标签：{tags_text}\n"
            f"学习简述：{course['brief'] or '请系统深入地掌握该主题核心原理与推导'}\n"
            f"额外调整指令：{instruction or '无'}\n\n"
            f"=== 挂载知识库目录树 (TOC) ===\n{toc_text}\n\n"
            f"=== 检索关键片段 ===\n{rag_text}\n\n"
            f"=== 联网补充参考 ===\n{web_text}\n\n"
            "请规划 4 到 8 个章节，每章目标清晰、重点突出。"
        )

        yield ("status", {"stage": "planning", "message": "AI 正在规划课程大纲与各章概述..."})

        llm = llm_override or resolve_llm_provider(settings, role="outline")
        raw = await llm.complete(
            [LLMMessage("system", system_prompt), LLMMessage("user", user_prompt)],
            temperature=0.35,
        )
        parsed = extract_json_payload(raw)
        overview_md = str(parsed.get("overview_md", "")).strip()
        raw_chapters = parsed.get("chapters", [])
        if not isinstance(raw_chapters, list) or not raw_chapters:
            raise ValueError("LLM 未返回有效的 chapters 列表")

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute("DELETE FROM chapters WHERE course_id = ?", (course_id,))
            conn.execute(
                """
                UPDATE courses
                SET overview_md = ?, outline_status = 'draft', updated_at = ?
                WHERE id = ?
                """,
                (overview_md, now, course_id),
            )
            for idx, item in enumerate(raw_chapters, start=1):
                ch_id = uuid.uuid4().hex[:12]
                ch_num = int(item.get("chapter_number", idx))
                ch_title = str(item.get("title", f"第 {idx} 章")).strip()
                ch_summary = str(item.get("summary_md", "")).strip()
                conn.execute(
                    """
                    INSERT INTO chapters(
                        id, course_id, chapter_number, title, summary_md, status, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'planned', ?)
                    """,
                    (ch_id, course_id, ch_num, ch_title, ch_summary, now),
                )

        self.sync_course_disk(course_id)
        updated_course = self.get_course(course_id)
        yield ("done", {"course": updated_course})

    async def regenerate_chapter_summary(
        self,
        chapter_id: str,
        settings: AppSettings,
        instruction: str = "",
        llm_override: BaseLLMProvider | None = None,
    ) -> dict[str, Any] | None:
        with self.db.session() as conn:
            ch = conn.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
        if ch is None:
            return None
        course = self.get_course(ch["course_id"])
        if course is None:
            return None

        siblings = "\n".join(
            f"- 第 {c['chapter_number']} 章：{c['title']}" for c in course["chapters"]
        )
        llm = llm_override or resolve_llm_provider(settings, role="outline")
        difficulty_text = DIFFICULTY_LABELS.get(
            course["difficulty"], DIFFICULTY_LABELS["intermediate"]
        )
        prompt = (
            f"课程：《{course['title']}》\n"
            f"课程难度：{difficulty_text}\n"
            f"学习简述：{course['brief']}\n"
            f"全书目录：\n{siblings}\n\n"
            f"当前要重写概述的章节：第 {ch['chapter_number']} 章《{ch['title']}》\n"
            f"原概述：{ch['summary_md']}\n"
            f"用户调整要求：{instruction or '让结构更紧凑、突出关键数学/原理主线'}\n\n"
            "请直接输出重写后的本章概述 Markdown（120-260 字，不要包裹代码块）。"
        )
        new_summary = (
            await llm.complete(
                [
                    LLMMessage("system", "你是严谨的课程大纲编辑，擅长精准提炼章节核心内容。"),
                    LLMMessage("user", prompt),
                ],
                temperature=0.4,
            )
        ).strip()
        return self.update_chapter(chapter_id, summary_md=new_summary)
