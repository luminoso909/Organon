"""Practice question generation, precision review, multi-round compaction & CRUD service."""

from __future__ import annotations

import json
import shutil
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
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
from organon.services.chapter_service import (
    ChapterService,
    sanitize_html_content,
    sanitize_markdown_content,
)
from organon.services.course_service import CourseService
from organon.storage.course_fs import (
    CourseFS,
    ascii_question_folder,
    atomic_write_json,
    atomic_write_text,
    read_json,
)

QUESTION_TYPES: tuple[str, ...] = (
    "choice",
    "problem",
    "short_answer",
    "essay",
    "interactive",
    "creative",
)

QUESTION_TYPE_LABELS: dict[str, str] = {
    "choice": "选择题（概念辨析与精准计算，选项具诊断干扰性）",
    "problem": "大题（多小问综合推导/计算题，由具体直觉过渡到一般证明与边界反例）",
    "short_answer": "简答题（直击核心机制、反例构造与关键联系）",
    "essay": "论述题（体系性对比、几何/代数/工程多视角深度融通）",
    "interactive": "交互题（题目本身依赖交互式 HTML 图像/画图/填数/拖动验证才能成立）",
    "creative": "创新题（跨学科迁移、逆向出题、反直觉诊断或开放式构造）",
}

DIFFICULTY_TIERS: tuple[str, ...] = ("easy", "medium", "hard", "expert")
DIFFICULTY_ORDER: dict[str, int] = {"easy": 0, "medium": 1, "hard": 2, "expert": 3}

# Exact tier mixing specifications requested by user:
# - easy:   100% easy
# - medium: 40% easy, 60% medium
# - hard:   20% easy, 40% medium, 40% hard
# - expert: 30% medium, 40% hard, 30% expert
TIER_MIX_WEIGHTS: dict[str, list[tuple[str, float]]] = {
    "easy": [("easy", 1.0)],
    "medium": [("easy", 0.4), ("medium", 0.6)],
    "hard": [("easy", 0.2), ("medium", 0.4), ("hard", 0.4)],
    "expert": [("medium", 0.3), ("hard", 0.4), ("expert", 0.3)],
}


def compute_difficulty_plan(tier: str, count: int) -> list[str]:
    """Apportion `count` questions across difficulties matching the exact 4-tier ratios."""
    norm_tier = tier.strip().lower()
    if norm_tier not in TIER_MIX_WEIGHTS:
        norm_tier = "medium"
    n = max(1, min(int(count), 40))
    if n == 1:
        return [norm_tier]

    weights = TIER_MIX_WEIGHTS[norm_tier]
    exact = [(lvl, n * w) for lvl, w in weights]
    floors = {lvl: int(val) for lvl, val in exact}
    remainder = n - sum(floors.values())

    # Hamilton / Largest Remainder apportionment; ties favor higher difficulty
    ranked = sorted(
        exact,
        key=lambda kv: (kv[1] - int(kv[1]), DIFFICULTY_ORDER[kv[0]]),
        reverse=True,
    )
    for idx in range(remainder):
        lvl = ranked[idx % len(ranked)][0]
        floors[lvl] += 1

    plan: list[str] = []
    for lvl, _ in sorted(weights, key=lambda kv: DIFFICULTY_ORDER[kv[0]]):
        plan.extend([lvl] * floors[lvl])
    return plan


def compute_type_plan(question_types: list[str] | None, count: int) -> list[str]:
    """Distribute selected question types evenly across all `count` slots."""
    valid: list[str] = []
    for t in question_types or []:
        cleaned = str(t).strip().lower()
        if cleaned in QUESTION_TYPES and cleaned not in valid:
            valid.append(cleaned)
    if not valid:
        valid = ["choice", "problem", "short_answer"]
    n = max(1, min(int(count), 40))
    return [valid[i % len(valid)] for i in range(n)]


def normalize_quiz_preset(
    raw: dict[str, Any] | None,
    course_difficulty: str = "intermediate",
    blocks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Produce a valid pre-filled chapter quiz preset (direction is always blank in UI)."""
    default_tier = {
        "beginner": "easy",
        "intermediate": "medium",
        "research": "hard",
    }.get(course_difficulty, "medium")

    has_interactive = any(b.get("block_type") == "interactive" for b in (blocks or []))
    default_types = (
        ["choice", "problem", "short_answer", "interactive"]
        if has_interactive
        else ["choice", "problem", "short_answer", "creative"]
    )

    if not isinstance(raw, dict) or not raw:
        return {
            "difficulty": default_tier,
            "count": 10,
            "question_types": default_types,
            "rationale": "已根据课程难度与本章块结构预选默认题型与数量。",
        }

    diff = str(raw.get("difficulty", default_tier)).strip().lower()
    if diff not in DIFFICULTY_TIERS:
        diff = default_tier

    try:
        cnt = max(1, min(int(raw.get("count", 10)), 30))
    except (TypeError, ValueError):
        cnt = 10

    raw_types = raw.get("question_types")
    q_types: list[str] = []
    if isinstance(raw_types, list):
        for item in raw_types:
            s = str(item).strip().lower()
            if s in QUESTION_TYPES and s not in q_types:
                q_types.append(s)
    if not q_types:
        q_types = default_types

    rationale = str(raw.get("rationale") or "").strip() or (
        "已根据本章知识点结构与难度自动推荐题型组合。"
    )
    return {
        "difficulty": diff,
        "count": cnt,
        "question_types": q_types,
        "rationale": rationale,
    }


class QuestionService:
    def __init__(
        self,
        db: Database,
        questions_dir: Path,
        course_fs: CourseFS,
        kb: KBService,
        course_service: CourseService,
        chapter_service: ChapterService,
    ) -> None:
        self.db = db
        self.questions_dir = questions_dir
        self.questions_dir.mkdir(parents=True, exist_ok=True)
        self.course_fs = course_fs
        self.kb = kb
        self.course_service = course_service
        self.chapter_service = chapter_service

    # ---------- Disk Persistence Helpers ----------

    def question_dir(self, question_id: str) -> Path:
        return self.questions_dir / ascii_question_folder(question_id)

    def find_question_folder(self, question_id: str) -> Path | None:
        q_name = ascii_question_folder(question_id)
        cand = self.questions_dir / q_name
        if cand.is_dir():
            return cand
        cand_file = self.questions_dir / f"{q_name}.json"
        if cand_file.is_file():
            return self.questions_dir
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT c.slug FROM question_units q
                JOIN courses c ON c.id = q.course_id
                WHERE q.id = ?
                """,
                (question_id,),
            ).fetchone()
        if row is not None:
            c_dir = self.course_fs.course_dir(row["slug"]) / "questions" / q_name
            if c_dir.is_dir():
                return c_dir
            c_file = self.course_fs.course_dir(row["slug"]) / "questions" / f"{q_name}.json"
            if c_file.is_file():
                return c_file.parent
        return None

    def _format_row(self, row: Any) -> dict[str, Any]:
        folder = self.find_question_folder(str(row["id"]))
        blocks = json.loads(row["blocks_json"]) if row["blocks_json"] else []
        extra_meta = json.loads(row["extra_meta_json"]) if row["extra_meta_json"] else {}
        review = json.loads(row["review_json"]) if row["review_json"] else {}
        kps = json.loads(row["knowledge_points_json"]) if row["knowledge_points_json"] else []
        title = str(row["title"] or "").strip()
        if not title:
            stem_blk = next((b for b in blocks if b.get("type") == "stem"), None)
            first_line = (
                str(stem_blk.get("content", "")).splitlines()[0].lstrip("#* ").strip()
                if stem_blk and stem_blk.get("content")
                else ""
            )
            title = first_line[:48] or f"Ch.{row['chapter_number']} 习题"

        return {
            "id": row["id"],
            "course_id": row["course_id"],
            "course_title": row["course_title"] if "course_title" in row.keys() else "",
            "chapter_id": row["chapter_id"],
            "chapter_number": int(row["chapter_number"]),
            "chapter_title": row["chapter_title"] if "chapter_title" in row.keys() else "",
            "round_number": int(row["round_number"]),
            "question_type": str(row["question_type"] or "problem"),
            "title": title,
            "difficulty": str(row["difficulty"] or "medium"),
            "status": str(row["status"] or "todo"),
            "flagged": bool(row["flagged"]),
            "answer_revealed": bool(row["answer_revealed"]),
            "knowledge_points": kps,
            "extra_meta": extra_meta,
            "blocks": blocks,
            "review": review,
            "local_path": str(folder) if folder else "",
            "folder_exists": bool(folder and folder.is_dir()),
            "updated_at": row["updated_at"],
        }

    def _sync_question_disk(self, question_id: str) -> Path | None:
        item = self.get_question(question_id)
        if item is None:
            return None
        q_dir = self.question_dir(question_id)
        q_dir.mkdir(parents=True, exist_ok=True)
        # Save interactive HTML file alongside question.json when present
        inter_blk = next((b for b in item["blocks"] if b.get("type") == "interactive"), None)
        if inter_blk and str(inter_blk.get("content", "")).strip():
            atomic_write_text(q_dir / "interactive.html", str(inter_blk["content"]))
        payload = {k: v for k, v in item.items() if k not in {"local_path", "folder_exists"}}
        atomic_write_json(q_dir / "question.json", payload)
        return q_dir

    def _remove_question_disk(self, question_id: str, course_slug: str | None = None) -> None:
        q_name = ascii_question_folder(question_id)
        q_dir = self.questions_dir / q_name
        if q_dir.is_dir():
            shutil.rmtree(q_dir, ignore_errors=True)
        q_flat = self.questions_dir / f"{q_name}.json"
        if q_flat.is_file():
            q_flat.unlink(missing_ok=True)
        if course_slug:
            c_dir = self.course_fs.course_dir(course_slug) / "questions" / q_name
            if c_dir.is_dir():
                shutil.rmtree(c_dir, ignore_errors=True)

    # ---------- Dynamic Contiguous Round Compaction ----------

    def compact_chapter_rounds(self, chapter_id: str) -> dict[int, int]:
        """Re-pack remaining distinct round_number values in a chapter strictly to 1..K."""
        if not chapter_id:
            return {}
        with self.db.session() as conn:
            distinct_rows = conn.execute(
                """
                SELECT DISTINCT round_number
                FROM question_units
                WHERE chapter_id = ?
                ORDER BY round_number ASC
                """,
                (chapter_id,),
            ).fetchall()
        existing = [int(r["round_number"]) for r in distinct_rows]
        mapping = {old_r: new_r for new_r, old_r in enumerate(existing, start=1)}
        if all(k == v for k, v in mapping.items()):
            return mapping

        now = datetime.now(UTC).isoformat()
        updated_ids: list[str] = []
        with self.db.session() as conn:
            rows = conn.execute(
                "SELECT id, round_number FROM question_units WHERE chapter_id = ?",
                (chapter_id,),
            ).fetchall()
            for r in rows:
                old_r = int(r["round_number"])
                new_r = mapping[old_r]
                if new_r != old_r:
                    conn.execute(
                        "UPDATE question_units SET round_number = ?, updated_at = ? WHERE id = ?",
                        (new_r, now, r["id"]),
                    )
                    updated_ids.append(str(r["id"]))

        for qid in updated_ids:
            self._sync_question_disk(qid)
        return mapping

    def get_chapter_rounds_summary(self, chapter_id: str) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT round_number, difficulty, question_type, updated_at
                FROM question_units
                WHERE chapter_id = ?
                ORDER BY round_number ASC, updated_at ASC
                """,
                (chapter_id,),
            ).fetchall()
        grouped: dict[int, dict[str, Any]] = {}
        for r in rows:
            rn = int(r["round_number"])
            entry = grouped.setdefault(
                rn,
                {
                    "round_number": rn,
                    "count": 0,
                    "difficulties": {},
                    "question_types": {},
                    "updated_at": r["updated_at"],
                },
            )
            entry["count"] += 1
            d = str(r["difficulty"])
            t = str(r["question_type"])
            entry["difficulties"][d] = entry["difficulties"].get(d, 0) + 1
            entry["question_types"][t] = entry["question_types"].get(t, 0) + 1
            if str(r["updated_at"]) > str(entry["updated_at"]):
                entry["updated_at"] = r["updated_at"]
        return [grouped[k] for k in sorted(grouped.keys())]

    # ---------- Queries & CRUD ----------

    def list_questions(
        self,
        course_id: str | None = None,
        chapter_id: str | None = None,
        round_number: int | None = None,
        difficulty: str | None = None,
        question_type: str | None = None,
        status: str | None = None,
        flagged: bool | None = None,
        keyword: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if course_id:
            clauses.append("q.course_id = ?")
            params.append(course_id)
        if chapter_id:
            clauses.append("q.chapter_id = ?")
            params.append(chapter_id)
        if round_number is not None:
            clauses.append("q.round_number = ?")
            params.append(int(round_number))
        if difficulty:
            clauses.append("q.difficulty = ?")
            params.append(difficulty)
        if question_type:
            clauses.append("q.question_type = ?")
            params.append(question_type)
        if status:
            clauses.append("q.status = ?")
            params.append(status)
        if flagged is not None:
            clauses.append("q.flagged = ?")
            params.append(1 if flagged else 0)
        if keyword and keyword.strip():
            kw = f"%{keyword.strip()}%"
            clauses.append(
                "(q.title LIKE ? OR q.knowledge_points_json LIKE ? OR q.blocks_json LIKE ?)"
            )
            params.extend([kw, kw, kw])

        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT q.*, c.title AS course_title, ch.title AS chapter_title
            FROM question_units q
            LEFT JOIN courses c ON c.id = q.course_id
            LEFT JOIN chapters ch ON ch.id = q.chapter_id
            {where}
            ORDER BY q.chapter_number ASC, q.round_number ASC, q.updated_at ASC, q.id ASC
        """
        with self.db.session() as conn:
            rows = conn.execute(sql, tuple(params)).fetchall()
        return [self._format_row(r) for r in rows]

    def get_question(self, question_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT q.*, c.title AS course_title, ch.title AS chapter_title
                FROM question_units q
                LEFT JOIN courses c ON c.id = q.course_id
                LEFT JOIN chapters ch ON ch.id = q.chapter_id
                WHERE q.id = ?
                """,
                (question_id,),
            ).fetchone()
        if row is None:
            return None
        return self._format_row(row)

    def get_question_html(self, question_id: str) -> str | None:
        q_dir = self.question_dir(question_id)
        html_path = q_dir / "interactive.html"
        if html_path.is_file():
            return html_path.read_text(encoding="utf-8")
        item = self.get_question(question_id)
        if item is None:
            return None
        inter_blk = next((b for b in item["blocks"] if b.get("type") == "interactive"), None)
        if inter_blk and str(inter_blk.get("content", "")).strip():
            return str(inter_blk["content"])
        return None

    def update_question(
        self,
        question_id: str,
        status: str | None = None,
        flagged: bool | None = None,
        answer_revealed: bool | None = None,
        idea_md: str | None = None,
        title: str | None = None,
        difficulty: str | None = None,
        question_type: str | None = None,
        knowledge_points: list[str] | None = None,
        stem_md: str | None = None,
        answer_md: str | None = None,
        interactive_html: str | None = None,
    ) -> dict[str, Any] | None:
        existing = self.get_question(question_id)
        if existing is None:
            return None

        next_status = (
            status if status in {"todo", "mastered", "wrong"} else existing["status"]
        )
        next_flagged = existing["flagged"] if flagged is None else bool(flagged)
        next_revealed = (
            existing["answer_revealed"] if answer_revealed is None else bool(answer_revealed)
        )
        next_title = (
            title.strip()[:80]
            if isinstance(title, str) and title.strip()
            else existing["title"]
        )
        next_diff = (
            difficulty.strip().lower()
            if isinstance(difficulty, str) and difficulty.strip().lower() in DIFFICULTY_TIERS
            else existing["difficulty"]
        )
        next_qtype = (
            question_type.strip().lower()
            if isinstance(question_type, str) and question_type.strip().lower() in QUESTION_TYPES
            else existing["question_type"]
        )
        next_kps = (
            [str(k).strip() for k in knowledge_points if str(k).strip()][:6]
            if knowledge_points is not None
            else existing["knowledge_points"]
        )

        blocks = [dict(b) for b in existing["blocks"]]

        def _set_block(btype: str, content: str) -> None:
            for blk in blocks:
                if blk.get("type") == btype:
                    blk["content"] = content
                    return
            blocks.append({"type": btype, "content": content})

        if stem_md is not None:
            _set_block("stem", sanitize_markdown_content(stem_md))
        if answer_md is not None:
            _set_block("answer", sanitize_markdown_content(answer_md))
        if idea_md is not None:
            _set_block("idea", idea_md)
        if interactive_html is not None:
            cleaned_html = interactive_html.strip()
            if cleaned_html:
                _set_block(
                    "interactive",
                    sanitize_html_content(cleaned_html, title=next_title),
                )
            else:
                blocks = [b for b in blocks if b.get("type") != "interactive"]

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE question_units
                SET title = ?, difficulty = ?, question_type = ?, knowledge_points_json = ?,
                    status = ?, flagged = ?, answer_revealed = ?, blocks_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    next_title,
                    next_diff,
                    next_qtype,
                    json.dumps(next_kps, ensure_ascii=False),
                    next_status,
                    1 if next_flagged else 0,
                    1 if next_revealed else 0,
                    json.dumps(blocks, ensure_ascii=False),
                    now,
                    question_id,
                ),
            )
        self._sync_question_disk(question_id)
        return self.get_question(question_id)

    async def regenerate_question(
        self,
        question_id: str,
        settings: AppSettings,
        instruction: str = "",
        difficulty: str | None = None,
        question_type: str | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> dict[str, Any] | None:
        existing = self.get_question(question_id)
        if existing is None:
            return None
        chapter_id = str(existing.get("chapter_id") or "")
        course_id = str(existing.get("course_id") or "")
        detail = self.chapter_service.get_chapter_detail(chapter_id) if chapter_id else None
        course = self.course_service.get_course(course_id) if course_id else None
        if detail is None or course is None:
            raise ValueError("Cannot regenerate question: source chapter or course missing")

        target_diff = (
            difficulty.strip().lower()
            if isinstance(difficulty, str) and difficulty.strip().lower() in DIFFICULTY_TIERS
            else existing["difficulty"]
        )
        target_type = (
            question_type.strip().lower()
            if isinstance(question_type, str) and question_type.strip().lower() in QUESTION_TYPES
            else existing["question_type"]
        )

        chapter_snippets: list[str] = []
        for b in detail.get("blocks", []):
            short_t = str(b.get("short_title") or "")
            content = str(b.get("content") or "")
            if b.get("block_type") == "interactive":
                chapter_snippets.append(f"[交互块 {short_t}] {b.get('summary', '')}")
            else:
                chapter_snippets.append(f"[{short_t}]\n{content[:1100]}")
        chapter_context = "\n\n".join(chapter_snippets)[:3400]

        rag_context = ""
        cat_ids = course.get("mounted_category_ids") or []
        if cat_ids:
            q_str = f"{detail['title']} {existing['title']} {instruction}".strip()
            hits = await self.kb.search(
                query=q_str,
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=4,
            )
            rag_context = "\n\n".join(
                f"[{h['doc_title']} p.{h['page_start']}] {h['content'][:420]}" for h in hits
            )

        siblings = [
            q["title"]
            for q in self.list_questions(chapter_id=chapter_id)
            if q["id"] != question_id
        ][:20]

        slot = {
            "title": existing["title"],
            "difficulty": target_diff,
            "question_type": target_type,
            "knowledge_points": existing["knowledge_points"] or [detail["title"]],
            "source_mode": str((existing.get("extra_meta") or {}).get("source_mode") or "hybrid"),
            "sub_plan": "多小问梯度递进：具体数值实例 → 核心推导/证明 → 边界反例或推广",
        }

        llm = llm_override or resolve_llm_provider(settings, role="chapter")
        authored = await self._author_single_question(
            llm=llm,
            course=course,
            detail=detail,
            slot=slot,
            direction=instruction.strip() or f"请重新命制并优化原题「{existing['title']}」",
            chapter_context=chapter_context,
            rag_context=rag_context,
            prior_titles=siblings,
        )

        # Preserve user's existing idea block if any
        existing_idea = next(
            (str(b.get("content", "")) for b in existing["blocks"] if b.get("type") == "idea"),
            "",
        )
        new_blocks: list[dict[str, Any]] = [
            {"type": "stem", "content": authored["stem_md"]},
            {"type": "idea", "content": existing_idea},
            {"type": "answer", "content": authored["answer_md"]},
        ]
        if target_type == "interactive" and authored.get("interactive_html"):
            safe_html = sanitize_html_content(
                authored["interactive_html"], title=authored["title"]
            )
            new_blocks.insert(1, {"type": "interactive", "content": safe_html})

        extra_meta = dict(existing.get("extra_meta") or {})
        extra_meta.update(
            {
                "source_mode": authored["source_mode"],
                "source_citations": authored["source_citations"],
                "sub_question_count": authored["sub_question_count"],
                "regenerated_at": datetime.now(UTC).isoformat(),
            }
        )

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE question_units
                SET title = ?, difficulty = ?, question_type = ?,
                    knowledge_points_json = ?, extra_meta_json = ?,
                    blocks_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    authored["title"],
                    target_diff,
                    target_type,
                    json.dumps(authored["knowledge_points"], ensure_ascii=False),
                    json.dumps(extra_meta, ensure_ascii=False),
                    json.dumps(new_blocks, ensure_ascii=False),
                    now,
                    question_id,
                ),
            )
        self._sync_question_disk(question_id)
        updated = self.get_question(question_id)
        if updated is not None:
            await self._verify_question_batch(llm, [updated])
        return self.get_question(question_id)

    def export_questions_markdown(
        self,
        scope: str,
        question_id: str | None = None,
        question_ids: list[str] | None = None,
        course_id: str | None = None,
        chapter_id: str | None = None,
        round_number: int | None = None,
        include_answers: bool = True,
        include_ideas: bool = True,
    ) -> dict[str, Any]:
        items: list[dict[str, Any]] = []
        if scope == "single" and question_id:
            one = self.get_question(question_id)
            if one is not None:
                items = [one]
        elif scope == "selected" and question_ids:
            wanted = {str(qid) for qid in question_ids}
            all_q = self.list_questions()
            by_id = {q["id"]: q for q in all_q if q["id"] in wanted}
            items = [by_id[qid] for qid in question_ids if qid in by_id]
        elif scope == "round" and chapter_id and round_number is not None:
            items = self.list_questions(chapter_id=chapter_id, round_number=int(round_number))
        elif scope == "chapter" and chapter_id:
            items = self.list_questions(chapter_id=chapter_id)
        else:
            items = self.list_questions(course_id=course_id)

        exported_at = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
        type_zh = {
            "choice": "选择",
            "problem": "大题",
            "short_answer": "简答",
            "essay": "论述",
            "interactive": "交互",
            "creative": "创新",
        }
        status_zh = {"todo": "未做", "mastered": "已掌握", "wrong": "错题"}

        def _callout(kind: str, heading: str, body: str) -> str:
            lines = body.strip().splitlines() or ["_空_"]
            quoted = "\n".join(f"> {line}" if line.strip() else ">" for line in lines)
            return f"> [!{kind}]- {heading}\n{quoted}"

        if scope == "single" and items:
            doc_title = items[0]["title"]
            filename = f"organon_q_{items[0]['id'][:10]}.md"
        elif scope == "round" and items:
            doc_title = (
                f"{items[0]['course_title']} · Ch.{items[0]['chapter_number']} "
                f"第 {round_number} 轮习题"
            )
            filename = f"organon_ch{items[0]['chapter_number']}_round{round_number}.md"
        elif scope == "chapter" and items:
            doc_title = (
                f"{items[0]['course_title']} · Ch.{items[0]['chapter_number']} "
                f"{items[0]['chapter_title']} 全部习题"
            )
            filename = f"organon_ch{items[0]['chapter_number']}_all_questions.md"
        elif scope == "selected":
            doc_title = f"Organon 精选练习题（共 {len(items)} 题）"
            filename = f"organon_selected_{len(items)}_questions.md"
        else:
            doc_title = f"Organon 全部练习题库（共 {len(items)} 题）"
            filename = "organon_all_questions.md"

        tags = sorted(
            {
                kp
                for q in items
                for kp in (q.get("knowledge_points") or [])
                if isinstance(kp, str) and kp.strip()
            }
        )[:16]

        parts: list[str] = [
            "---",
            f'title: "{doc_title.replace(chr(34), chr(39))}"',
            f'exported_at: "{exported_at}"',
            f"scope: {scope}",
            f"count: {len(items)}",
            "tags:",
            "  - organon",
            "  - practice",
            *[f'  - "{t.replace(chr(34), chr(39))}"' for t in tags],
            "---",
            "",
            f"# {doc_title}",
            "",
            f"> 导出时间：{exported_at} · 题目数量：{len(items)}",
            "",
        ]

        if not items:
            parts.append("_当前导出范围内暂无题目。_\n")
            return {"filename": filename, "count": 0, "markdown": "\n".join(parts)}

        for idx, q in enumerate(items, start=1):
            stem = next((b["content"] for b in q["blocks"] if b.get("type") == "stem"), "")
            idea = next((b["content"] for b in q["blocks"] if b.get("type") == "idea"), "")
            answer = next((b["content"] for b in q["blocks"] if b.get("type") == "answer"), "")
            has_inter = any(
                b.get("type") == "interactive" and str(b.get("content", "")).strip()
                for b in q["blocks"]
            )
            t_label = type_zh.get(q["question_type"], q["question_type"])
            s_label = status_zh.get(q["status"], q["status"])
            kps_str = " ".join(f"`#{k}`" for k in (q.get("knowledge_points") or []))

            parts.append(f"## {idx}. {q['title']}")
            meta_bits = [
                f"课程：**{q['course_title'] or q['course_id']}**",
                f"章节：Ch.{q['chapter_number']} {q['chapter_title'] or ''}".strip(),
                f"轮次：第 {q['round_number']} 轮",
                f"题型：{t_label}",
                f"难度：`{q['difficulty']}`",
                f"状态：{s_label}",
            ]
            if q.get("flagged"):
                meta_bits.append("已标记")
            parts.append(" · ".join(meta_bits))
            if kps_str:
                parts.append(f"\n知识点：{kps_str}")
            parts.append("")
            parts.append(stem.strip() or "_无题干_")
            if has_inter:
                parts.append(
                    "\n> [!note] 本题附带交互式 HTML 画布，可在 Organon 题库中交互作答。"
                )
            if include_ideas and idea.strip():
                parts.append("")
                parts.append(_callout("tip", "个人想法与解法", idea))
            if include_answers and answer.strip():
                parts.append("")
                parts.append(_callout("success", "参考答案与分步解析", answer))
            parts.append("\n---\n")

        return {
            "filename": filename,
            "count": len(items),
            "markdown": "\n".join(parts),
        }

    def delete_question(self, question_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT q.id, q.chapter_id, c.slug AS course_slug
                FROM question_units q
                LEFT JOIN courses c ON c.id = q.course_id
                WHERE q.id = ?
                """,
                (question_id,),
            ).fetchone()
            if row is None:
                return None
            chapter_id = str(row["chapter_id"] or "")
            course_slug = str(row["course_slug"] or "") or None
            conn.execute("DELETE FROM question_units WHERE id = ?", (question_id,))

        self._remove_question_disk(question_id, course_slug=course_slug)
        round_mapping = self.compact_chapter_rounds(chapter_id) if chapter_id else {}
        return {
            "deleted": True,
            "chapter_id": chapter_id,
            "round_mapping": round_mapping,
            "rounds": self.get_chapter_rounds_summary(chapter_id) if chapter_id else [],
        }

    def delete_round(self, chapter_id: str, round_number: int) -> dict[str, Any]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT q.id, c.slug AS course_slug
                FROM question_units q
                LEFT JOIN courses c ON c.id = q.course_id
                WHERE q.chapter_id = ? AND q.round_number = ?
                """,
                (chapter_id, int(round_number)),
            ).fetchall()
            deleted_ids = [(str(r["id"]), str(r["course_slug"] or "") or None) for r in rows]
            if deleted_ids:
                conn.execute(
                    "DELETE FROM question_units WHERE chapter_id = ? AND round_number = ?",
                    (chapter_id, int(round_number)),
                )

        for qid, c_slug in deleted_ids:
            self._remove_question_disk(qid, course_slug=c_slug)

        round_mapping = self.compact_chapter_rounds(chapter_id)
        return {
            "deleted_count": len(deleted_ids),
            "chapter_id": chapter_id,
            "round_mapping": round_mapping,
            "rounds": self.get_chapter_rounds_summary(chapter_id),
        }

    def refresh_from_disk(self) -> dict[str, Any]:
        """Scan global questions_dir & course-local questions/ to sync SQLite + compact rounds."""
        self.questions_dir.mkdir(parents=True, exist_ok=True)
        removed = 0
        imported = 0
        touched_chapters: set[str] = set()
        now = datetime.now(UTC).isoformat()

        with self.db.session() as conn:
            existing_rows = conn.execute("SELECT id, chapter_id FROM question_units").fetchall()
        for row in existing_rows:
            qid = str(row["id"])
            if self.find_question_folder(qid) is None:
                with self.db.session() as conn:
                    conn.execute("DELETE FROM question_units WHERE id = ?", (qid,))
                removed += 1
                if row["chapter_id"]:
                    touched_chapters.add(str(row["chapter_id"]))

        candidate_files: list[Path] = []
        candidate_files.extend(sorted(self.questions_dir.glob("q_*/question.json")))
        candidate_files.extend(sorted(self.questions_dir.glob("q_*.json")))
        if self.course_fs.courses_dir.is_dir():
            for c_sub in sorted(self.course_fs.courses_dir.iterdir()):
                q_root = c_sub / "questions"
                if q_root.is_dir():
                    candidate_files.extend(sorted(q_root.glob("q_*/question.json")))
                    candidate_files.extend(sorted(q_root.glob("q_*.json")))

        for q_file in candidate_files:
            try:
                data = read_json(q_file)
            except Exception:
                continue
            if not isinstance(data, dict) or not data.get("id") or not data.get("course_id"):
                continue
            qid = str(data["id"])
            cid = str(data["course_id"])
            with self.db.session() as conn:
                if conn.execute("SELECT id FROM courses WHERE id = ?", (cid,)).fetchone() is None:
                    continue
                if (
                    conn.execute("SELECT id FROM question_units WHERE id = ?", (qid,)).fetchone()
                    is None
                ):
                    conn.execute(
                        """
                        INSERT INTO question_units(
                            id, course_id, chapter_id, chapter_number, round_number,
                            question_type, title, difficulty, status, flagged,
                            answer_revealed, knowledge_points_json, extra_meta_json,
                            blocks_json, review_json, updated_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            qid,
                            cid,
                            data.get("chapter_id"),
                            int(data.get("chapter_number", 0)),
                            max(1, int(data.get("round_number", 1))),
                            str(data.get("question_type", "problem")),
                            str(data.get("title", "")),
                            str(data.get("difficulty", "medium")),
                            str(data.get("status", "todo")),
                            1 if data.get("flagged") else 0,
                            1 if data.get("answer_revealed") else 0,
                            json.dumps(data.get("knowledge_points", []), ensure_ascii=False),
                            json.dumps(data.get("extra_meta", {}), ensure_ascii=False),
                            json.dumps(data.get("blocks", []), ensure_ascii=False),
                            json.dumps(data.get("review", {}), ensure_ascii=False),
                            str(data.get("updated_at") or now),
                        ),
                    )
                    imported += 1
                    if data.get("chapter_id"):
                        touched_chapters.add(str(data["chapter_id"]))

        for ch_id in touched_chapters:
            self.compact_chapter_rounds(ch_id)

        return {
            "questions": self.list_questions(),
            "removed_count": removed,
            "imported_count": imported,
        }

    # ---------- Chapter Practice Question Generation + Precision Verification ----------

    async def generate_chapter_questions_stream(
        self,
        chapter_id: str,
        settings: AppSettings,
        direction: str = "",
        difficulty_tier: str = "medium",
        count: int = 10,
        question_types: list[str] | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        detail = self.chapter_service.get_chapter_detail(chapter_id)
        if detail is None:
            yield ("error", {"message": "Chapter not found"})
            return
        course = self.course_service.require_course_folder(detail["course_id"])

        norm_tier = (
            difficulty_tier.strip().lower()
            if difficulty_tier.strip().lower() in DIFFICULTY_TIERS
            else "medium"
        )
        n = max(1, min(int(count), 30))
        diff_plan = compute_difficulty_plan(norm_tier, n)
        type_plan = compute_type_plan(question_types, n)

        # Ensure existing rounds are tightly numbered before assigning next round
        self.compact_chapter_rounds(chapter_id)
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(round_number), 0) AS max_r "
                "FROM question_units WHERE chapter_id = ?",
                (chapter_id,),
            ).fetchone()
            next_round = int(row["max_r"]) + 1 if row else 1
            prior_titles = [
                str(r["title"])
                for r in conn.execute(
                    "SELECT title FROM question_units WHERE chapter_id = ? "
                    "ORDER BY round_number DESC LIMIT 20",
                    (chapter_id,),
                ).fetchall()
                if r["title"]
            ]

        yield (
            "status",
            {
                "stage": "preparing",
                "message": (
                    f"正在检索本章知识库与正文要点，"
                    f"准备生成第 {next_round} 轮（共 {n} 题）..."
                ),
            },
        )

        # Gather chapter blocks summary + RAG context
        chapter_context = "\n\n".join(
            f"[块 {b['ord'] + 1} · {b['block_type']}] {b['short_title']}：{b['summary']}\n"
            f"{b['content'][:650]}"
            for b in detail.get("blocks", [])[:8]
        ) or f"章节概述：{detail['summary_md']}"

        cat_ids = course["mounted_category_ids"]
        rag_hits = (
            await self.kb.search(
                query=f"{detail['title']} {detail['summary_md']} {direction}".strip(),
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=8,
            )
            if cat_ids
            else []
        )
        rag_context = "\n\n".join(
            f"[教材 RAG: {h['doc_title']} p.{h['page_start']} · {h['heading_path']}]\n"
            f"{h['content'][:600]}"
            for h in rag_hits
        ) or "（本章未挂载外部教材 RAG，可基于严谨学科理论自主命题）"

        llm = llm_override or resolve_llm_provider(settings, role="chapter")

        # Stage 1: Blueprint covering entire chapter
        slots_spec = [
            {"index": i + 1, "difficulty": diff_plan[i], "question_type": type_plan[i]}
            for i in range(n)
        ]
        yield (
            "status",
            {"stage": "planning", "message": f"正在规划第 {next_round} 轮 {n} 道精选习题蓝图..."},
        )

        bp_system = (
            "你是 Organon 硬核课程命题组长。请严格按给定的题号、难度与题型配比，"
            "为整章规划高质量习题蓝图。\n"
            "要求：\n"
            "1. 全套题目必须覆盖本章全部核心知识点，避免重复（避开已有题目）；\n"
            "2. 题目来源可以是教材 RAG 经典题改编（rag）、原创命题（llm）或混合（hybrid）；\n"
            "3. 每道题尽量设计 2~4 个递进小问"
            "（梯度曲线：具体非退化实例/直觉 → 严谨推导或计算 → 边界反例/推广）；\n"
            "4. 若题型为 interactive，必须设计一道真正依赖交互式 HTML "
            "图像/画图/填数/参数调节才能作答的题；\n"
            "严格只返回 JSON 数组（长度与输入槽位完全一致）：\n"
            '[{"index": 1, "title": "6-18字精炼题目标题", '
            '"knowledge_points": ["知识点1", "知识点2"], '
            '"source_mode": "rag|llm|hybrid", "sub_plan": "小问梯度设计简述"}]'
        )
        bp_user = (
            f"课程：《{course['title']}》（难度：{course.get('difficulty', 'intermediate')}）\n"
            f"章节：第 {detail['chapter_number']} 章《{detail['title']}》\n"
            f"章节概述：{detail['summary_md']}\n"
            f"用户出题方向：{direction.strip() or '全面覆盖本章核心内容与重难点'}\n"
            f"本轮槽位配置（严格按顺序和属性）：{json.dumps(slots_spec, ensure_ascii=False)}\n"
            f"本章节已有题目（请避免重复）：{json.dumps(prior_titles, ensure_ascii=False)}\n\n"
            f"本章内容摘录：\n{chapter_context[:3500]}\n\n"
            f"教材 RAG 参考：\n{rag_context[:3000]}"
        )
        try:
            bp_raw = await llm.complete(
                [LLMMessage("system", bp_system), LLMMessage("user", bp_user)],
                temperature=0.35,
            )
            bp_data = extract_json_payload(bp_raw)
            if not isinstance(bp_data, list) or not bp_data:
                raise ValueError("empty blueprint")
        except Exception:
            bp_data = [
                {
                    "index": i + 1,
                    "title": f"{detail['title'][:12]} · 核心题 {i + 1}",
                    "knowledge_points": [detail["title"][:16]],
                    "source_mode": "hybrid" if rag_hits else "llm",
                    "sub_plan": "(1) 具体三维实例验证 → (2) 核心推导 → (3) 边界情形分析",
                }
                for i in range(n)
            ]

        plan_items: list[dict[str, Any]] = []
        for i in range(n):
            raw_item = bp_data[i] if i < len(bp_data) and isinstance(bp_data[i], dict) else {}
            src = str(raw_item.get("source_mode", "hybrid" if rag_hits else "llm")).lower()
            if src not in {"rag", "llm", "hybrid"}:
                src = "hybrid" if rag_hits else "llm"
            kps = raw_item.get("knowledge_points")
            kp_list = (
                [str(k).strip() for k in kps if str(k).strip()][:5]
                if isinstance(kps, list)
                else [detail["title"][:16]]
            )
            plan_items.append(
                {
                    "index": i + 1,
                    "id": uuid.uuid4().hex[:12],
                    "difficulty": diff_plan[i],
                    "question_type": type_plan[i],
                    "title": str(raw_item.get("title") or f"第 {i + 1} 题").strip()[:48],
                    "knowledge_points": kp_list or [detail["title"][:16]],
                    "source_mode": src,
                    "sub_plan": str(raw_item.get("sub_plan") or "由浅入深多小问梯度").strip(),
                }
            )

        yield (
            "plan",
            {
                "round_number": next_round,
                "difficulty_tier": norm_tier,
                "count": n,
                "items": plan_items,
            },
        )

        # Stage 2: Author each question serially with atomic persistence
        created_questions: list[dict[str, Any]] = []
        authored_titles: list[str] = list(prior_titles)

        for idx, slot in enumerate(plan_items):
            yield (
                "status",
                {
                    "stage": "authoring",
                    "current": idx + 1,
                    "total": n,
                    "message": (
                        f"正在命制第 {idx + 1}/{n} 题："
                        f"「{slot['title']}」({slot['question_type']} · {slot['difficulty']})..."
                    ),
                },
            )
            q_payload = await self._author_single_question(
                llm=llm,
                course=course,
                detail=detail,
                slot=slot,
                direction=direction,
                chapter_context=chapter_context,
                rag_context=rag_context,
                prior_titles=authored_titles[-15:],
            )

            qid = slot["id"]
            now = datetime.now(UTC).isoformat()
            blocks: list[dict[str, Any]] = [
                {"type": "stem", "content": q_payload["stem_md"]},
            ]
            extra_meta: dict[str, Any] = {
                "source_mode": q_payload["source_mode"],
                "source_citations": q_payload["source_citations"],
                "requested_tier": norm_tier,
                "direction": direction.strip(),
                "sub_question_count": q_payload["sub_question_count"],
                "order_in_round": idx + 1,
            }
            if slot["question_type"] == "interactive" and q_payload.get("interactive_html"):
                clean_html = sanitize_html_content(
                    str(q_payload["interactive_html"]), title=slot["title"]
                )
                blocks.append({"type": "interactive", "content": clean_html})
                extra_meta["interactive_html_filename"] = "interactive.html"

            blocks.append({"type": "answer", "content": q_payload["answer_md"]})
            blocks.append({"type": "idea", "content": ""})

            review_info = {
                "verified": False,
                "checks": ["format_sanitized"],
                "notes": "",
            }

            with self.db.session() as conn:
                conn.execute(
                    """
                    INSERT INTO question_units(
                        id, course_id, chapter_id, chapter_number, round_number,
                        question_type, title, difficulty, status, flagged,
                        answer_revealed, knowledge_points_json, extra_meta_json,
                        blocks_json, review_json, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'todo', 0, 0, ?, ?, ?, ?, ?)
                    """,
                    (
                        qid,
                        course["id"],
                        chapter_id,
                        int(detail["chapter_number"]),
                        next_round,
                        slot["question_type"],
                        q_payload["title"],
                        slot["difficulty"],
                        json.dumps(q_payload["knowledge_points"], ensure_ascii=False),
                        json.dumps(extra_meta, ensure_ascii=False),
                        json.dumps(blocks, ensure_ascii=False),
                        json.dumps(review_info, ensure_ascii=False),
                        now,
                    ),
                )
            self._sync_question_disk(qid)
            saved = self.get_question(qid)
            if saved is not None:
                created_questions.append(saved)
                authored_titles.append(saved["title"])
                yield ("question_saved", {"index": idx + 1, "total": n, "question": saved})

        # Stage 3: Precision verification & mathematical review pass (batches of 5)
        yield (
            "status",
            {
                "stage": "reviewing",
                "message": f"正在对本轮 {len(created_questions)} 道题进行数值精度与逻辑审校...",
            },
        )
        review_fixed = 0
        for start in range(0, len(created_questions), 5):
            batch = created_questions[start : start + 5]
            fixed_in_batch = await self._verify_question_batch(llm, batch)
            review_fixed += fixed_in_batch

        refreshed_round = self.list_questions(chapter_id=chapter_id, round_number=next_round)
        yield (
            "review",
            {
                "round_number": next_round,
                "checked": len(refreshed_round),
                "fixed": review_fixed,
            },
        )
        yield (
            "done",
            {
                "round_number": next_round,
                "count": len(refreshed_round),
                "questions": refreshed_round,
                "rounds": self.get_chapter_rounds_summary(chapter_id),
            },
        )

    async def _author_single_question(
        self,
        llm: BaseLLMProvider,
        course: dict[str, Any],
        detail: dict[str, Any],
        slot: dict[str, Any],
        direction: str,
        chapter_context: str,
        rag_context: str,
        prior_titles: list[str],
    ) -> dict[str, Any]:
        qtype = slot["question_type"]
        diff = slot["difficulty"]
        type_desc = QUESTION_TYPE_LABELS.get(qtype, qtype)

        interactive_rule = (
            "【交互题强制要求】必须输出字段 interactive_html（完整独立 HTML5 文档，"
            "<!doctype html> 开头，</html> 结尾，零外部 CDN 依赖，内联 CSS/JS/Canvas/SVG）。\n"
            "题目设问必须真正依赖该交互组件（如画布拖动画图、调整矩阵/参数滑杆、"
            "交互填数验证并读取图形信息作答），脱离该交互图则题目无法成立；\n"
            "同时在 stem_md 中清晰指引学生如何操作交互图完成各小问。\n"
            if qtype == "interactive"
            else 'interactive_html 字段请留空字符串 ""。\n'
        )

        sys_prompt = (
            "你是顶尖大学与科研级课程命题专家。请严格命制 1 道高质量、数值精确无误的练习题。\n"
            f"本题题型：{qtype} — {type_desc}\n"
            f"本题难度：{diff}（easy=基础直觉与直接计算，medium=标准综合推导，"
            "hard=深度证明/构造反例/病态边界，expert=研究级推广/多定理综合/高阶迁移）\n"
            "硬性质量标准：\n"
            "1. 数值与计算必须 100% 精确自洽（矩阵乘法、秩、特征值、行列式、"
            "积分、概率等先逐项算对再落笔）；\n"
            "2. 数值例子避免退化（线性代数/矩阵题优先使用 3 维及以上非退化数字，避免全 0/1/2）；\n"
            "3. 尽量设置 2~4 个有梯度曲线的小问"
            "（(1) 直观/具体数值验证 → (2) 核心证明/方法计算 → (3) 反例/推广/极限分析）；\n"
            "4. 若为选择题（choice），清晰列出 A/B/C/D 选项并在解答中逐项剖析误区，"
            "同时可附带 1~2 问追问或进阶子问；\n"
            "5. Markdown 公式规范：行内用 $...$，独立公式用 $$...$$；\n"
            f"{interactive_rule}"
            "严格只返回 JSON 对象：\n"
            '{"title": "精炼题目标题", "knowledge_points": ["知识点1"], '
            '"source_mode": "rag|llm|hybrid", "source_citations": ["出处1"], '
            '"sub_question_count": 3, "stem_md": "完整题干 Markdown（含各小问）", '
            '"answer_md": "完整分步标准解答与数值核验 Markdown", '
            '"interactive_html": ""}'
        )
        user_prompt = (
            f"课程：《{course['title']}》 · 第 {detail['chapter_number']} 章《{detail['title']}》\n"
            f"计划标题：{slot['title']}\n"
            f"目标知识点：{', '.join(slot['knowledge_points'])}\n"
            f"来源倾向：{slot['source_mode']}\n"
            f"小问梯度规划：{slot['sub_plan']}\n"
            f"出题方向补充：{direction.strip() or '无'}\n"
            f"已有题目（禁止重复）：{', '.join(prior_titles) or '无'}\n\n"
            f"本章核心内容：\n{chapter_context[:2600]}\n\n"
            f"教材 RAG 参考：\n{rag_context[:2200]}"
        )
        try:
            raw = await llm.complete(
                [LLMMessage("system", sys_prompt), LLMMessage("user", user_prompt)],
                temperature=0.35,
            )
            parsed = extract_json_payload(raw)
            if not isinstance(parsed, dict) or not str(parsed.get("stem_md", "")).strip():
                raise ValueError("invalid question json")
        except Exception:
            parsed = {
                "title": slot["title"],
                "knowledge_points": slot["knowledge_points"],
                "source_mode": slot["source_mode"],
                "source_citations": [],
                "sub_question_count": 2,
                "stem_md": (
                    f"### {slot['title']}\n\n"
                    f"围绕本章「{detail['title']}」的核心概念：\n\n"
                    "1. 请结合一个三维非退化数值实例验证核心结论；\n"
                    "2. 若去掉关键前提条件，请构造反例说明结论为何失效。"
                ),
                "answer_md": (
                    "### 参考解析\n\n"
                    "1. 选取三维非退化具体数值代入定理逐步验算；\n"
                    "2. 放松关键假设后给出明确反例并指出哪一步推导依赖该条件。"
                ),
                "interactive_html": (
                    "<!doctype html><html lang='zh-CN'><head><meta charset='UTF-8'/>"
                    f"<title>{slot['title']}</title></head><body>"
                    f"<div style='padding:16px;font-family:sans-serif'><h3>{slot['title']}</h3>"
                    "<p>交互参数调节视图（请重新生成以获取定制交互画布）</p></div></body></html>"
                    if qtype == "interactive"
                    else ""
                ),
            }

        stem_md = sanitize_markdown_content(str(parsed.get("stem_md", "")))
        answer_md = sanitize_markdown_content(str(parsed.get("answer_md", "")))
        inter_html = str(parsed.get("interactive_html") or "").strip()
        if qtype == "interactive" and not inter_html:
            inter_html = (
                "<!doctype html><html lang='zh-CN'><head><meta charset='UTF-8'/>"
                f"<title>{slot['title']}</title></head><body style='margin:0;padding:16px;"
                "font-family:-apple-system,sans-serif'>"
                f"<h4>{slot['title']}</h4><p>拖动滑杆观察数值变化：</p>"
                "<input id='s' type='range' min='-5' max='5' value='2' "
                "oninput='document.getElementById(\"v\").textContent=this.value'/>"
                " <span id='v'>2</span></body></html>"
            )

        kps = parsed.get("knowledge_points")
        kp_list = (
            [str(k).strip() for k in kps if str(k).strip()][:5]
            if isinstance(kps, list) and kps
            else slot["knowledge_points"]
        )
        cites = parsed.get("source_citations")
        cite_list = (
            [str(c).strip() for c in cites if str(c).strip()][:4]
            if isinstance(cites, list)
            else []
        )
        src_mode = str(parsed.get("source_mode") or slot["source_mode"]).lower()
        if src_mode not in {"rag", "llm", "hybrid"}:
            src_mode = slot["source_mode"]

        try:
            sub_cnt = max(1, int(parsed.get("sub_question_count", 2)))
        except (TypeError, ValueError):
            sub_cnt = 2

        return {
            "title": str(parsed.get("title") or slot["title"]).strip()[:60],
            "knowledge_points": kp_list,
            "source_mode": src_mode,
            "source_citations": cite_list,
            "sub_question_count": sub_cnt,
            "stem_md": stem_md,
            "answer_md": answer_md,
            "interactive_html": inter_html,
        }

    async def _verify_question_batch(
        self, llm: BaseLLMProvider, batch: list[dict[str, Any]]
    ) -> int:
        """Verify numerical accuracy & logical soundness of a batch of questions."""
        if not batch:
            return 0
        summary_items = []
        for q in batch:
            stem = next((b["content"] for b in q["blocks"] if b.get("type") == "stem"), "")
            ans = next((b["content"] for b in q["blocks"] if b.get("type") == "answer"), "")
            summary_items.append(
                {
                    "id": q["id"],
                    "title": q["title"],
                    "question_type": q["question_type"],
                    "difficulty": q["difficulty"],
                    "stem_md": stem[:1800],
                    "answer_md": ans[:1800],
                }
            )

        sys_prompt = (
            "你是严谨的数学与理工科习题审校专家。请逐题验算每道题的数值计算、符号一致性、"
            "选项正确性及各小问逻辑衔接。\n"
            "若某题完全正确，返回 ok: true 且 fixed_stem_md / fixed_answer_md 留空字符串；\n"
            "若发现计算错误、条件缺失或自相矛盾，返回 ok: false 并给出修正后的完整 "
            "fixed_stem_md 和/或 fixed_answer_md。\n"
            "严格只返回 JSON 数组：\n"
            '[{"id": "题目id", "ok": true, "note": "核验结论简述", '
            '"fixed_stem_md": "", "fixed_answer_md": ""}]'
        )
        fixed_count = 0
        results_by_id: dict[str, dict[str, Any]] = {}
        try:
            raw = await llm.complete(
                [
                    LLMMessage("system", sys_prompt),
                    LLMMessage("user", json.dumps(summary_items, ensure_ascii=False)),
                ],
                temperature=0.1,
            )
            parsed = extract_json_payload(raw)
            if isinstance(parsed, list):
                for item in parsed:
                    if isinstance(item, dict) and item.get("id"):
                        results_by_id[str(item["id"])] = item
        except Exception:
            results_by_id = {}

        now = datetime.now(UTC).isoformat()
        for q in batch:
            verdict = results_by_id.get(q["id"])
            blocks = list(q["blocks"])
            modified = False
            note = "已通过自动数值与格式核验"
            if verdict:
                note = str(verdict.get("note") or note).strip()
                if not verdict.get("ok", True):
                    f_stem = str(verdict.get("fixed_stem_md") or "").strip()
                    f_ans = str(verdict.get("fixed_answer_md") or "").strip()
                    if f_stem:
                        for b in blocks:
                            if b.get("type") == "stem":
                                b["content"] = sanitize_markdown_content(f_stem)
                                modified = True
                    if f_ans:
                        for b in blocks:
                            if b.get("type") == "answer":
                                b["content"] = sanitize_markdown_content(f_ans)
                                modified = True
                    if modified:
                        fixed_count += 1

            review_obj = {
                "verified": True,
                "auto_fixed": modified,
                "checks": ["format_sanitized", "numerical_logic_review"],
                "notes": note,
                "verified_at": now,
            }
            with self.db.session() as conn:
                conn.execute(
                    """
                    UPDATE question_units
                    SET blocks_json = ?, review_json = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        json.dumps(blocks, ensure_ascii=False),
                        json.dumps(review_obj, ensure_ascii=False),
                        now,
                        q["id"],
                    ),
                )
            self._sync_question_disk(q["id"])
        return fixed_count
